use crate::config::{ProfileConfig, ServerConfig};
use crate::observability::{redact_value, CallRecord, ObservabilityStore};
use meta_core::client::{InvokeOptions, SignatureMode};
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
    pub all_routes: HashMap<String, ApiTarget>,
    pub tool_rules: HashMap<String, ProductRule>,
    pub search_candidates: Vec<meta_core::search::SearchCandidate>,
    pub total_whitelist_apis: usize,
    pub pool_total: usize,
    pub readonly_skipped_count: usize,
    pub matched_api_names: Vec<String>,
    pub matched_details: Vec<Value>,
    pub whitelist_matches: std::collections::BTreeMap<String, Vec<String>>,
    pub warnings: Vec<String>,
}

use crate::config::ProductRule;

pub struct ToolRegistry {
    store: MetaStore,
    runtimes: RwLock<HashMap<String, Arc<ProfileRuntime>>>,
}

fn meta_tool_defs() -> Vec<Tool> {
    let search_schema = serde_json::from_value::<Map<String, Value>>(serde_json::json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "搜索关键词（支持中文描述或英文 API 名片段，如「安全组」「ECI 实例」「DescribeMetric」）" },
            "product": { "type": "string", "description": "可选：限定产品标识（如 ecs、eci、rds）" },
            "limit": { "type": "integer", "description": "返回候选数量上限，默认 10，范围 1-30" }
        },
        "required": ["query"]
    })).unwrap();
    let mut t_search = Tool::new(
        "search_tools",
        "在配置档白名单内按关键词搜索 API 接口。当需要调用的接口未直接出现在工具列表中或接口数量较多时，先用本工具检索找到目标接口的 tool_key。",
        search_schema,
    );
    t_search.annotations = Some(ToolAnnotations::new().read_only(true).destructive(false));

    let schema_schema = serde_json::from_value::<Map<String, Value>>(serde_json::json!({
        "type": "object",
        "properties": {
            "tool_name": { "type": "string", "description": "search_tools 返回的 tool_key（目标工具标识）" }
        },
        "required": ["tool_name"]
    })).unwrap();
    let mut t_schema = Tool::new(
        "get_tool_schema",
        "按需获取指定工具（tool_key）的完整参数 JSON Schema 与参数说明。在调用不熟悉的接口前建议先查看参数结构。",
        schema_schema,
    );
    t_schema.annotations = Some(ToolAnnotations::new().read_only(true).destructive(false));

    let call_schema = serde_json::from_value::<Map<String, Value>>(serde_json::json!({
        "type": "object",
        "properties": {
            "tool_name": { "type": "string", "description": "要调用的目标工具标识（来自 search_tools 的 tool_key）" },
            "params": { "type": "object", "description": "传给该 API 的参数 JSON 对象（字段名参考 get_tool_schema 返回的 inputSchema）", "additionalProperties": true },
            "region": { "type": "string", "description": "可选：本次调用使用的阿里云地域 ID（如 cn-hangzhou）" }
        },
        "required": ["tool_name"]
    })).unwrap();
    let t_call = Tool::new(
        "call_tool",
        "按 tool_key 调用本配置档白名单内的指定 API（严格遵守配置档的白名单与只读限制）。",
        call_schema,
    );

    vec![t_search, t_schema, t_call]
}

impl ToolRegistry {
    pub fn new(store: MetaStore) -> Self {
        Self { store, runtimes: RwLock::new(HashMap::new()) }
    }

    pub fn store(&self) -> &MetaStore { &self.store }

