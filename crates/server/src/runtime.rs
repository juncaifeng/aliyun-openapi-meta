use crate::config::{ProfileConfig, ServerConfig};
use crate::observability::{redact_value, CallRecord, ObservabilityStore};
use meta_core::client::{InvokeOptions, SignatureMode, invoke};
use meta_core::model::{is_readonly_api};
use meta_core::provider::{ApiTarget, MetaStore};
use meta_core::schema::{api_to_input_schema, tool_description, tool_name_for};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig as McpServerInfo,
    ServerNotification, Tool, ToolAnnotations, ToolListChangedNotification,
};
use rmcp::service::{NotificationContext, RequestContext};
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

pub struct ProfileRuntime {
    pub profile: ProfileConfig,
    pub tools: Vec<Tool>,
    pub routes: HashMap<String, ApiTarget>,
    pub warnings: Vec<String>,
}

pub struct ToolRegistry {
    store: MetaStore,
    runtimes: RwLock<HashMap<String, Arc<ProfileRuntime>>>,
}

impl ToolRegistry {
    pub fn new(store: MetaStore) -> Self {
        Self {
            store,
            runtimes: RwLock::new(HashMap::new()),
        }
    }

    pub fn store(&self) -> &MetaStore {
        &self.store
    }

    pub fn build_profile(&self, profile: &ProfileConfig) -> Result<ProfileRuntime, String> {
        let mut tools = Vec::new();
        let mut routes: HashMap<String, ApiTarget> = HashMap::new();
        let mut warnings = Vec::new();
        let mut used_names: HashSet<String> = HashSet::new();

        for rule in &profile.products {
            let (rv, items) = match self.store.list_apis(&rule.product, rule.version.as_deref()) {
                Ok(v) => v,
                Err(e) => {
                    warnings.push(format!("产品 '{}' 无法加载: {}", rule.product, e));
                    continue;
                }
            };
            for item in &items {
                if !rule.matches_api(&item.name, item.deprecated) {
                    continue;
                }
                let target = match self.store.get_api(&rv.dir, &item.name, Some(&rv.version)) {
                    Ok(t) => t,
                    Err(e) => {
                        warnings.push(format!("{} 加载失败: {}", item.name, e));
                        continue;
                    }
                };
                let ro = is_readonly_api(&target.api);
                if profile.readonly && !ro {
                    continue;
                }
                let base_name = tool_name_for(&target.dir, &target.api);
                let mut tool_name = base_name.clone();
                if used_names.contains(&tool_name) {
                    tool_name = format!("{}_{}", base_name, item.name.to_ascii_lowercase());
                }
                used_names.insert(tool_name.clone());

                let schema: Map<String, Value> =
                    api_to_input_schema(&target.api, profile.include_region_param, "zh");
                let desc = tool_description(&target.api, "zh");
                let mut tool = Tool::new(tool_name.clone(), desc, schema);
                tool.annotations = Some(
                    ToolAnnotations::new()
                        .read_only(ro)
                        .destructive(!ro)
                        .open_world(true),
                );
                tools.push(tool);
                routes.insert(tool_name, target);
            }
        }

        tools.sort_by(|a, b| a.name.cmp(&b.name));
        if routes.is_empty() {
            warnings.push("当前规则未匹配到任何 API（或全部被只读/废弃过滤条件排除）".to_string());
        }
        Ok(ProfileRuntime {
            profile: profile.clone(),
            tools,
            routes,
            warnings,
        })
    }

    pub fn get_or_build(&self, profile: &ProfileConfig) -> Result<Arc<ProfileRuntime>, String> {
        if let Some(rt) = self
            .runtimes
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(&profile.id)
        {
            return Ok(rt.clone());
        }
        let rt = Arc::new(self.build_profile(profile)?);
        self.runtimes
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(profile.id.clone(), rt.clone());
        Ok(rt)
    }

