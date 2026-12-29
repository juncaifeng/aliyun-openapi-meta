use crate::config::{CredentialEntry, ObservabilityConfig, ProfileConfig};
use crate::observability::{redact_value, CallQuery};
use crate::state::AppState;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::sse::{Event, KeepAlive};
use axum::response::{IntoResponse, Response, Sse};
use axum::Json;
use meta_core::client::{InvokeOptions, invoke};
use meta_core::Error as CoreError;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_stream::wrappers::BroadcastStream;
use futures::StreamExt;

fn err_json(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn is_authorized(headers: &HeaderMap, expected: &str) -> bool {
    if let Some(v) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(t) = v.strip_prefix("Bearer ") {
            if t.trim() == expected {
                return true;
            }
        }
    }
    if let Some(v) = headers.get("x-admin-token").and_then(|v| v.to_str().ok()) {
        if v.trim() == expected {
            return true;
        }
    }
    false
}

pub async fn admin_auth_mw(
    State(state): State<Arc<AppState>>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    if path == "/api/health" {
        return next.run(req).await;
    }
    if let Some(token) = state.admin_token() {
        if !is_authorized(req.headers(), &token) {
            return err_json(StatusCode::UNAUTHORIZED, "需要有效的管理 Token（请在页面顶部输入或刷新）");
        }
    }
    next.run(req).await
}

pub async fn health(State(state): State<Arc<AppState>>) -> Response {
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "admin_auth_enabled": state.admin_token().is_some(),
        "mcp_auth_enabled": state.mcp_auth_token().is_some(),
        "host": state.listen_host,
        "port": state.listen_port,
        "loopback": state.is_loopback(),
    }))
    .into_response()
}