    pub fn build_profile(&self, profile: &ProfileConfig) -> Result<ProfileRuntime, String> {
        let mut all_routes: HashMap<String, ApiTarget> = HashMap::new();
        let mut tool_rules: HashMap<String, ProductRule> = HashMap::new();
        let mut search_candidates: Vec<meta_core::search::SearchCandidate> = Vec::new();
        let mut warnings = Vec::new();
        let mut used_names: HashSet<String> = HashSet::new();
        let mut pool_total = 0usize;
        let mut readonly_skipped_count = 0usize;
        let mut matched_details: Vec<Value> = Vec::new();
        let mut whitelist_matches: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
        // (tool_name, Tool, ApiTarget, importance_score, api_name)
        let mut built: Vec<(String, Tool, ApiTarget, f64, String)> = Vec::new();

        for rule in &profile.products {
            let (rv, items) = match self.store.list_apis(&rule.product, rule.version.as_deref()) {
                Ok(v) => v,
                Err(e) => {
                    warnings.push(format!("产品 '{}' 无法加载: {}", rule.product, e));
                    continue;
                }
            };
            for item in &items {
                if !rule.matches_api(&item.name, item.deprecated) { continue; }
                whitelist_matches.entry(rule.product.clone()).or_default().push(item.name.clone());
                pool_total += 1;
                let target = match self.store.get_api(&rv.dir, &item.name, Some(&rv.version)) {
                    Ok(t) => t,
                    Err(e) => {
                        warnings.push(format!("{} 加载失败: {}", item.name, e));
                        continue;
                    }
                };
                let ro = is_readonly_api(&target.api);
                if profile.readonly && !ro {
                    readonly_skipped_count += 1;
                    continue;
                }
                let aname = target.api.name.as_str();
                let is_high = aname.starts_with("Delete") || aname.starts_with("Terminate") || aname.starts_with("Release") || aname.starts_with("Destroy") || aname.starts_with("Remove");
                let risk = if ro { "read" } else if is_high { "high" } else { "write" };

                let base_name = tool_name_for(&target.dir, &target.api);
                let mut tool_key = base_name.clone();
                if used_names.contains(&tool_key) {
                    tool_key = format!("{}_{}", base_name, item.name.to_ascii_lowercase());
                }
                used_names.insert(tool_key.clone());

                // 通用第三方接口（配置了 base_url）默认不注入 region 参数
                let inject_region = profile.include_region_param && rule.base_url.is_none();
                let schema: Map<String, Value> = api_to_input_schema(&target.api, inject_region, "zh");
                let desc = if rule.base_url.is_some() {
                    format!("[第三方接口] {} ({})", tool_description(&target.api, "zh"), rule.base_url.as_deref().unwrap_or(""))
                } else {
                    tool_description(&target.api, "zh")
                };
                let mut tool = Tool::new(tool_key.clone(), desc, schema);
                tool.annotations = Some(ToolAnnotations::new().read_only(ro).destructive(!ro).open_world(true));

                search_candidates.push(meta_core::search::SearchCandidate {
                    product: target.dir.clone(),
                    product_name_zh: String::new(),
                    version: target.version.clone(),
                    api_name: target.api.name.clone(),
                    tool_key: tool_key.clone(),
                    description_zh: target.api.description_zh.clone().or_else(|| target.api.description_en.clone()).unwrap_or_default(),
                    importance_score: item.importance_score,
                    readonly: ro,
                    required_params: target.api.parameters.iter().filter(|p| p.required).map(|p| p.name.clone()).collect(),
                });

                all_routes.insert(tool_key.clone(), target.clone());
                tool_rules.insert(tool_key.clone(), rule.clone());
                matched_details.push(serde_json::json!({
                    "product": target.dir,
                    "action": target.api.name,
                    "tool_key": tool_key,
                    "risk": risk,
                    "readonly": ro,
                    "description": target.api.description_zh.clone().or_else(|| target.api.description_en.clone()).unwrap_or_default(),
                    "importance_score": item.importance_score,
                    "param_count": target.api.parameters.len(),
                }));
                built.push((tool_key, tool, target, item.importance_score, item.name.clone()));
            }
        }

        let total_whitelist = built.len();
        let expose_mode = profile.expose_mode.to_ascii_lowercase();
        let mut tools: Vec<Tool> = Vec::new();
        let mut routes: HashMap<String, ApiTarget> = HashMap::new();

        match expose_mode.as_str() {
            "meta" => {
                tools = meta_tool_defs();
            }
            "hybrid" => {
                built.sort_by(|a, b| {
                    b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.4.len().cmp(&b.4.len()))
                        .then_with(|| a.0.cmp(&b.0))
                });
                let take_n = profile.hybrid_flat_count.max(1).min(built.len());
                for (k, t, target, _, _) in built.into_iter().take(take_n) {
                    routes.insert(k, target);
                    tools.push(t);
                }
                tools.extend(meta_tool_defs());
            }
            _ => {
                // flat
                for (k, t, target, _, _) in built {
                    routes.insert(k, target);
                    tools.push(t);
                }
            }
        }

