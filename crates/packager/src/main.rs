use anyhow::{Result, anyhow};
use clap::{Parser, Subcommand};
use meta_core::bundle::{append_payload_to_binary, build_bundle_payload, read_from_path};
use meta_core::config::BuildConfig;
use meta_core::provider::MetaStore;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Parser, Debug)]
#[command(name = "packager", about = "按 build.yaml 裁剪元数据并打包 CLI / MCP 单文件产物")]
struct Cli {
    #[command(subcommand)]
    command: Cmd,
}

#[derive(Subcommand, Debug)]
enum Cmd {
    /// 输出构建计划 JSON（供 CI 动态矩阵使用）
    Plan {
        #[arg(long, default_value = "build.yaml")]
        config: PathBuf,
    },
    /// 执行打包：读取通用 runtime 二进制，注入对应 target 的 meta 数据
    Build {
        #[arg(long, default_value = "build.yaml")]
        config: PathBuf,
        /// 元数据仓库根目录（含 canonical/ 与 metadatas/）
        #[arg(long, default_value = ".")]
        meta_root: PathBuf,
        /// 预编译 runtime 存放目录，约定子目录结构: <runtimes>/<platform>/runtime-bin[.exe]
        #[arg(long, default_value = "runtimes")]
        runtimes: PathBuf,
        /// 产物输出目录
        #[arg(long, default_value = "dist")]
        out: PathBuf,
        /// 只打包指定名称的 target
        #[arg(long)]
        only_target: Option<String>,
        /// 只打包指定平台（逗号分隔，如 linux-amd64,windows-amd64 或 macos-arm64）
        #[arg(long, value_delimiter = ',')]
        platforms: Option<Vec<String>>,
        /// 如果某个平台预编译 runtime 不存在则跳过（本地调试时有用）
        #[arg(long)]
        allow_missing_platforms: bool,
    },
}

fn find_runtime_binary(runtimes_dir: &Path, platform: &str) -> Option<PathBuf> {
    let is_win = platform.starts_with("windows");
    let exe_name = if is_win { "runtime-bin.exe" } else { "runtime-bin" };

    let p1 = runtimes_dir.join(platform).join(exe_name);
    if p1.is_file() {
        return Some(p1);
    }
    let alt = if is_win { "aliyun-runtime.exe" } else { "aliyun-runtime" };
    let p2 = runtimes_dir.join(platform).join(alt);
    if p2.is_file() {
        return Some(p2);
    }
    let p3 = runtimes_dir.join(if is_win {
        format!("runtime-bin-{platform}.exe")
    } else {
        format!("runtime-bin-{platform}")
    });
    if p3.is_file() {
        return Some(p3);
    }
    None
}

fn write_targz(out_path: &Path, inner_name: &str, content: &[u8]) -> Result<()> {
    let file = fs::File::create(out_path)?;
    let enc = flate2::write::GzEncoder::new(file, flate2::Compression::best());
    let mut builder = tar::Builder::new(enc);

    let mut header = tar::Header::new_gnu();
    header.set_path(inner_name)?;
    header.set_size(content.len() as u64);
    header.set_mode(0o755);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_cksum();
    builder.append(&header, content)?;

    let gz = builder.into_inner()?;
    gz.finish()?;
    Ok(())
}

fn write_zip(out_path: &Path, inner_name: &str, content: &[u8]) -> Result<()> {
    let file = fs::File::create(out_path)?;
    let mut zw = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    zw.start_file(inner_name, opts)?;
    zw.write_all(content)?;
    zw.finish()?;
    Ok(())
}

fn sha256_hex_file(path: &Path) -> Result<String> {
    let bytes = fs::read(path)?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(format!("{:x}", hasher.finalize()))
}