    pub fn invalidate(&self, profile_id: &str) {
        self.runtimes
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(profile_id);
    }

    pub fn invalidate_all(&self) {
        self.runtimes.write().unwrap_or_else(|e| e.into_inner()).clear();
    }

    pub fn total_cached_tools(&self) -> usize {
        self.runtimes
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|r| r.tools.len())
            .sum()
    }
}

#[derive(Clone)]
pub struct McpRuntimeDeps {
    pub registry: Arc<ToolRegistry>,
    pub config: Arc<RwLock<ServerConfig>>,
    pub observability: Arc<ObservabilityStore>,
    pub peers: Arc<Mutex<Vec<rmcp::Peer<RoleServer>>>>,
    pub active_calls: Arc<AtomicUsize>,
}

struct ActiveCallGuard(Arc<AtomicUsize>);
impl Drop for ActiveCallGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct ProfileMcpHandler {
    pub profile_id: String,
    pub deps: McpRuntimeDeps,
}

impl ServerHandler for ProfileMcpHandler {
    fn get_info(&self) -> McpServerInfo {
        McpServerInfo::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "aliyun-meta-http-mcp",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions("阿里云 OpenAPI 白名单 HTTP MCP 服务（工具列表可在网页控制台动态更新）。")
    }

    async fn on_initialized(&self, context: NotificationContext<RoleServer>) {
        let peer = context.peer.clone();
        let mut peers = self.deps.peers.lock().unwrap_or_else(|e| e.into_inner());
        if peers.len() > 2000 {
            peers.clear();
        }
        peers.push(peer);
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> std::result::Result<ListToolsResult, ErrorData> {
        let profile = {
            let cfg = self.deps.config.read().unwrap_or_else(|e| e.into_inner());
            cfg.profiles.iter().find(|p| p.id == self.profile_id).cloned()
        };
        let profile = match profile {
            Some(p) if p.enabled => p,
            _ => {
                return Ok(ListToolsResult::default());
            }
        };
        let tools = self
            .deps
            .registry
            .get_or_build(&profile)
            .map(|rt| rt.tools.clone())
            .unwrap_or_default();
        let mut res = ListToolsResult::default();
        res.tools = tools;
        Ok(res)
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        let profile = {
            let cfg = self.deps.config.read().unwrap_or_else(|e| e.into_inner());
            cfg.profiles.iter().find(|p| p.id == self.profile_id && p.enabled).cloned()
        }?;
        let rt = self.deps.registry.get_or_build(&profile).ok()?;
        rt.tools.iter().find(|t| t.name.as_ref() == name).cloned()
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> std::result::Result<CallToolResponse, ErrorData> {
        let start = Instant::now();
        self.deps.active_calls.fetch_add(1, Ordering::Relaxed);
        let _guard = ActiveCallGuard(self.deps.active_calls.clone());

        let tool_name = request.name.as_ref().to_string();
        let mut args: Map<String, Value> = request.arguments.clone().unwrap_or_default();

        let (profile_opt, mcp_cfg) = {
            let cfg = self.deps.config.read().unwrap_or_else(|e| e.into_inner());
            (
                cfg.profiles.iter().find(|p| p.id == self.profile_id).cloned(),
                cfg.clone(),
            )
        };
        let profile = match profile_opt {
            Some(p) if p.enabled => p,
            _ => {
                let rec = CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name,
                    product: "-".into(),
                    version: "-".into(),
                    action: "-".into(),
                    region: None,
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false,
                    http_status: None,
                    error_code: Some("ProfileDisabled".into()),
                    request_id: None,
                    truncated: false,
                    response_preview: Some("配置档已禁用或已被删除".into()),
                };
                self.deps.observability.record(rec);
                return Ok(CallToolResult::error(vec![ContentBlock::text(
                    "该配置档已禁用或已被删除。".to_string(),
                )])
                .into());
            }
        };

        let rt = match self.deps.registry.get_or_build(&profile) {
            Ok(r) => r,
            Err(e) => {
                return Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                    "构建工具集失败: {e}"
                ))])
                .into());
            }
        };

        let target: ApiTarget = match rt.routes.get(&tool_name) {
            Some(t) => t.clone(),
            None => {
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: tool_name.clone(),
                    product: "-".into(),
                    version: "-".into(),
                    action: tool_name.clone(),
                    region: None,
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false,
                    http_status: None,
                    error_code: Some("ToolNotFound".into()),
                    request_id: None,
                    truncated: false,
                    response_preview: Some("工具不在当前白名单中".into()),
                });
                return Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                    "工具 '{tool_name}' 不在当前配置档白名单内，请调用 tools/list 刷新工具列表。"
                ))])
                .into());
            }
        };

        let ro = is_readonly_api(&target.api);
        if profile.readonly && !ro {
            self.deps.observability.record(CallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                profile: self.profile_id.clone(),
                tool_name: tool_name.clone(),
                product: target.dir.clone(),
                version: target.version.clone(),
                action: target.api.name.clone(),
                region: None,
                arguments: redact_value(&Value::Object(args)),
                duration_ms: start.elapsed().as_millis() as u64,
                success: false,
                http_status: None,
                error_code: Some("ReadonlyBlocked".into()),
                request_id: None,
                truncated: false,
                response_preview: Some("只读模式拦截了写操作".into()),
            });
            return Ok(CallToolResult::error(vec![ContentBlock::text(
                "当前配置档处于只读模式，拒绝执行写操作接口。".to_string(),
            )])
            .into());
        }

        let arg_region = args
            .remove("region")
            .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty());

        let resolved_cred = mcp_cfg.resolve_credential(profile.credential_id.as_deref());
        let (cred, profile_region) = match resolved_cred {
            Ok(v) => v,
            Err(e) => {
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: tool_name.clone(),
                    product: target.dir.clone(),
                    version: target.version.clone(),
                    action: target.api.name.clone(),
                    region: arg_region.clone(),
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false,
                    http_status: None,
                    error_code: Some("CredentialError".into()),
                    request_id: None,
                    truncated: false,
                    response_preview: Some(e.clone()),
                });
                return Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                    "凭证解析失败: {e}。请在管理页面的「凭证管理」中检查凭证配置或设置环境变量。"
                ))])
                .into());
            }
        };

        let region = arg_region.or(profile_cfg_region(&profile)).or(profile_region);
        let signature_mode = std::env::var("ALIBABA_CLOUD_SIGNATURE_MODE")
            .ok()
            .and_then(|s| s.parse::<SignatureMode>().ok())
            .unwrap_or(SignatureMode::Auto);
        let timeout_secs = std::env::var("ALIBABA_CLOUD_TIMEOUT_SECS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(60);

        let opts = InvokeOptions {
            credentials: Some(cred),
            region: region.clone(),
            endpoint: std::env::var("ALIBABA_CLOUD_ENDPOINT").ok(),
            use_vpc: std::env::var("ALIBABA_CLOUD_USE_VPC")
                .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
                .unwrap_or(false),
            signature_mode,
            timeout_secs,
            max_output_bytes: profile.max_output_kb.max(1) * 1024,
        };

        let invoke_res = invoke(&target, &args, &opts, region.as_deref()).await;

        match invoke_res {
            Ok(out) => {
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: tool_name.clone(),
                    product: target.dir.clone(),
                    version: target.version.clone(),
                    action: target.api.name.clone(),
                    region,
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: true,
                    http_status: Some(out.status),
                    error_code: None,
                    request_id: out.request_id,
                    truncated: out.truncated,
                    response_preview: Some(out.text.clone()),
                });
                Ok(CallToolResult::success(vec![ContentBlock::text(out.text)]).into())
            }
            Err(e) => {
                let (status, code, req_id) = match &e {
                    meta_core::Error::Api { status, code, request_id, .. } => {
                        (Some(*status), code.clone(), request_id.clone())
                    }
                    _ => (None, Some("RequestError".to_string()), None),
                };
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: tool_name.clone(),
                    product: target.dir.clone(),
                    version: target.version.clone(),
                    action: target.api.name.clone(),
                    region,
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false,
                    http_status: status,
                    error_code: code,
                    request_id: req_id,
                    truncated: false,
                    response_preview: Some(e.to_string()),
                });
                Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                    "阿里云 API 调用失败: {e}"
                ))])
                .into())
            }
        }
    }
}