        tools.sort_by(|a, b| a.name.cmp(&b.name));
        if total_whitelist == 0 {
            warnings.push("当前规则未匹配到任何 API（或全部被只读/废弃过滤条件排除）".to_string());
        }
        Ok(ProfileRuntime {
            profile: profile.clone(),
            tools,
            routes,
            matched_api_names: all_routes.keys().cloned().collect(),
            all_routes,
            tool_rules,
            search_candidates,
            total_whitelist_apis: total_whitelist,
            pool_total,
            readonly_skipped_count,
            matched_details,
            whitelist_matches,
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
    pub sessions: Arc<Mutex<HashMap<String, crate::history::SessionInfo>>>,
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
    pub session_handle: Arc<std::sync::OnceLock<String>>,
}

impl ProfileMcpHandler {
    fn touch_session(&self, synced_version: Option<u64>) {
        let sid = match self.session_handle.get() {
            Some(s) => s,
            None => return,
        };
        let now = chrono::Utc::now().timestamp_millis();
        let mut map = self.deps.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(info) = map.get_mut(sid) {
            info.last_seen_ms = now;
            if let Some(v) = synced_version {
                info.last_synced_version = v;
            }
        }
    }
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
        let cur_ver = self.deps.config.read().unwrap_or_else(|e| e.into_inner()).config_version;
        let (cname, cver) = peer
            .peer_info()
            .map(|pi| (pi.client_info.name.clone(), pi.client_info.version.clone()))
            .unwrap_or_else(|| ("MCP 客户端".to_string(), "unknown".to_string()));
        let sid = self.session_handle.get_or_init(|| uuid::Uuid::new_v4().to_string()).clone();
        let now = chrono::Utc::now().timestamp_millis();
        {
            let mut map = self.deps.sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(sid, crate::history::SessionInfo {
                session_key: self.session_handle.get().unwrap().clone(),
                profile_id: self.profile_id.clone(),
                client_name: cname,
                client_version: cver,
                connected_at_ms: now,
                last_seen_ms: now,
                last_synced_version: cur_ver,
            });
        }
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
        let cur_ver = self.deps.config.read().unwrap_or_else(|e| e.into_inner()).config_version;
        self.touch_session(Some(cur_ver));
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
        self.touch_session(None);
        let start = Instant::now();
        self.deps.active_calls.fetch_add(1, Ordering::Relaxed);
        let _guard = ActiveCallGuard(self.deps.active_calls.clone());

        let mcp_tool_name = request.name.as_ref().to_string();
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
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: mcp_tool_name.clone(),
                    product: "-".into(), version: "-".into(), action: "-".into(), region: None,
                    arguments: redact_value(&Value::Object(args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false, http_status: None, error_code: Some("ProfileDisabled".into()), request_id: None, truncated: false,
                    response_preview: Some("配置档已禁用或已被删除".into()), timing: None,
                });
                return Ok(CallToolResult::error(vec![ContentBlock::text("该配置档已禁用或已被删除。".to_string())]).into());
            }
        };

        let rt = match self.deps.registry.get_or_build(&profile) {
            Ok(r) => r,
            Err(e) => return Ok(CallToolResult::error(vec![ContentBlock::text(format!("构建工具集失败: {e}"))]).into()),
        };

        let expose_mode = profile.expose_mode.to_ascii_lowercase();
        let is_meta_tool = expose_mode != "flat"
            && matches!(mcp_tool_name.as_str(), "search_tools" | "get_tool_schema" | "call_tool");