#[allow(clippy::too_many_arguments)]
fn run_build(
    config_path: &Path,
    meta_root: &Path,
    runtimes_dir: &Path,
    out_dir: &Path,
    only_target: Option<&str>,
    platform_filter: Option<&[String]>,
    allow_missing_platforms: bool,
) -> Result<()> {
    let cfg = BuildConfig::from_path(config_path)?;
    let store = MetaStore::from_dir(meta_root)?;
    fs::create_dir_all(out_dir)?;

    let mut artifacts: Vec<PathBuf> = Vec::new();
    let default_platforms = vec![
        "linux-amd64".to_string(),
        "windows-amd64".to_string(),
        "macos-arm64".to_string(),
    ];

    for target in &cfg.targets {
        if let Some(only) = only_target {
            if target.name != only {
                continue;
            }
        }
        println!("==> 构建 target: {} (type={})", target.name, target.kind);
        let (payload, logs) =
            build_bundle_payload(&store, target, &cfg.defaults).map_err(|e| anyhow!(e.to_string()))?;
        for l in logs {
            println!("{l}");
        }

        let target_plats = if target.platforms.is_empty() {
            default_platforms.clone()
        } else {
            target.platforms.clone()
        };
        let platforms: Vec<String> = match platform_filter {
            Some(filter) => target_plats
                .into_iter()
                .filter(|p| filter.iter().any(|f| f.eq_ignore_ascii_case(p)))
                .collect(),
            None => target_plats,
        };
        if platforms.is_empty() {
            println!("  该平台过滤后无需打包的平台，跳过。");
            continue;
        }

        for plat in &platforms {
            let bin_path = match find_runtime_binary(runtimes_dir, plat) {
                Some(p) => p,
                None => {
                    if allow_missing_platforms {
                        println!("  [跳过] 未找到平台 '{}' 的预编译 runtime", plat);
                        continue;
                    }
                    return Err(anyhow!(
                        "未找到平台 '{}' 的预编译 runtime（期望路径: {}）",
                        plat,
                        runtimes_dir
                            .join(plat)
                            .join(if plat.starts_with("windows") { "runtime-bin.exe" } else { "runtime-bin" })
                            .display()
                    ));
                }
            };

            let raw = fs::read(&bin_path)?;
            let combined = append_payload_to_binary(&raw, &payload)?;

            let tmp_check = out_dir.join(format!(
                ".verify-{}-{}{}",
                target.name,
                plat,
                if plat.starts_with("windows") { ".exe" } else { "" }
            ));
            fs::write(&tmp_check, &combined)?;
            let verified = read_from_path(&tmp_check)?;
            fs::remove_file(&tmp_check)?;
            match verified {
                Some((_, decoded)) if decoded.products.len() == payload.products.len() => {
                    println!("  已验证内嵌 payload（{} 个产品）", decoded.products.len());
                }
                _ => return Err(anyhow!("打包后自检失败：无法读回内嵌 payload")),
            }

            if plat.starts_with("windows") {
                let file_name = format!("{}-{}.zip", target.name, plat);
                let out_file = out_dir.join(&file_name);
                write_zip(&out_file, &format!("{}.exe", target.name), &combined)?;
                println!("  生成产物: {}", out_file.display());
                artifacts.push(out_file);
            } else {
                let file_name = format!("{}-{}.tar.gz", target.name, plat);
                let out_file = out_dir.join(&file_name);
                write_targz(&out_file, &target.name, &combined)?;
                println!("  生成产物: {}", out_file.display());
                artifacts.push(out_file);
            }
        }
    }

    artifacts.sort();
    if artifacts.is_empty() {
        return Err(anyhow!("没有生成任何产物，请检查 target.platforms 与 runtimes 目录"));
    }

    let mut sums = BTreeMap::new();
    for p in &artifacts {
        let hash = sha256_hex_file(p)?;
        let name = p.file_name().unwrap().to_string_lossy().to_string();
        sums.insert(name, hash);
    }
    let sums_content = sums
        .iter()
        .map(|(k, v)| format!("{v}  {k}"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(out_dir.join("SHA256SUMS.txt"), sums_content)?;
    println!("==> 打包完成，共 {} 个压缩包，SHA256SUMS.txt 已生成", artifacts.len());
    Ok(())
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Cmd::Plan { config } => {
            let cfg = BuildConfig::from_path(&config)?;
            let mut all_platforms: Vec<String> = Vec::new();
            let targets: Vec<serde_json::Value> = cfg
                .targets
                .iter()
                .map(|t| {
                    let plats = if t.platforms.is_empty() {
                        vec!["linux-amd64".into(), "windows-amd64".into(), "macos-arm64".into()]
                    } else {
                        t.platforms.clone()
                    };
                    for p in &plats {
                        if !all_platforms.contains(p) {
                            all_platforms.push(p.clone());
                        }
                    }
                    serde_json::json!({
                        "name": t.name,
                        "type": t.kind.to_ascii_lowercase(),
                        "platforms": plats,
                    })
                })
                .collect();
            all_platforms.sort();
            let out = serde_json::json!({
                "targets": targets,
                "platforms": all_platforms,
            });
            println!("{}", serde_json::to_string(&out)?);
        }
        Cmd::Build {
            config,
            meta_root,
            runtimes,
            out,
            only_target,
            platforms,
            allow_missing_platforms,
        } => {
            run_build(
                &config,
                &meta_root,
                &runtimes,
                &out,
                only_target.as_deref(),
                platforms.as_deref(),
                allow_missing_platforms,
            )?;
        }
    }
    Ok(())
}