fn profile_cfg_region(p: &ProfileConfig) -> Option<String> {
    p.default_region.clone().filter(|s| !s.trim().is_empty())
}

pub struct McpHttpManager {
    deps: McpRuntimeDeps,
    is_loopback_listen: bool,
    services: RwLock<
        HashMap<
            String,
            StreamableHttpService<ProfileMcpHandler, LocalSessionManager>,
        >,
    >,
}

impl McpHttpManager {
    pub fn new(deps: McpRuntimeDeps, is_loopback_listen: bool) -> Self {
        Self {
            deps,
            is_loopback_listen,
            services: RwLock::new(HashMap::new()),
        }
    }

    fn build_transport_config(&self) -> StreamableHttpServerConfig {
        let cfg = StreamableHttpServerConfig::default();
        let allowed = self
            .deps
            .config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .allowed_hosts
            .clone();
        if !allowed.is_empty() {
            cfg.with_allowed_hosts(allowed)
        } else if !self.is_loopback_listen {
            // 非本机监听时若不显式指定 allowed_hosts，允许常见局域网/容器 Host，避免 Docker 访问 403
            cfg.disable_allowed_hosts()
        } else {
            cfg
        }
    }

    pub fn get_service(
        &self,
        profile_id: &str,
    ) -> Option<StreamableHttpService<ProfileMcpHandler, LocalSessionManager>> {
        if let Some(s) = self
            .services
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(profile_id)
        {
            return Some(s.clone());
        }
        let enabled = {
            let cfg = self.deps.config.read().unwrap_or_else(|e| e.into_inner());
            cfg.profiles.iter().any(|p| p.id == profile_id && p.enabled)
        };
        if !enabled {
            return None;
        }
        let session_manager = Arc::new(LocalSessionManager::default());
        let transport_cfg = self.build_transport_config();
        let deps = self.deps.clone();
        let pid = profile_id.to_string();
        let factory = move || {
            Ok(ProfileMcpHandler {
                profile_id: pid.clone(),
                deps: deps.clone(),
            })
        };
        let svc = StreamableHttpService::new(factory, session_manager, transport_cfg);
        let mut map = self.services.write().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(profile_id.to_string()).or_insert_with(|| svc.clone());
        Some(entry.clone())
    }

    pub fn remove_service(&self, profile_id: &str) {
        self.services
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(profile_id);
    }

    pub fn reload_transport_settings(&self) {
        self.services.write().unwrap_or_else(|e| e.into_inner()).clear();
    }

    pub fn notify_tools_changed(&self) {
        let peers: Vec<rmcp::Peer<RoleServer>> = {
            let p = self.deps.peers.lock().unwrap_or_else(|e| e.into_inner());
            p.clone()
        };
        if peers.is_empty() {
            return;
        }
        let peers_handle = self.deps.peers.clone();
        tokio::spawn(async move {
            let mut alive = Vec::new();
            for peer in peers {
                let r = tokio::time::timeout(
                    Duration::from_secs(3),
                    peer.send_notification(ServerNotification::ToolListChangedNotification(
                        ToolListChangedNotification::default(),
                    )),
                )
                .await;
                if matches!(r, Ok(Ok(()))) {
                    alive.push(peer);
                }
            }
            let mut p = peers_handle.lock().unwrap_or_else(|e| e.into_inner());
            *p = alive;
        });
    }
}