use meta_core::config::wildcard_match;
use meta_core::sign::Credentials;
use meta_core::Error as CoreError;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CredentialKind {
    Env,
    AkSk,
    Profile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CredentialEntry {
    pub id: String,
    pub name: String,
    pub kind: CredentialKind,
    #[serde(default)]
    pub access_key_id: Option<String>,
    #[serde(default)]
    pub access_key_secret: Option<String>,
    #[serde(default)]
    pub security_token: Option<String>,
    #[serde(default)]
    pub profile_name: Option<String>,
    #[serde(default)]
    pub last_verified_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CredentialView {
    pub id: String,
    pub name: String,
    pub kind: CredentialKind,
    pub masked_ak: Option<String>,
    pub has_secret: bool,
    pub profile_name: Option<String>,
    pub has_security_token: bool,
    pub last_verified_at_ms: Option<u64>,
}

fn mask_str(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 6 {
        return "****".to_string();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 2..].iter().collect();
    format!("{head}****{tail}")
}

impl CredentialEntry {
    pub fn to_view(&self) -> CredentialView {
        CredentialView {
            id: self.id.clone(),
            name: self.name.clone(),
            kind: self.kind.clone(),
            masked_ak: self.access_key_id.as_deref().filter(|s| !s.is_empty()).map(mask_str),
            has_secret: self.access_key_secret.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            profile_name: self.profile_name.clone(),
            has_security_token: self.security_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false),
            last_verified_at_ms: self.last_verified_at_ms,
        }
    }

    pub fn resolve(&self) -> Result<(Credentials, Option<String>), String> {
        match self.kind {
            CredentialKind::Env => Credentials::from_env()
                .map(|c| (c, None))
                .ok_or_else(|| "环境变量未设置 ALIBABA_CLOUD_ACCESS_KEY_ID / SECRET".to_string()),
            CredentialKind::AkSk => {
                let ak = self.access_key_id.clone().filter(|s| !s.is_empty());
                let sk = self.access_key_secret.clone().filter(|s| !s.is_empty());
                match (ak, sk) {
                    (Some(a), Some(s)) => Ok((
                        Credentials::new(a, s, self.security_token.clone()),
                        None,
                    )),
                    _ => Err("AccessKey ID 或 Secret 为空".to_string()),
                }
            }
            CredentialKind::Profile => Credentials::from_profile(self.profile_name.as_deref())
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "未找到指定的 aliyun-cli profile 或其凭证为空".to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductRule {
    pub product: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub apis: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
    /// 自定义固定 base_url（配置后走通用 HTTP 调用，不使用阿里云签名/域名规则）
    #[serde(default)]
    pub base_url: Option<String>,
    /// 通用 HTTP 接口鉴权配置（token/api_key/password 返回前端时会脱敏）
    #[serde(default)]
    pub auth: Option<meta_core::model::GenericAuth>,
    /// 快照锁定标记：锁定后 apis 已固化为显式接口名列表
    #[serde(default)]
    pub locked: bool,
    /// 解锁快照时恢复的通配符表达式
    #[serde(default)]
    pub unlocked_apis: Option<Vec<String>>,
}

impl ProductRule {
    pub fn effective_patterns(&self) -> Vec<String> {
        if self.apis.is_empty() {
            vec!["*".to_string()]
        } else {
            self.apis.clone()
        }
    }

    pub fn to_meta_filter(&self) -> meta_core::config::ProductFilter {
        meta_core::config::ProductFilter {
            version: self.version.clone(),
            apis: Some(self.effective_patterns()),
            exclude: self.exclude.clone(),
        }
    }

    pub fn matches_api(&self, api_name: &str, deprecated: bool) -> bool {
        let patterns = self.effective_patterns();
        let exact = patterns.iter().any(|p| p == api_name);
        let included = patterns.iter().any(|p| wildcard_match(p, api_name));
        if !included {
            return false;
        }
        if self.exclude.iter().any(|p| wildcard_match(p, api_name)) {
            return false;
        }
        if deprecated && !exact {
            return false;
        }
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileConfig {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub readonly: bool,
    #[serde(default = "default_true")]
    pub include_region_param: bool,
    #[serde(default = "default_max_kb")]
    pub max_output_kb: usize,
    #[serde(default)]
    pub default_region: Option<String>,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub products: Vec<ProductRule>,
    /// 工具暴露模式：flat（全部平铺） | meta（仅 3 个检索元工具） | hybrid（常用平铺 + 元工具检索长尾）
    #[serde(default = "default_expose_mode")]
    pub expose_mode: String,
    #[serde(default = "default_hybrid_count")]
    pub hybrid_flat_count: usize,
}

fn default_true() -> bool {
    true
}
fn default_max_kb() -> usize {
    64
}
fn default_expose_mode() -> String {
    "flat".to_string()
}
fn default_hybrid_count() -> usize {
    30
}

impl ProfileConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.id.is_empty()
            || !self.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("配置档 ID 只能包含字母、数字、短横线 '-' 和下划线 '_'".to_string());
        }
        if self.name.trim().is_empty() {
            return Err("配置档名称不能为空".to_string());
        }
        if self.products.is_empty() {
            return Err("请至少为一个产品配置 API 规则".to_string());
        }
        let em = self.expose_mode.to_ascii_lowercase();
        if !matches!(em.as_str(), "flat" | "meta" | "hybrid") {
            return Err("expose_mode 必须是 flat、meta 或 hybrid".to_string());
        }
        for r in &self.products {
            if let Some(bu) = &r.base_url {
                if !bu.is_empty() && !(bu.starts_with("http://") || bu.starts_with("https://")) {
                    return Err(format!("产品 '{}' 的 base_url 必须以 http:// 或 https:// 开头", r.product));
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservabilityConfig {
    #[serde(default = "default_max_records")]
    pub max_records: usize,
    #[serde(default = "default_true")]
    pub record_response: bool,
    #[serde(default = "default_preview_kb")]
    pub response_preview_kb: usize,
}

fn default_max_records() -> usize {
    50000
}
fn default_preview_kb() -> usize {
    8
}

impl Default for ObservabilityConfig {
    fn default() -> Self {
        Self {
            max_records: default_max_records(),
            record_response: true,
            response_preview_kb: default_preview_kb(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerConfig {
    #[serde(default = "default_config_version")]
    pub config_version: u64,
    #[serde(default)]
    pub admin_token: Option<String>,
    #[serde(default)]
    pub mcp_auth_token: Option<String>,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default)]
    pub credentials: Vec<CredentialEntry>,
    #[serde(default)]
    pub profiles: Vec<ProfileConfig>,
    #[serde(default)]
    pub observability: ObservabilityConfig,
}

fn default_config_version() -> u64 { 1 }

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            config_version: default_config_version(),
            admin_token: None,
            mcp_auth_token: None,
            allowed_hosts: Vec::new(),
            credentials: vec![CredentialEntry {
                id: "env-default".into(),
                name: "环境变量默认凭证".into(),
                kind: CredentialKind::Env,
                access_key_id: None,
                access_key_secret: None,
                security_token: None,
                profile_name: None,
                last_verified_at_ms: None,
            }],
            profiles: vec![default_profile()],
            observability: ObservabilityConfig::default(),
        }
    }
}

pub fn default_profile() -> ProfileConfig {
    ProfileConfig {
        id: "default".into(),
        name: "默认只读工具集".into(),
        description: "内置演示配置档：STS 身份查询 + ECS 常用只读查询".into(),
        enabled: true,
        readonly: true,
        include_region_param: true,
        max_output_kb: 64,
        default_region: None,
        credential_id: Some("env-default".into()),
        products: vec![
            ProductRule {
                product: "sts".into(),
                version: None,
                apis: vec!["GetCallerIdentity".into()],
                exclude: vec![],
                base_url: None,
                auth: None,
                locked: false,
                unlocked_apis: None,
            },
            ProductRule {
                product: "ecs".into(),
                version: None,
                apis: vec![
                    "DescribeRegions".into(),
                    "DescribeInstances".into(),
                    "DescribeSecurityGroups".into(),
                ],
                exclude: vec![],
                base_url: None,
                auth: None,
                locked: false,
                unlocked_apis: None,
            },
        ],
        expose_mode: "flat".to_string(),
        hybrid_flat_count: 30,
    }
}

impl ServerConfig {
    pub fn apply_env_overrides(&mut self) {
        if let Ok(t) = std::env::var("ADMIN_TOKEN") {
            if !t.trim().is_empty() {
                self.admin_token = Some(t.trim().to_string());
            }
        }
        if let Ok(t) = std::env::var("MCP_AUTH_TOKEN") {
            if !t.trim().is_empty() {
                self.mcp_auth_token = Some(t.trim().to_string());
            }
        }
    }

    pub fn path_in(data_dir: &Path) -> PathBuf {
        data_dir.join("config.json")
    }

    pub fn load(data_dir: &Path, meta_root_hint: Option<&Path>) -> Result<(Self, bool), CoreError> {
        let p = Self::path_in(data_dir);
        let mut existed = false;
        let mut cfg = if p.is_file() {
            let txt = std::fs::read_to_string(&p)?;
            let c: ServerConfig = serde_json::from_str(&txt)?;
            existed = true;
            c
        } else {
            let mut c = ServerConfig::default();
            // 首次启动时若仓库根目录有 build.yaml 且含 MCP target，导入它作为默认配置档
            let yaml_p = meta_root_hint
                .map(|r| r.join("build.yaml"))
                .unwrap_or_else(|| PathBuf::from("build.yaml"));
            if yaml_p.is_file() {
                if let Ok(bc) = meta_core::config::BuildConfig::from_path(&yaml_p) {
                    if let Some(t) = bc.targets.iter().find(|t| t.is_mcp()) {
                        let mopts = t.effective_mcp_options(&bc.defaults);
                        let mut products = Vec::new();
                        for (prod_key, pf) in t.normalized_products() {
                            products.push(ProductRule {
                                product: prod_key,
                                version: pf.version,
                                apis: pf.apis.unwrap_or_else(|| vec!["*".into()]),
                                exclude: pf.exclude,
                                base_url: None,
                                auth: None,
                locked: false,
                unlocked_apis: None,
                            });
                        }
                        c.profiles = vec![ProfileConfig {
                            id: "default".into(),
                            name: t.name.clone(),
                            description: format!("首次启动从 build.yaml 导入的 MCP 配置档 '{}'", t.name),
                            enabled: true,
                            readonly: mopts.readonly.unwrap_or(false),
                            include_region_param: mopts.include_region_param.unwrap_or(true),
                            max_output_kb: mopts.max_output_kb.unwrap_or(64),
                            default_region: None,
                            credential_id: Some("env-default".into()),
                            products,
                            expose_mode: "flat".to_string(),
                            hybrid_flat_count: 30,
                        }];
                    }
                }
            }
            c
        };
        cfg.apply_env_overrides();
        // 确保始终存在内置 env-default 凭证条目
        if !cfg.credentials.iter().any(|c| c.id == "env-default") {
            cfg.credentials.insert(0, CredentialEntry {
                id: "env-default".into(),
                name: "环境变量默认凭证".into(),
                kind: CredentialKind::Env,
                access_key_id: None,
                access_key_secret: None,
                security_token: None,
                profile_name: None,
                last_verified_at_ms: None,
            });
        }
        Ok((cfg, existed))
    }

    pub fn save(&self, data_dir: &Path) -> Result<(), CoreError> {
        std::fs::create_dir_all(data_dir)?;
        let p = Self::path_in(data_dir);
        let txt = serde_json::to_string_pretty(self)?;
        std::fs::write(p, txt)?;
        Ok(())
    }

    pub fn resolve_credential(&self, credential_id: Option<&str>) -> Result<(Credentials, Option<String>), String> {
        let id = credential_id.unwrap_or("env-default");
        if let Some(entry) = self.credentials.iter().find(|c| c.id == id) {
            return entry.resolve();
        }
        // 找不到配置项时回落环境变量
        Credentials::from_env()
            .map(|c| (c, None))
            .ok_or_else(|| format!("未找到凭证配置 '{}' 且环境变量凭证未设置", id))
    }
}

/// 对返回给前端的 Profile 中的第三方鉴权密钥做脱敏
pub fn mask_auth(a: &Option<meta_core::model::GenericAuth>) -> Option<meta_core::model::GenericAuth> {
    a.as_ref().map(|x| {
        let mut m = x.clone();
        for field in [&mut m.token, &mut m.api_key, &mut m.password] {
            if let Some(s) = field {
                if !s.is_empty() {
                    *s = "******".to_string();
                }
            }
        }
        m
    })
}

pub fn mask_profile_auth(p: &ProfileConfig) -> ProfileConfig {
    let mut out = p.clone();
    for r in &mut out.products {
        r.auth = mask_auth(&r.auth);
    }
    out
}

pub(crate) fn keep_old_if_masked(new_f: &mut Option<String>, old_f: &Option<String>) {
    let cur = new_f.as_deref().unwrap_or("");
    if cur.is_empty() || cur == "******" {
        *new_f = old_f.clone();
    }
}

/// 保存配置时，把前端传回的掩码/空密钥替换回服务端已保存的原密钥
pub fn merge_profile_auth_secrets(new_p: &mut ProfileConfig, old_p: &ProfileConfig) {
    for r in &mut new_p.products {
        if let Some(old_r) = old_p.products.iter().find(|x| x.product.eq_ignore_ascii_case(&r.product)) {
            if let Some(new_a) = &mut r.auth {
                let old_a = &old_r.auth;
                if let Some(old_a) = old_a {
                    keep_old_if_masked(&mut new_a.token, &old_a.token);
                    keep_old_if_masked(&mut new_a.api_key, &old_a.api_key);
                    keep_old_if_masked(&mut new_a.password, &old_a.password);
                }
            }
        }
    }
}
