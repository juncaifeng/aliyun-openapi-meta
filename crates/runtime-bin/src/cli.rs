use anyhow::{Context, Result, anyhow};
use clap::{Arg, ArgAction, Command};
use meta_core::client::{InvokeOptions, SignatureMode, invoke};
use meta_core::model::{ApiMeta, ParamMeta, to_snake_case};
use meta_core::provider::{ApiTarget, MetaStore};
use meta_core::sign::Credentials;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// 带值的全局选项（用于预扫描位置参数时跳过它们的值）
const VALUE_FLAGS: &[&str] = &[
    "--region",
    "--endpoint",
    "--profile",
    "--access-key-id",
    "--access-key-secret",
    "--security-token",
    "--api-version",
    "--signature-mode",
    "--meta-dir",
    "--timeout",
    "--products",
];

fn pre_scan(args: &[String]) -> (Option<String>, Option<String>) {
    // 返回 (product_pos, api_version_opt)
    let mut product_pos = None;
    let mut api_ver = None;
    let mut i = 1;
    while i < args.len() {
        let a = &args[i];
        if a == "--" {
            if product_pos.is_none() {
                product_pos = args.get(i + 1).cloned();
            }
            break;
        }
        if a.starts_with("--") {
            let name = a.split('=').next().unwrap_or(a);
            if name == "--api-version" {
                if let Some(eq) = a.split_once('=') {
                    api_ver = Some(eq.1.to_string());
                } else if let Some(v) = args.get(i + 1) {
                    api_ver = Some(v.clone());
                }
            }
            if !a.contains('=') && VALUE_FLAGS.contains(&name) {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if a.starts_with('-') && a.len() > 1 {
            i += 1;
            continue;
        }
        if product_pos.is_none() {
            product_pos = Some(a.clone());
        }
        i += 1;
    }
    (product_pos, api_ver)
}

fn add_global_args(cmd: Command) -> Command {
    let specs: Vec<Arg> = vec![
        Arg::new("region").long("region").global(true).help("阿里云地域 ID，例如 cn-hangzhou"),
        Arg::new("endpoint").long("endpoint").global(true).help("自定义服务接入地址（如 https://ecs.cn-hangzhou.aliyuncs.com）"),
        Arg::new("profile").long("profile").global(true).help("读取 ~/.aliyun/config.json 中的凭证 profile 名称"),
        Arg::new("access-key-id").long("access-key-id").global(true).help("AccessKey ID（优先使用环境变量 ALIBABA_CLOUD_ACCESS_KEY_ID）"),
        Arg::new("access-key-secret").long("access-key-secret").global(true).help("AccessKey Secret"),
        Arg::new("security-token").long("security-token").global(true).help("STS 临时凭证 SecurityToken（可选）"),
        Arg::new("api-version").long("api-version").global(true).help("覆盖产品 API 版本（默认使用元数据推荐版本）"),
        Arg::new("signature-mode").long("signature-mode").global(true).value_parser(["auto", "v1", "v3", "roa-v1"]).help("签名模式：auto（默认 RPC V1 / ROA V3）、v1、v3、roa-v1"),
        Arg::new("timeout").long("timeout").global(true).help("请求超时秒数（默认 30）"),
        Arg::new("vpc").long("vpc").global(true).action(ArgAction::SetTrue).help("优先使用 VPC 内网 endpoint"),
        Arg::new("compact").long("compact").global(true).action(ArgAction::SetTrue).help("输出紧凑 JSON（默认美化输出）"),
        Arg::new("meta-dir").long("meta-dir").global(true).help("元数据目录路径（未内嵌 meta 包的裸二进制需要，如 .）"),
        Arg::new("products").long("products").global(true).help("MCP 模式下的产品白名单（逗号分隔，如 ecs,sts）"),
    ];
    let mut c = cmd;
    for a in specs {
        c = c.arg(a.help_heading("全局选项"));
    }
    c
}

fn clean_long_name(s: &str) -> String {
    let cleaned: String = s
        .trim_start_matches('-')
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    cleaned.trim_matches('-').to_string()
}

fn param_long_flag(p: &ParamMeta, idx: usize, used: &mut HashSet<String>) -> String {
    let mut base = p
        .options
        .iter()
        .find(|o| o.starts_with("--") && o.len() > 2)
        .map(|s| clean_long_name(s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clean_long_name(&p.name.replace('_', "-")));
    if base.is_empty() {
        base = format!("param-{}", idx);
    }
    let mut candidate = base.clone();
    if used.contains(&candidate) {
        candidate = format!("{}-{}", base, idx);
    }
    used.insert(candidate.clone());
    candidate
}

fn short_help(p: &ParamMeta, lang: &str) -> String {
    let raw = p.help(lang);
    let single_line: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let s: String = single_line.chars().take(160).collect();
    match &p.param_type {
        Some(t) if !s.is_empty() => format!("{s} [{t}]"),
        Some(t) => format!("[{t}]"),
        None => s,
    }
}

struct BuiltCli {
    cmd: Command,
    targets: HashMap<(String, String), ApiTarget>, // (product_dir, cmd_name) -> ApiTarget
}

async fn build_clap_command(
    store: &MetaStore,
    version_override: Option<&str>,
    lang: &str,
    preload_all_bundle: bool,
    target_product_filter: Option<&str>,
) -> Result<BuiltCli> {
    let mut root = Command::new("aliyun-meta")
        .version(env!("CARGO_PKG_VERSION"))
        .about("阿里云 OpenAPI 命令行工具（基于元数据生成）")
        .subcommand_required(true)
        .arg_required_else_help(true);
    root = add_global_args(root);

    let mut targets: HashMap<(String, String), ApiTarget> = HashMap::new();
    let products = store.list_products().map_err(|e| anyhow!(e.to_string()))?;

    for p in &products {
        let mut pcmd = Command::new(p.dir.clone())
            .subcommand_required(true)
            .arg_required_else_help(true);
        let label = match (&p.name_zh, &p.name_en) {
            (Some(zh), Some(en)) => format!("{zh} ({en})"),
            (Some(zh), None) => zh.clone(),
            (None, Some(en)) => en.clone(),
            _ => p.dir.clone(),
        };
        pcmd = pcmd.about(format!("{label} [默认版本: {}]", p.default_version.as_deref().unwrap_or("-")));

        let should_load_apis = preload_all_bundle
            || target_product_filter
                .map(|f| f.eq_ignore_ascii_case(&p.dir))
                .unwrap_or(false);

        if should_load_apis {
            if let Ok((rv, items)) = store.list_apis(&p.dir, version_override) {
                let mut used_cmds: HashSet<String> = HashSet::new();
                for item in &items {
                    let cmd_name = if item.cmd_name.is_empty() {
                        meta_core::model::to_kebab_case(&item.name)
                    } else {
                        item.cmd_name.clone()
                    };
                    if used_cmds.contains(&cmd_name) {
                        continue;
                    }
                    if let Ok(api_target) = store.get_api(&p.dir, &item.name, Some(&rv.version)) {
                        used_cmds.insert(cmd_name.clone());
                        let acmd = build_api_subcommand(&api_target.api, lang, &cmd_name);
                        pcmd = pcmd.subcommand(acmd);
                        targets.insert((p.dir.clone(), cmd_name), api_target);
                    }
                }
            }
        }
        root = root.subcommand(pcmd);
    }

    Ok(BuiltCli { cmd: root, targets })
}

fn build_api_subcommand(api: &ApiMeta, lang: &str, cmd_name: &str) -> Command {
    let about = api.description(lang);
    let mut desc = about.split_whitespace().collect::<Vec<_>>().join(" ");
    if desc.is_empty() {
        desc = format!("调用 {} 接口", api.name);
    }

    let mut cmd = Command::new(cmd_name.to_string()).about(desc);
    let mut after = String::new();
    if let Some(ex) = &api.kebab_example {
        after.push_str(&format!("示例:\n  {ex}\n\n"));
    }
    after.push_str("提示: 复杂数组/对象参数可直接传 JSON 字符串，或使用 --params-json 传入完整 JSON 参数对象。");
    cmd = cmd.after_help(after);

    let mut used_longs: HashSet<String> = [
        "region", "endpoint", "profile", "access-key-id", "access-key-secret", "security-token",
        "api-version", "signature-mode", "timeout", "vpc", "compact", "meta-dir", "products",
        "params-json", "extra-params", "help",
    ].iter().map(|s| s.to_string()).collect();

    for (idx, p) in api.parameters.iter().enumerate() {
        let long = param_long_flag(p, idx, &mut used_longs);
        let id = format!("p{idx}");
        let is_array = p.type_lower() == "array";
        let action = if is_array { ArgAction::Append } else { ArgAction::Set };
        cmd = cmd.arg(
            Arg::new(id)
                .long(long)
                .help(short_help(p, lang))
                .value_name("VAL")
                .num_args(1)
                .display_order((idx + 1) as usize)
                .action(action),
        );
    }

    cmd = cmd.arg(
        Arg::new("__params_json")
            .long("params-json")
            .value_name("JSON")
            .display_order(9001)
            .help("直接传入 JSON 对象作为参数集合（key 支持参数名或 API 原始字段名）"),
    );
    cmd = cmd.arg(
        Arg::new("__extra_params")
            .long("extra-params")
            .value_name("JSON")
            .display_order(9002)
            .help("追加额外 JSON 参数键值对（会覆盖同名参数）"),
    );
    cmd
}

pub async fn run(store: MetaStore, default_lang: Option<String>) -> Result<()> {
    let lang = default_lang.unwrap_or_else(|| "zh".to_string());
    let raw_args: Vec<String> = std::env::args().collect();
    let (mut prod_pos, api_ver_pre) = pre_scan(&raw_args);

    let is_bundle_mode = matches!(store, MetaStore::Bundle(_));
    let mut loaded_product_dir: Option<String> = None;
    let mut current = build_clap_command(&store, api_ver_pre.as_deref(), &lang, is_bundle_mode, prod_pos.as_deref()).await?;

    let mut final_matches = None;
    for _ in 0..2 {
        match current.cmd.clone().try_get_matches() {
            Ok(m) => {
                if let Some((p, sub)) = m.subcommand() {
                    if sub.subcommand().is_none() && loaded_product_dir.as_deref() != Some(p) {
                        // 预扫描漏掉了产品，重新以该产品为目标构建完整子命令
                        loaded_product_dir = Some(p.to_string());
                        prod_pos = Some(p.to_string());
                        current = build_clap_command(&store, api_ver_pre.as_deref(), &lang, false, prod_pos.as_deref()).await?;
                        continue;
                    }
                }
                final_matches = Some(m);
                break;
            }
            Err(e) => {
                use clap::error::ErrorKind;
                if e.kind() == ErrorKind::DisplayHelp || e.kind() == ErrorKind::DisplayVersion {
                    let _ = e.print();
                    return Ok(());
                }
                // 若产品子命令尚未预加载完整 API 参数导致参数不匹配，加载该产品完整参数后重试一次
                if loaded_product_dir.is_none() {
                    if let Some(p) = &prod_pos {
                        if let Ok((dir, _)) = store.resolve_summary_public(p) {
                            loaded_product_dir = Some(dir.clone());
                            current = build_clap_command(&store, api_ver_pre.as_deref(), &lang, true, Some(&dir)).await?;
                            continue;
                        }
                    }
                }
                let _ = e.print();
                std::process::exit(2);
            }
        }
    }

    let matches = final_matches.ok_or_else(|| anyhow!("命令解析失败"))?;
    let (prod_dir, prod_matches) = matches
        .subcommand()
        .ok_or_else(|| anyhow!("请指定产品子命令，使用 --help 查看支持的产品列表"))?;
    let (api_cmd, api_matches) = prod_matches
        .subcommand()
        .ok_or_else(|| anyhow!("请指定 API 子命令，使用 {} --help 查看支持的接口", prod_dir))?;

    let target = current
        .targets
        .get(&(prod_dir.to_string(), api_cmd.to_string()))
        .cloned()
        .ok_or_else(|| anyhow!("未找到接口 '{}' 或该产品未在参数预加载中加载（请尝试只输入产品名后重试）", api_cmd))?;

    // 收集参数
    let mut params: Map<String, Value> = Map::new();
    if let Some(j) = api_matches.get_one::<String>("__params_json") {
        let v: Value = serde_json::from_str(j).context("--params-json 不是合法的 JSON")?;
        let obj = v.as_object().ok_or_else(|| anyhow!("--params-json 必须是 JSON 对象"))?;
        for (k, v) in obj {
            params.insert(k.clone(), v.clone());
        }
    }

    for (idx, p) in target.api.parameters.iter().enumerate() {
        let key = if !p.name.is_empty() {
            p.name.clone()
        } else {
            to_snake_case(p.effective_raw_name())
        };
        if let Some(vals) = api_matches.get_many::<String>(&format!("p{idx}")) {
            let collected: Vec<String> = vals.cloned().collect();
            if collected.len() == 1 {
                params.insert(key, Value::String(collected[0].clone()));
            } else if !collected.is_empty() {
                params.insert(key, Value::Array(collected.into_iter().map(Value::String).collect()));
            }
        }
    }

    if let Some(j) = api_matches.get_one::<String>("__extra_params") {
        let v: Value = serde_json::from_str(j).context("--extra-params 不是合法的 JSON")?;
        let obj = v.as_object().ok_or_else(|| anyhow!("--extra-params 必须是 JSON 对象"))?;
        for (k, v) in obj {
            params.insert(k.clone(), v.clone());
        }
    }

    // 凭证与区域解析
    let ak = matches.get_one::<String>("access-key-id").cloned();
    let sk = matches.get_one::<String>("access-key-secret").cloned();
    let token = matches.get_one::<String>("security-token").cloned();
    let profile = matches.get_one::<String>("profile").map(|s| s.as_str());

    let mut profile_region = None;
    let cred = if let (Some(a), Some(s)) = (ak, sk) {
        Some(Credentials::new(a, s, token))
    } else {
        Credentials::from_env()
    };
    let cred = match cred {
        Some(c) => Some(c),
        None => match Credentials::from_profile(profile).map_err(|e| anyhow!(e.to_string()))? {
            Some((c, r)) => {
                profile_region = r;
                Some(c)
            }
            None => None,
        },
    };

    let region = matches
        .get_one::<String>("region")
        .cloned()
        .or(profile_region);
    let endpoint = matches.get_one::<String>("endpoint").cloned();
    let timeout = matches
        .get_one::<String>("timeout")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(30);
    let signature_mode = matches
        .get_one::<String>("signature-mode")
        .and_then(|s| s.parse::<SignatureMode>().ok())
        .unwrap_or(SignatureMode::Auto);

    let opts = InvokeOptions {
        credentials: cred,
        region,
        endpoint,
        use_vpc: matches.get_flag("vpc"),
        signature_mode,
        timeout_secs: timeout,
        max_output_bytes: 0,
        base_url: None,
        auth: None,
    };

    match invoke(&target, &params, &opts, None).await {
        Ok(res) => {
            let out = if matches.get_flag("compact") {
                if let Ok(v) = serde_json::from_str::<Value>(&res.text) {
                    v.to_string()
                } else {
                    res.text
                }
            } else {
                res.text
            };
            println!("{out}");
            Ok(())
        }
        Err(e) => {
            eprintln!("错误: {e}");
            std::process::exit(1);
        }
    }
}
