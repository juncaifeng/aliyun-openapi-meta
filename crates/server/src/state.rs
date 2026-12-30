use crate::config::ServerConfig;
use crate::history::HistoryStore;
use crate::observability::ObservabilityStore;
use crate::runtime::{McpHttpManager, McpRuntimeDeps, ToolRegistry};
use meta_core::provider::MetaStore;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex, RwLock};

pub struct AppState {
    pub config: Arc<RwLock<ServerConfig>>,
    pub history: Arc<HistoryStore>,
    pub sessions: Arc<Mutex<HashMap<String, crate::history::SessionInfo>>>,
    pub data_dir: PathBuf,
    pub meta_dir: PathBuf,
    pub meta_store: MetaStore,
    pub registry: Arc<ToolRegistry>,
    pub observability: Arc<ObservabilityStore>,
    pub mcp_manager: McpHttpManager,
    pub peers: Arc<Mutex<Vec<rmcp::Peer<rmcp::RoleServer>>>>,
    pub active_calls: Arc<AtomicUsize>,
    pub listen_host: String,
    pub listen_port: u16,
}

impl AppState {
    pub fn new(
        config: ServerConfig,
        data_dir: PathBuf,
        meta_dir: PathBuf,
        meta_store: MetaStore,
        listen_host: String,
        listen_port: u16,
    ) -> Result<Arc<Self>, String> {
        let config_arc = Arc::new(RwLock::new(config.clone()));
        let registry = Arc::new(ToolRegistry::new(meta_store.clone()));
        let obs = Arc::new(
            ObservabilityStore::new(&data_dir.join("calls.db"), config.observability.clone())
                .map_err(|e| format!("打开观测数据库失败: {e}"))?,
        );
        let history = Arc::new(HistoryStore::new(&data_dir, &config.profiles, config.config_version));
        let sessions = Arc::new(Mutex::new(HashMap::new()));
        let peers = Arc::new(Mutex::new(Vec::new()));
        let active_calls = Arc::new(AtomicUsize::new(0));
        let is_loopback = matches!(listen_host.as_str(), "127.0.0.1" | "localhost" | "::1");

        let deps = McpRuntimeDeps {
            sessions: sessions.clone(),
            registry: registry.clone(),
            config: config_arc.clone(),
            observability: obs.clone(),
            peers: peers.clone(),
            active_calls: active_calls.clone(),
        };
        let mcp_manager = McpHttpManager::new(deps, is_loopback);

        Ok(Arc::new(Self {
            config: config_arc,
            history,
            sessions,
            data_dir,
            meta_dir,
            meta_store,
            registry,
            observability: obs,
            mcp_manager,
            peers,
            active_calls,
            listen_host,
            listen_port,
        }))
    }

    pub fn is_loopback(&self) -> bool {
        matches!(self.listen_host.as_str(), "127.0.0.1" | "localhost" | "::1")
    }

    pub fn persist_config(&self) -> Result<(), String> {
        let cfg = self.config.read().unwrap_or_else(|e| e.into_inner()).clone();
        cfg.save(&self.data_dir).map_err(|e| e.to_string())
    }

    /// 统一的配置保存管线：递增 config_version -> 写 config.json -> 写审计快照与 diff 摘要
    pub fn save_config_and_audit(
        &self,
        action: &str,
        target_pid: Option<String>,
        old_profiles: &[crate::config::ProfileConfig],
    ) -> Result<u64, String> {
        let (ver, diff, pname, snapshot_profiles, cfg_clone) = {
            let mut cfg = self.config.write().unwrap_or_else(|e| e.into_inner());
            cfg.config_version = cfg.config_version.saturating_add(1);
            let ver = cfg.config_version;
            let diff = crate::history::summarize_profiles_change(old_profiles, action, target_pid.as_deref(), &cfg.profiles);
            let pname = target_pid.as_ref().and_then(|id| cfg.profiles.iter().find(|p| &p.id == id).map(|p| p.name.clone()));
            (ver, diff, pname, cfg.profiles.clone(), cfg.clone())
        };
        cfg_clone.save(&self.data_dir).map_err(|e| e.to_string())?;
        self.history.record(action, target_pid, pname, diff, ver, snapshot_profiles);
        Ok(ver)
    }

    pub fn admin_token(&self) -> Option<String> {
        self.config.read().unwrap_or_else(|e| e.into_inner()).admin_token.clone().filter(|s| !s.is_empty())
    }

    pub fn mcp_auth_token(&self) -> Option<String> {
        self.config.read().unwrap_or_else(|e| e.into_inner()).mcp_auth_token.clone().filter(|s| !s.is_empty())
    }
}

pub fn ensure_meta_dir(dir: &Path, archive_hint: Option<&Path>) -> Result<PathBuf, String> {
    if dir.join("canonical").is_dir() {
        return Ok(dir.to_path_buf());
    }
    let candidates: Vec<PathBuf> = [
        archive_hint.map(|p| p.to_path_buf()),
        Some(dir.join("meta.tar.zst")),
        Some(PathBuf::from("/app/meta.tar.zst")),
        Some(PathBuf::from("./meta.tar.zst")),
    ]
    .into_iter()
    .flatten()
    .collect();

    for arc in candidates {
        if arc.is_file() {
            tracing::info!("正在解压元数据归档 {} 到 {}", arc.display(), dir.display());
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            let f = std::fs::File::open(&arc).map_err(|e| e.to_string())?;
            let decoder = zstd::stream::read::Decoder::new(f).map_err(|e| e.to_string())?;
            let mut tar = tar::Archive::new(decoder);
            tar.unpack(dir).map_err(|e| format!("解压元数据失败: {e}"))?;
            if dir.join("canonical").is_dir() {
                return Ok(dir.to_path_buf());
            }
            return Err(format!("解压后目录 {} 中仍未找到 canonical/", dir.display()));
        }
    }

    let cur = PathBuf::from(".");
    if cur.join("canonical").is_dir() {
        return Ok(cur.canonicalize().unwrap_or(cur));
    }
    Err(format!("未找到元数据目录（canonical/）。请通过 --meta-dir 指定仓库根目录，或提供 --meta-archive meta.tar.zst"))
}