pub async fn bootstrap(State(state): State<Arc<AppState>>) -> Response {
    let (profiles, creds_view, allowed_hosts, mcp_token, obs) = {
        let cfg = state.config.read().unwrap_or_else(|e| e.into_inner());
        (
            cfg.profiles.clone(),
            cfg.credentials.iter().map(|c| c.to_view()).collect::<Vec<_>>(),
            cfg.allowed_hosts.clone(),
            cfg.mcp_auth_token.clone(),
            cfg.observability.clone(),
        )
    };
    let has_ak_env = std::env::var("ALIBABA_CLOUD_ACCESS_KEY_ID").map(|s| !s.is_empty()).unwrap_or(false)
        && std::env::var("ALIBABA_CLOUD_ACCESS_KEY_SECRET").map(|s| !s.is_empty()).unwrap_or(false);

    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "server": {
            "host": state.listen_host,
            "port": state.listen_port,
            "loopback": state.is_loopback(),
            "meta_dir": state.meta_dir.to_string_lossy(),
            "data_dir": state.data_dir.to_string_lossy(),
        },
        "auth": {
            "admin_auth_enabled": state.admin_token().is_some(),
            "mcp_auth_enabled": mcp_token.is_some(),
            "mcp_auth_token": mcp_token,
        },
        "env": {
            "has_ak_env": has_ak_env,
            "region": std::env::var("ALIBABA_CLOUD_REGION").ok(),
        },
        "allowed_hosts": allowed_hosts,
        "observability": obs,
        "profiles": profiles.iter().map(crate::config::mask_profile_auth).collect::<Vec<_>>(),
        "credentials": creds_view,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct ProductQuery {
    pub q: Option<String>,
    pub limit: Option<usize>,
}

pub async fn list_products(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ProductQuery>,
) -> Response {
    let products = match state.meta_store.list_products() {
        Ok(p) => p,
        Err(e) => return err_json(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let kw = q.q.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    let limit = q.limit.unwrap_or(100).min(500);
    let mut out = Vec::new();
    for p in products {
        if !kw.is_empty() {
            let hay = format!(
                "{} {} {} {}",
                p.dir,
                p.code,
                p.name_zh.clone().unwrap_or_default(),
                p.name_en.clone().unwrap_or_default()
            )
            .to_ascii_lowercase();
            if !hay.contains(&kw) {
                continue;
            }
        }
        out.push(json!({
            "dir": p.dir,
            "code": p.code,
            "name_zh": p.name_zh,
            "name_en": p.name_en,
            "api_style": p.api_style,
            "default_version": p.default_version,
            "versions": p.versions,
        }));
        if out.len() >= limit {
            break;
        }
    }
    Json(json!({ "items": out })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct ApiQuery {
    pub version: Option<String>,
}

pub async fn list_apis(
    State(state): State<Arc<AppState>>,
    Path(dir): Path<String>,
    Query(q): Query<ApiQuery>,
) -> Response {
    match state.meta_store.list_apis(&dir, q.version.as_deref()) {
        Ok((rv, items)) => {
            let mut versions = Vec::new();
            if let Ok(prods) = state.meta_store.list_products() {
                if let Some(p) = prods.iter().find(|p| p.dir.eq_ignore_ascii_case(&rv.dir)) {
                    versions = p.versions.clone();
                    if versions.is_empty() {
                        versions.push(rv.version.clone());
                    }
                }
            }
            let arr: Vec<Value> = items
                .into_iter()
                .map(|i| {
                    let hint = if i.name.starts_with("Describe")
                        || i.name.starts_with("List")
                        || i.name.starts_with("Get")
                        || i.name.starts_with("Query")
                        || i.name.starts_with("Search")
                    {
                        "read"
                    } else {
                        "write"
                    };
                    json!({
                        "name": i.name,
                        "cmd_name": i.cmd_name,
                        "description": i.description_zh.or(i.description_en).unwrap_or_default(),
                        "deprecated": i.deprecated,
                        "kind_hint": hint,
                    })
                })
                .collect();
            Json(json!({
                "dir": rv.dir,
                "version": rv.version,
                "versions": versions,
                "items": arr,
            }))
            .into_response()
        }
        Err(e) => err_json(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

fn build_profile_summary(state: &AppState, p: &ProfileConfig) -> Value {
    let (count, warnings) = if !p.enabled {
        (0, Vec::new())
    } else {
        match state.registry.get_or_build(p) {
            Ok(rt) => (rt.tools.len(), rt.warnings.clone()),
            Err(e) => (0, vec![e]),
        }
    };
    json!({
        "profile": crate::config::mask_profile_auth(p),
        "tool_count": count,
        "warnings": warnings,
        "path": if p.id == "default" { "/mcp".to_string() } else { format!("/mcp/{}", p.id) },
    })
}

pub async fn list_profiles(State(state): State<Arc<AppState>>) -> Response {
    let profiles = state
        .config
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .profiles
        .clone();
    let items: Vec<Value> = profiles.iter().map(|p| build_profile_summary(&state, p)).collect();
    Json(json!({ "items": items })).into_response()
}

pub async fn create_profile(
    State(state): State<Arc<AppState>>,
    Json(p): Json<ProfileConfig>,
) -> Response {
    if let Err(e) = p.validate() {
        return err_json(StatusCode::BAD_REQUEST, e);
    }
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        if cfg.profiles.iter().any(|x| x.id == p.id) {
            return err_json(StatusCode::CONFLICT, format!("配置档 ID '{}' 已存在", p.id));
        }
        cfg.profiles.push(p.clone());
    }
    if let Err(e) = state.persist_config() {
        return err_json(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    state.registry.invalidate(&p.id);
    state.mcp_manager.notify_tools_changed();
    Json(build_profile_summary(&state, &p)).into_response()
}

pub async fn update_profile(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(mut p): Json<ProfileConfig>,
) -> Response {
    p.id = id.clone();
    if let Err(e) = p.validate() {
        return err_json(StatusCode::BAD_REQUEST, e);
    }
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        let idx = cfg.profiles.iter().position(|x| x.id == id);
        match idx {
            Some(i) => {
                crate::config::merge_profile_auth_secrets(&mut p, &cfg.profiles[i]);
                cfg.profiles[i] = p.clone();
            }
            None => return err_json(StatusCode::NOT_FOUND, "配置档不存在"),
        }
    }
    if let Err(e) = state.persist_config() {
        return err_json(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    state.registry.invalidate(&id);
    // 注意：这里不能移除 StreamableHttpService，否则已连接的 MCP session 会丢失！
    // 仅失效工具缓存即可，ProfileMcpHandler 下一次 list_tools/call_tool 会自动使用最新配置。
    state.mcp_manager.notify_tools_changed();
    Json(build_profile_summary(&state, &p)).into_response()
}

pub async fn delete_profile(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        if cfg.profiles.len() <= 1 {
            return err_json(StatusCode::BAD_REQUEST, "至少保留一个配置档");
        }
        cfg.profiles.retain(|p| p.id != id);
    }
    state.registry.invalidate(&id);
    state.mcp_manager.remove_service(&id);
    let _ = state.persist_config();
    state.mcp_manager.notify_tools_changed();
    Json(json!({ "ok": true })).into_response()
}

pub async fn preview_profile(
    State(state): State<Arc<AppState>>,
    Json(p): Json<ProfileConfig>,
) -> Response {
    match state.registry.build_profile(&p) {
        Ok(rt) => {
            let tools: Vec<Value> = rt
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description.as_deref().unwrap_or(""),
                    })
                })
                .collect();
            Json(json!({
                "tool_count": rt.tools.len(),
                "total_whitelist_apis": rt.total_whitelist_apis,
                "tools": tools,
                "warnings": rt.warnings,
            }))
            .into_response()
        }
        Err(e) => Json(json!({ "tool_count": 0, "total_whitelist_apis": 0, "tools": [], "warnings": [e] })).into_response(),
    }
}

pub async fn list_credentials(State(state): State<Arc<AppState>>) -> Response {
    let views: Vec<_> = state
        .config
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .credentials
        .iter()
        .map(|c| c.to_view())
        .collect();
    Json(json!({ "items": views })).into_response()
}

pub async fn create_credential(
    State(state): State<Arc<AppState>>,
    Json(c): Json<CredentialEntry>,
) -> Response {
    if c.id.trim().is_empty() {
        return err_json(StatusCode::BAD_REQUEST, "凭证 ID 不能为空");
    }
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        if cfg.credentials.iter().any(|x| x.id == c.id) {
            return err_json(StatusCode::CONFLICT, "凭证 ID 已存在");
        }
        cfg.credentials.push(c.clone());
    }
    let _ = state.persist_config();
    Json(json!({ "ok": true, "item": c.to_view() })).into_response()
}

pub async fn update_credential(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(mut incoming): Json<CredentialEntry>,
) -> Response {
    incoming.id = id.clone();
    let saved = {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        let idx = match cfg.credentials.iter().position(|c| c.id == id) {
            Some(i) => i,
            None => return err_json(StatusCode::NOT_FOUND, "凭证不存在"),
        };
        let old = cfg.credentials[idx].clone();
        if incoming.access_key_id.as_deref().unwrap_or("").is_empty() {
            incoming.access_key_id = old.access_key_id.clone();
        }
        if incoming.access_key_secret.as_deref().unwrap_or("").is_empty() {
            incoming.access_key_secret = old.access_key_secret.clone();
        }
        if incoming.security_token.as_deref().unwrap_or("").is_empty() {
            incoming.security_token = old.security_token.clone();
        }
        cfg.credentials[idx] = incoming.clone();
        incoming
    };
    let _ = state.persist_config();
    Json(json!({ "ok": true, "item": saved.to_view() })).into_response()
}

pub async fn delete_credential(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    if id == "env-default" {
        return err_json(StatusCode::BAD_REQUEST, "内置默认环境变量凭证不可删除");
    }
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        cfg.credentials.retain(|c| c.id != id);
        for p in &mut cfg.profiles {
            if p.credential_id.as_deref() == Some(id.as_str()) {
                p.credential_id = Some("env-default".into());
            }
        }
    }
    let _ = state.persist_config();
    Json(json!({ "ok": true })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct TestCredentialReq {
    pub credential_id: Option<String>,
    pub credential: Option<CredentialEntry>,
}

pub async fn test_credential(
    State(state): State<Arc<AppState>>,
    Json(body): Json<TestCredentialReq>,
) -> Response {
    let cred_entry = if let Some(mut c) = body.credential {
        if c.access_key_secret.as_deref().unwrap_or("").is_empty() {
            let cfg = state.config.read().unwrap_or_else(|e| e.into_inner());
            if let Some(old) = cfg.credentials.iter().find(|x| x.id == c.id) {
                c.access_key_secret = old.access_key_secret.clone();
                if c.security_token.as_deref().unwrap_or("").is_empty() {
                    c.security_token = old.security_token.clone();
                }
            }
        }
        c
    } else {
        let id = body.credential_id.as_deref().unwrap_or("env-default");
        let cfg = state.config.read().unwrap_or_else(|e| e.into_inner());
        match cfg.credentials.iter().find(|x| x.id == id) {
            Some(c) => c.clone(),
            None => CredentialEntry {
                id: "env".into(),
                name: "env".into(),
                kind: crate::config::CredentialKind::Env,
                access_key_id: None,
                access_key_secret: None,
                security_token: None,
                profile_name: None,
            },
        }
    };

    let (cred, region) = match cred_entry.resolve() {
        Ok(v) => v,
        Err(e) => return Json(json!({ "ok": false, "message": e })).into_response(),
    };

    let target = match state.meta_store.get_api("sts", "GetCallerIdentity", None) {
        Ok(t) => t,
        Err(e) => return Json(json!({ "ok": false, "message": format!("加载 STS 元数据失败: {e}") })).into_response(),
    };

    let opts = InvokeOptions {
        credentials: Some(cred),
        region,
        timeout_secs: 15,
        ..Default::default()
    };
    match invoke(&target, &Map::new(), &opts, None).await {
        Ok(out) => Json(json!({ "ok": true, "message": "凭证验证通过", "result": out.text })).into_response(),
        Err(e) => Json(json!({ "ok": false, "message": e.to_string() })).into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct SettingsUpdate {
    pub admin_token: Option<String>,
    pub clear_admin_token: Option<bool>,
    pub mcp_auth_token: Option<String>,
    pub clear_mcp_auth_token: Option<bool>,
    pub allowed_hosts: Option<Vec<String>>,
    pub observability: Option<ObservabilityConfig>,
}

pub async fn update_settings(
    State(state): State<Arc<AppState>>,
    Json(u): Json<SettingsUpdate>,
) -> Response {
    {
        let mut cfg = state.config.write().unwrap_or_else(|e| e.into_inner());
        if let Some(c) = u.clear_admin_token {
            if c {
                cfg.admin_token = None;
            }
        }
        if let Some(t) = u.admin_token {
            if !t.trim().is_empty() {
                cfg.admin_token = Some(t.trim().to_string());
            }
        }
        if let Some(c) = u.clear_mcp_auth_token {
            if c {
                cfg.mcp_auth_token = None;
            }
        }
        if let Some(t) = u.mcp_auth_token {
            if !t.trim().is_empty() {
                cfg.mcp_auth_token = Some(t.trim().to_string());
            }
        }
        if let Some(h) = u.allowed_hosts {
            cfg.allowed_hosts = h;
        }
        if let Some(o) = u.observability.clone() {
            cfg.observability = o.clone();
            state.observability.update_config(o);
        }
    }
    if let Err(e) = state.persist_config() {
        return err_json(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    state.mcp_manager.reload_transport_settings();
    Json(json!({
        "ok": true,
        "admin_auth_enabled": state.admin_token().is_some(),
        "mcp_auth_enabled": state.mcp_auth_token().is_some(),
    }))
    .into_response()
}

pub async fn query_calls(
    State(state): State<Arc<AppState>>,
    Query(q): Query<CallQuery>,
) -> Response {
    let (items, total) = state.observability.query(&q);
    Json(json!({ "items": items, "total": total })).into_response()
}

pub async fn stream_calls(State(state): State<Arc<AppState>>) -> Response {
    let rx = state.observability.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(rec) => Some(Ok::<Event, Infallible>(
                Event::default().event("call").json_data(&rec).unwrap_or_else(|_| Event::default()),
            )),
            Err(_) => None,
        }
    });
    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response()
}

pub async fn stats(State(state): State<Arc<AppState>>) -> Response {
    let s = state.observability.stats();
    let profiles = state.config.read().unwrap_or_else(|e| e.into_inner()).profiles.clone();
    let mut tool_total = 0usize;
    let mut enabled_profiles = 0usize;
    for p in &profiles {
        if p.enabled {
            enabled_profiles += 1;
            if let Ok(rt) = state.registry.get_or_build(p) {
                tool_total += rt.tools.len();
            }
        }
    }
    let rate = if s.total_calls > 0 {
        let r = (s.success_calls as f64 / s.total_calls as f64) * 100.0;
        (r * 10.0).round() / 10.0
    } else {
        100.0
    };

    Json(json!({
        "total_calls": s.total_calls,
        "success_calls": s.success_calls,
        "error_calls": s.error_calls,
        "success_rate": rate,
        "avg_duration_ms": s.avg_duration_ms,
        "hourly": s.hourly,
        "enabled_profiles": enabled_profiles,
        "tool_total": tool_total,
        "active_calls": state.active_calls.load(std::sync::atomic::Ordering::Relaxed),
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct DebugInvokeReq {
    pub product: String,
    pub api: String,
    pub version: Option<String>,
    pub params: Option<Value>,
    pub region: Option<String>,
    pub credential_id: Option<String>,
    pub profile_id: Option<String>,
}

pub async fn debug_invoke(
    State(state): State<Arc<AppState>>,
    Json(req): Json<DebugInvokeReq>,
) -> Response {
    let start = Instant::now();
    let target = match state.meta_store.get_api(&req.product, &req.api, req.version.as_deref()) {
        Ok(t) => t,
        Err(e) => return err_json(StatusCode::BAD_REQUEST, e.to_string()),
    };
    let (cred_id, prof_region) = {
        let cfg = state.config.read().unwrap_or_else(|e| e.into_inner());
        let cid = req.credential_id.clone().or_else(|| {
            req.profile_id
                .as_ref()
                .and_then(|pid| cfg.profiles.iter().find(|p| &p.id == pid))
                .and_then(|p| p.credential_id.clone())
        });
        let pr = req.profile_id.as_ref().and_then(|pid| {
            cfg.profiles
                .iter()
                .find(|p| &p.id == pid)
                .and_then(|p| p.default_region.clone())
        });
        (cid, pr)
    };
    let (cred, profile_region) = {
        let cfg = state.config.read().unwrap_or_else(|e| e.into_inner());
        match cfg.resolve_credential(cred_id.as_deref()) {
            Ok(v) => v,
            Err(e) => return Json(json!({ "ok": false, "message": format!("凭证错误: {e}") })).into_response(),
        }
    };

    let params = req.params.unwrap_or_else(|| json!({}));
    let params_map = match params {
        Value::Object(m) => m,
        _ => return err_json(StatusCode::BAD_REQUEST, "params 必须是 JSON 对象"),
    };

    let region = req.region.or(prof_region).or(profile_region);
    let opts = InvokeOptions {
        credentials: Some(cred),
        region: region.clone(),
        timeout_secs: 30,
        max_output_bytes: 128 * 1024,
        ..Default::default()
    };

    let result = invoke(&target, &params_map, &opts, region.as_deref()).await;
    let duration_ms = start.elapsed().as_millis() as u64;

    match result {
        Ok(out) => {
            state.observability.record(crate::observability::CallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                profile: "debug-console".into(),
                tool_name: format!("{}_{}", target.dir, target.api.effective_cmd_name()),
                product: target.dir.clone(),
                version: target.version.clone(),
                action: target.api.name.clone(),
                region,
                arguments: redact_value(&Value::Object(params_map)),
                duration_ms,
                success: true,
                http_status: Some(out.status),
                error_code: None,
                request_id: out.request_id.clone(),
                truncated: out.truncated,
                response_preview: Some(out.text.clone()),
            });
            Json(json!({ "ok": true, "duration_ms": duration_ms, "result": out.text, "request_id": out.request_id })).into_response()
        }
        Err(e) => {
            let (status, code, req_id) = match &e {
                CoreError::Api { status, code, request_id, .. } => (Some(*status), code.clone(), request_id.clone()),
                _ => (None, None, None),
            };
            state.observability.record(crate::observability::CallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                profile: "debug-console".into(),
                tool_name: format!("{}_{}", target.dir, target.api.effective_cmd_name()),
                product: target.dir.clone(),
                version: target.version.clone(),
                action: target.api.name.clone(),
                region,
                arguments: redact_value(&Value::Object(params_map)),
                duration_ms,
                success: false,
                http_status: status,
                error_code: code,
                request_id: req_id,
                truncated: false,
                response_preview: Some(e.to_string()),
            });
            Json(json!({ "ok": false, "duration_ms": duration_ms, "message": e.to_string() })).into_response()
        }
    }
}

pub async fn mcp_dispatch(
    state: Arc<AppState>,
    req: Request,
    profile_id: &str,
) -> Response {
    if let Some(expected) = state.mcp_auth_token() {
        if !is_authorized(req.headers(), &expected) {
            return (
                StatusCode::UNAUTHORIZED,
                [(header::WWW_AUTHENTICATE, "Bearer")],
                Json(json!({ "error": "unauthorized", "message": "MCP 请求需要有效的 Bearer Token" })),
            )
                .into_response();
        }
    }

    let svc = match state.mcp_manager.get_service(profile_id) {
        Some(s) => s,
        None => return err_json(StatusCode::NOT_FOUND, format!("配置档 '{}' 不存在或已禁用", profile_id)),
    };

    match tower::ServiceExt::oneshot(svc, req).await {
        Ok(resp) => {
            let (parts, body) = resp.into_parts();
            Response::from_parts(parts, axum::body::Body::new(body))
        }
        Err(_) => err_json(StatusCode::INTERNAL_SERVER_ERROR, "MCP transport error"),
    }
}

#[derive(Debug, Deserialize)]
pub struct GlobalSearchQuery {
    pub q: Option<String>,
    pub product: Option<String>,
    pub limit: Option<usize>,
}

pub async fn global_search_apis(
    State(state): State<Arc<AppState>>,
    Query(q): Query<GlobalSearchQuery>,
) -> Response {
    let query = q.q.as_deref().unwrap_or("");
    if query.trim().is_empty() && q.product.as_deref().unwrap_or("").is_empty() {
        return Json(json!({ "items": [], "total": 0 })).into_response();
    }
    let candidates = match state.meta_store.search_index_entries() {
        Ok(c) => c,
        Err(e) => return err_json(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let (total, items) = meta_core::search::search_candidates(&candidates, query, q.product.as_deref(), q.limit.unwrap_or(30).clamp(1, 50), true);
    Json(json!({ "items": items, "total": total })).into_response()
}

pub async fn reload_meta_cache(State(state): State<Arc<AppState>>) -> Response {
    state.meta_store.clear_cache();
    state.registry.invalidate_all();
    let count = state.meta_store.list_products().map(|v| v.len()).unwrap_or(0);
    Json(json!({
        "ok": true,
        "product_count": count,
        "message": format!("元数据缓存已刷新，当前共识别 {count} 个产品（含自定义目录）")
    })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct OpenApiImportReq {
    pub document: String,
    pub product_key: String,
    pub version: Option<String>,
    pub base_url: Option<String>,
    pub auth: Option<meta_core::model::GenericAuth>,
}

pub async fn import_openapi(
    State(state): State<Arc<AppState>>,
    Json(body): Json<OpenApiImportReq>,
) -> Response {
    if body.document.trim().is_empty() {
        return err_json(StatusCode::BAD_REQUEST, "请粘贴或上传 OpenAPI JSON/YAML 文档内容");
    }
    match crate::openapi_import::import_openapi_document(
        &body.document,
        &body.product_key,
        body.version.as_deref(),
        body.base_url.as_deref(),
        body.auth,
        &state.meta_dir,
    ) {
        Ok((rule, count, warnings, out_dir)) => {
            state.meta_store.clear_cache();
            state.registry.invalidate_all();
            Json(json!({
                "ok": true,
                "imported_count": count,
                "warnings": warnings,
                "out_dir": out_dir,
                "rule": rule
            })).into_response()
        }
        Err(e) => err_json(StatusCode::BAD_REQUEST, e),
    }
}