        // ---------- 元工具 1：search_tools（纯本地检索） ----------
        if is_meta_tool && mcp_tool_name == "search_tools" {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let prod_filter = args.get("product").and_then(|v| v.as_str()).map(|s| s.to_string());
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(10).clamp(1, 30) as usize;
            let (total_matches, items) = meta_core::search::search_candidates(&rt.search_candidates, &query, prod_filter.as_deref(), limit, true);
            let out_json = serde_json::json!({
                "query": query,
                "count": items.len(),
                "total_matches": total_matches,
                "matches": items,
                "next_step": "调用 get_tool_schema(tool_name) 查看完整参数结构，或直接调用 call_tool(tool_name, params) 执行接口。"
            });
            let out_str = serde_json::to_string_pretty(&out_json).unwrap_or_default();
            self.deps.observability.record(CallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                profile: self.profile_id.clone(),
                tool_name: "search_tools".into(),
                product: "mcp-meta".into(), version: "-".into(), action: "SearchTools".into(),
                region: None, arguments: redact_value(&Value::Object(args)),
                duration_ms: start.elapsed().as_millis() as u64,
                success: true, http_status: Some(200), error_code: None, request_id: None, truncated: false,
                response_preview: Some(out_str.clone()), timing: None,
            });
            return Ok(CallToolResult::success(vec![ContentBlock::text(out_str)]).into());
        }

        // ---------- 解析真实要调用的目标工具与参数 ----------
        let (target_key, target, mut real_args, mut arg_region): (String, ApiTarget, Map<String, Value>, Option<String>) =
            if is_meta_tool && mcp_tool_name == "get_tool_schema" {
                let inner_name = args.get("tool_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let target = rt.all_routes.get(&inner_name).cloned();
                match target {
                    Some(t) => {
                        let rule = rt.tool_rules.get(&inner_name).cloned();
                        let inject_region = profile.include_region_param && rule.as_ref().map(|r| r.base_url.is_none()).unwrap_or(true);
                        let schema = api_to_input_schema(&t.api, inject_region, "zh");
                        let out_json = serde_json::json!({
                            "tool_key": inner_name,
                            "product": t.dir,
                            "version": t.version,
                            "action": t.api.name,
                            "description_zh": t.api.description_zh,
                            "input_schema": schema,
                            "call_hint": "调用 call_tool 时传 { tool_name: 此处的 tool_key, params: 参数对象, region: 可选地域 }"
                        });
                        let out_str = serde_json::to_string_pretty(&out_json).unwrap_or_default();
                        self.deps.observability.record(CallRecord {
                            id: uuid::Uuid::new_v4().to_string(),
                            timestamp_ms: chrono::Utc::now().timestamp_millis(),
                            profile: self.profile_id.clone(),
                            tool_name: "get_tool_schema".into(),
                            product: "mcp-meta".into(), version: "-".into(), action: "GetToolSchema".into(),
                            region: None, arguments: redact_value(&Value::Object(args)),
                            duration_ms: start.elapsed().as_millis() as u64,
                            success: true, http_status: Some(200), error_code: None, request_id: None, truncated: false,
                            response_preview: Some(format!("查询 {} 的参数 schema 成功", inner_name)), timing: None,
                        });
                        return Ok(CallToolResult::success(vec![ContentBlock::text(out_str)]).into());
                    }
                    None => {
                        let msg = format!("未找到工具 '{inner_name}'（不在当前配置档白名单内），请先调用 search_tools 搜索正确的 tool_key。");
                        return Ok(CallToolResult::error(vec![ContentBlock::text(msg)]).into());
                    }
                }
            } else if is_meta_tool && mcp_tool_name == "call_tool" {
                let inner_name = args.get("tool_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let t_opt = rt.all_routes.get(&inner_name).cloned();
                let inner_params = args.get("params").and_then(|v| v.as_object()).cloned().unwrap_or_default();
                let inner_region = args.get("region").and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                match t_opt {
                    Some(t) => (inner_name, t, inner_params, inner_region),
                    None => {
                        let msg = format!("未找到工具 '{inner_name}'（不在白名单内），请先用 search_tools 搜索。");
                        self.deps.observability.record(CallRecord {
                            id: uuid::Uuid::new_v4().to_string(),
                            timestamp_ms: chrono::Utc::now().timestamp_millis(),
                            profile: self.profile_id.clone(),
                            tool_name: inner_name, product: "mcp-meta".into(), version: "-".into(), action: "call_tool".into(),
                            region: inner_region, arguments: redact_value(&Value::Object(inner_params)),
                            duration_ms: start.elapsed().as_millis() as u64,
                            success: false, http_status: None, error_code: Some("ToolNotFound".into()), request_id: None, truncated: false,
                            response_preview: Some(msg.clone()), timing: None,
                        });
                        return Ok(CallToolResult::error(vec![ContentBlock::text(msg)]).into());
                    }
                }
            } else {
                let found = rt.routes.get(&mcp_tool_name).cloned();
                match found {
                    Some(t) => (mcp_tool_name.clone(), t, std::mem::take(&mut args), None),
                    None => {
                        let hint = if expose_mode == "meta" {
                            "当前配置档为检索网关模式，请使用 search_tools 搜索后通过 call_tool 调用。"
                        } else {
                            "工具不在当前白名单内，请调用 tools/list 刷新列表。"
                        };
                        self.deps.observability.record(CallRecord {
                            id: uuid::Uuid::new_v4().to_string(),
                            timestamp_ms: chrono::Utc::now().timestamp_millis(),
                            profile: self.profile_id.clone(),
                            tool_name: mcp_tool_name.clone(), product: "-".into(), version: "-".into(), action: "-".into(),
                            region: None, arguments: redact_value(&Value::Object(args)),
                            duration_ms: start.elapsed().as_millis() as u64,
                            success: false, http_status: None, error_code: Some("ToolNotFound".into()), request_id: None, truncated: false,
                            response_preview: Some(hint.into()), timing: None,
                        });
                        return Ok(CallToolResult::error(vec![ContentBlock::text(hint.to_string())]).into());
                    }
                }
            };

        // 非元工具分支补充 arg_region（args 里的 region）
        if arg_region.is_none() && !is_meta_tool {
            arg_region = real_args.remove("region").and_then(|v| v.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty());
        }
        // 元工具 call_tool 分支若内层未传 region，params 里若有公共 region 也兼容
        if arg_region.is_none() && is_meta_tool {
            arg_region = real_args.get("region").and_then(|v| v.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty());
        }

        let target_desc = target.api.effective_cmd_name();
        let ro = is_readonly_api(&target.api);
        if profile.readonly && !ro {
            self.deps.observability.record(CallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                profile: self.profile_id.clone(),
                tool_name: target_key.clone(),
                product: target.dir.clone(), version: target.version.clone(), action: target.api.name.clone(),
                region: arg_region, arguments: redact_value(&Value::Object(real_args)),
                duration_ms: start.elapsed().as_millis() as u64,
                success: false, http_status: None, error_code: Some("ReadonlyBlocked".into()), request_id: None, truncated: false,
                response_preview: Some("只读模式拦截了写操作".into()), timing: None,
            });
            return Ok(CallToolResult::error(vec![ContentBlock::text("当前配置档处于只读模式，拒绝执行写操作接口。".to_string())]).into());
        }

        // 查找该工具对应的 ProductRule 以决定是否使用自定义 base_url / auth
        let rule = rt.tool_rules.get(&target_key).cloned();
        let custom_base = rule.as_ref().and_then(|r| r.base_url.clone()).filter(|s| !s.trim().is_empty());
        let custom_auth = rule.as_ref().and_then(|r| r.auth.clone());

        let signature_mode = std::env::var("ALIBABA_CLOUD_SIGNATURE_MODE").ok().and_then(|s| s.parse::<SignatureMode>().ok()).unwrap_or(SignatureMode::Auto);
        let timeout_secs = std::env::var("ALIBABA_CLOUD_TIMEOUT_SECS").ok().and_then(|s| s.parse::<u64>().ok()).unwrap_or(60);

        let (opts, final_region) = if let Some(bu) = custom_base {
            // 通用第三方接口：不要求阿里云凭证，不附带阿里云签名
            let o = InvokeOptions {
                credentials: None,
                region: None,
                endpoint: None,
                use_vpc: false,
                signature_mode,
                timeout_secs,
                max_output_bytes: profile.max_output_kb.max(1) * 1024,
                base_url: Some(bu),
                auth: custom_auth,
            };
            (o, None)
        } else {
            let resolved_cred = mcp_cfg.resolve_credential(profile.credential_id.as_deref());
            let (cred, profile_region) = match resolved_cred {
                Ok(v) => v,
                Err(e) => {
                    self.deps.observability.record(CallRecord {
                        id: uuid::Uuid::new_v4().to_string(),
                        timestamp_ms: chrono::Utc::now().timestamp_millis(),
                        profile: self.profile_id.clone(),
                        tool_name: target_key.clone(),
                        product: target.dir.clone(), version: target.version.clone(), action: target.api.name.clone(),
                        region: arg_region.clone(), arguments: redact_value(&Value::Object(real_args)),
                        duration_ms: start.elapsed().as_millis() as u64,
                        success: false, http_status: None, error_code: Some("CredentialError".into()), request_id: None, truncated: false,
                        response_preview: Some(e.clone()), timing: None,
                    });
                    return Ok(CallToolResult::error(vec![ContentBlock::text(format!("凭证解析失败: {e}。请在管理页面的「凭证管理」中检查凭证配置或设置环境变量。"))]).into());
                }
            };
            let reg = arg_region.clone().or(profile_cfg_region(&profile)).or(profile_region);
            let o = InvokeOptions {
                credentials: Some(cred),
                region: reg.clone(),
                endpoint: std::env::var("ALIBABA_CLOUD_ENDPOINT").ok(),
                use_vpc: std::env::var("ALIBABA_CLOUD_USE_VPC").map(|v| v.eq_ignore_ascii_case("true") || v == "1").unwrap_or(false),
                signature_mode,
                timeout_secs,
                max_output_bytes: profile.max_output_kb.max(1) * 1024,
                base_url: None,
                auth: None,
            };
            (o, reg)
        };

        let (invoke_res, bt) = meta_core::client::invoke_traced(&target, &real_args, &opts, final_region.as_deref()).await;
        let call_timing = Some(crate::observability::CallTiming {
            precheck_ms: (start.elapsed().as_millis() as u64).saturating_sub(bt.network_ms + bt.sign_ms + bt.serialize_ms),
            serialize_ms: bt.serialize_ms,
            sign_ms: bt.sign_ms,
            network_ms: bt.network_ms,
            network_executed: bt.network_attempted,
        });

        match invoke_res {
            Ok(out) => {
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: target_key.clone(),
                    product: target.dir.clone(), version: target.version.clone(), action: target_desc,
                    region: final_region, arguments: redact_value(&Value::Object(real_args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: true, http_status: Some(out.status), error_code: None, request_id: out.request_id,
                    truncated: out.truncated, response_preview: Some(out.text.clone()),
                    timing: call_timing.clone(),
                });
                Ok(CallToolResult::success(vec![ContentBlock::text(out.text)]).into())
            }
            Err(e) => {
                let (status, code, req_id) = match &e {
                    meta_core::Error::Api { status, code, request_id, .. } => (Some(*status), code.clone(), request_id.clone()),
                    _ => (None, Some("RequestError".to_string()), None),
                };
                self.deps.observability.record(CallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    timestamp_ms: chrono::Utc::now().timestamp_millis(),
                    profile: self.profile_id.clone(),
                    tool_name: target_key.clone(),
                    product: target.dir.clone(), version: target.version.clone(), action: target_desc,
                    region: final_region, arguments: redact_value(&Value::Object(real_args)),
                    duration_ms: start.elapsed().as_millis() as u64,
                    success: false, http_status: status, error_code: code, request_id: req_id,
                    truncated: false, response_preview: Some(e.to_string()),
                    timing: call_timing.clone(),
                });
                Ok(CallToolResult::error(vec![ContentBlock::text(format!("API 调用失败: {e}"))]).into())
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
                session_handle: Arc::new(std::sync::OnceLock::new()),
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