use aliyun_server::build_app;
use aliyun_server::config::{CredentialEntry, CredentialKind, ProductRule, ProfileConfig, ServerConfig};
use aliyun_server::state::AppState;
use meta_core::provider::MetaStore;
use serde_json::{Value, json};

const ADMIN_TOK: &str = "test-admin-token";
const MCP_TOK: &str = "test-mcp-token";

fn parse_mcp_response(text: &str, content_type: &str) -> Value {
    if content_type.contains("text/event-stream") {
        for line in text.lines() {
            if let Some(data) = line.strip_prefix("data:") {
                let d = data.trim();
                if let Ok(v) = serde_json::from_str::<Value>(d) {
                    return v;
                }
            }
        }
        panic!("SSE body 中未解析到 JSON data: {text}");
    }
    serde_json::from_str(text).unwrap_or_else(|e| panic!("JSON 解析失败 {e}: {text}"))
}

#[tokio::test]
async fn http_mcp_auth_hot_reload_and_observability() {
    let repo_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let meta_store = MetaStore::from_dir(&repo_root).unwrap();

    let data_dir = std::env::temp_dir().join(format!("aliyun-server-e2e-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&data_dir).unwrap();

    let profile = ProfileConfig {
        id: "default".into(),
        name: "测试配置档".into(),
        description: "e2e".into(),
        enabled: true,
        readonly: false,
        include_region_param: true,
        max_output_kb: 64,
        default_region: Some("cn-hangzhou".into()),
        credential_id: Some("env-default".into()),
        expose_mode: "flat".into(),
        hybrid_flat_count: 30,
        products: vec![ProductRule {
            product: "sts".into(),
            version: None,
            apis: vec!["GetCallerIdentity".into(), "AssumeRole".into()],
            exclude: vec![],
            base_url: None,
            auth: None, locked: false, unlocked_apis: None }],
    };

    let mut cfg = ServerConfig::default();
    cfg.credentials.push(CredentialEntry {
        id: "offline-fake".into(),
        name: "离线假凭证".into(),
        kind: CredentialKind::AkSk,
        access_key_id: Some("LTAI_OFFLINE_TEST_KEY".into()),
        access_key_secret: Some("offline_fake_secret_for_param_check".into()),
        security_token: None,
        profile_name: None,
            last_verified_at_ms: None,
    });
    cfg.admin_token = Some(ADMIN_TOK.into());
    cfg.mcp_auth_token = Some(MCP_TOK.into());
    cfg.profiles = vec![profile];

    let state = AppState::new(
        cfg,
        data_dir.clone(),
        repo_root.clone(),
        meta_store,
        "127.0.0.1".into(),
        0,
    )
    .unwrap();
    let app = build_app(state.clone());

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::new();

    let r = client.get(format!("{base}/api/bootstrap")).send().await.unwrap();
    assert_eq!(r.status(), 401);

    let r = client.post(format!("{base}/mcp")).json(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})).send().await.unwrap();
    assert_eq!(r.status(), 401);

    let init_resp = client
        .post(format!("{base}/mcp"))
        .header("Authorization", format!("Bearer {MCP_TOK}"))
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0", "id": 11, "method": "initialize",
            "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "e2e-test", "version": "1.0"}}
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(init_resp.status(), 200);
    let session_id = init_resp.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
    let ct = init_resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let body_text = init_resp.text().await.unwrap();
    let init_json = parse_mcp_response(&body_text, &ct);
    assert!(init_json["result"]["serverInfo"].is_object(), "init_json: {init_json}");

    let make_mcp_req = |body: Value| {
        let mut rb = client
            .post(format!("{base}/mcp"))
            .header("Authorization", format!("Bearer {MCP_TOK}"))
            .header("Accept", "application/json, text/event-stream");
        if let Some(sid) = &session_id {
            rb = rb.header("mcp-session-id", sid.clone());
        }
        rb.json(&body)
    };

    let n = make_mcp_req(json!({"jsonrpc":"2.0","method":"notifications/initialized"})).send().await.unwrap();
    assert!(n.status() == 202 || n.status() == 200, "initialized status: {}", n.status());

    let tl_resp = make_mcp_req(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})).send().await.unwrap();
    let tl_ct = tl_resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let tl_text = tl_resp.text().await.unwrap();
    let tl_json = parse_mcp_response(&tl_text, &tl_ct);
    let tools = tl_json["result"]["tools"].as_array().unwrap().clone();
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(names.contains(&"sts_get_caller_identity") && names.contains(&"sts_assume_role"), "初始工具: {names:?}");

    // 在线热更新配置档
    let mut new_profile = state.config.read().unwrap().profiles[0].clone();
    new_profile.products = vec![ProductRule {
        product: "sts".into(),
        version: None,
        apis: vec!["GetCallerIdentity".into()],
        exclude: vec![],
        base_url: None,
        auth: None, locked: false, unlocked_apis: None }];
    let upd = client
        .put(format!("{base}/api/profiles/default"))
        .header("Authorization", format!("Bearer {ADMIN_TOK}"))
        .json(&new_profile)
        .send()
        .await
        .unwrap();
    assert_eq!(upd.status(), 200);

    let tl_resp2 = make_mcp_req(json!({"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}})).send().await.unwrap();
    let tl_ct2 = tl_resp2.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let tl_json2 = parse_mcp_response(&tl_resp2.text().await.unwrap(), &tl_ct2);
    let names2: Vec<&str> = tl_json2["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    assert_eq!(names2, vec!["sts_get_caller_identity"], "热更新后工具列表未即时生效: {names2:?}");

    // 凭证脱敏测试
    let cred = json!({
        "id": "cred-ak", "name": "测试AK", "kind": "ak_sk",
        "access_key_id": "LTAI_TEST_123456", "access_key_secret": "SUPER_SECRET_VALUE_999", "security_token": null, "profile_name": null
    });
    let cr = client.post(format!("{base}/api/credentials"))
        .header("Authorization", format!("Bearer {ADMIN_TOK}"))
        .json(&cred).send().await.unwrap();
    assert_eq!(cr.status(), 200);
    let cr_body: Value = cr.json().await.unwrap();
    assert!(cr_body["item"]["access_key_secret"].is_null());
    assert_eq!(cr_body["item"]["has_secret"], true);

    let apis_r = client.get(format!("{base}/api/catalog/products/ecs/apis"))
        .header("Authorization", format!("Bearer {ADMIN_TOK}")).send().await.unwrap();
    assert_eq!(apis_r.status(), 200);
    let apis_j: Value = apis_r.json().await.unwrap();
    assert!(apis_j["items"].as_array().unwrap().len() > 100);

    // 401 检查
    let dbg401 = client.post(format!("{base}/api/debug/invoke"))
        .json(&json!({"product": "sts", "api": "AssumeRole", "params": {}}))
        .send().await.unwrap();
    assert_eq!(dbg401.status(), 401);

    // 离线触发一次参数校验失败调用（不发外网）用于验证观测落库与脱敏
    let dbg = client.post(format!("{base}/api/debug/invoke"))
        .header("Authorization", format!("Bearer {ADMIN_TOK}"))
        .json(&json!({
            "product": "sts", "api": "AssumeRole", "credential_id": "offline-fake", "params": {"AccessKeySecret": "SHOULD_BE_REDACTED"}
        }))
        .send().await.unwrap();
    let dbg_j: Value = dbg.json().await.unwrap();
    assert_eq!(dbg_j["ok"], false);
    assert!(dbg_j["message"].as_str().unwrap().contains("role-arn") || dbg_j["message"].as_str().unwrap().contains("RoleArn"), "期望缺少必填参数提示: {dbg_j}");

    let calls_r = client.get(format!("{base}/api/calls"))
        .header("Authorization", format!("Bearer {ADMIN_TOK}")).send().await.unwrap();
    let calls_j: Value = calls_r.json().await.unwrap();
    assert!(calls_j["total"].as_i64().unwrap() >= 1);
    let first = &calls_j["items"][0];
    assert_eq!(first["success"], false);
    assert_eq!(first["arguments"]["AccessKeySecret"], "******", "敏感字段应脱敏: {first}");

    assert!(data_dir.join("config.json").exists());

    let _ = std::fs::remove_dir_all(&data_dir);
}