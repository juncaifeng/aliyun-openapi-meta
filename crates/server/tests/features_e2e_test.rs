use aliyun_server::build_app;
use aliyun_server::config::{ProductRule, ProfileConfig, ServerConfig};
use aliyun_server::state::AppState;
use meta_core::provider::MetaStore;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn parse_mcp(text: &str, ct: &str) -> Value {
    if ct.contains("text/event-stream") || text.trim_start().starts_with("data:") {
        for line in text.lines() {
            if let Some(d) = line.strip_prefix("data:") {
                let s = d.trim();
                if s.starts_with('{') {
                    if let Ok(v) = serde_json::from_str::<Value>(s) { return v; }
                }
            }
        }
    }
    serde_json::from_str(text).unwrap_or_else(|e| panic!("parse mcp fail: {e} body={text}"))
}

async fn start_fake_third_party_server() -> (String, tokio::sync::mpsc::UnboundedReceiver<(String, String, String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = listener.accept().await else { break };
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 1024];
                let header_end = loop {
                    let n = s.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 { return; }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") { break p + 4; }
                };
                let ht = String::from_utf8_lossy(&buf[..header_end]).to_string();
                let mut lines = ht.split("\r\n");
                let first = lines.next().unwrap_or("").to_string();
                let mut cl = 0usize;
                for l in lines {
                    if let Some((k, v)) = l.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") { cl = v.trim().parse().unwrap_or(0); }
                    }
                }
                let mut body = buf[header_end..].to_vec();
                while body.len() < cl {
                    let n = s.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 { break; }
                    body.extend_from_slice(&tmp[..n]);
                }
                let _ = tx.send((first, ht, String::from_utf8_lossy(&body).to_string(), String::new()));
                let resp = "{\"created\":true,\"id\":42,\"source\":\"fake-third-party\"}";
                let r = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", resp.len(), resp);
                let _ = s.write_all(r.as_bytes()).await;
            });
        }
    });
    (format!("http://127.0.0.1:{}", addr.port()), rx)
}

async fn spawn_test_server(meta_root: &Path, cfg: ServerConfig) -> (String, PathBuf) {
    let data_dir = std::env::temp_dir().join(format!("aliyun-feat-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&data_dir).unwrap();
    let meta_store = MetaStore::from_dir(meta_root).unwrap();
    let state = AppState::new(cfg, data_dir.clone(), meta_root.to_path_buf(), meta_store, "127.0.0.1".into(), 0).unwrap();
    let app = build_app(state);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
    (format!("http://127.0.0.1:{port}"), data_dir)
}

#[tokio::test]
async fn feature1_custom_meta_hot_reload_without_restart() {
    // 独立临时 meta 根目录，完全隔离仓库 canonical
    let meta_root = std::env::temp_dir().join(format!("custom-meta-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(meta_root.join("metadatas")).unwrap();
    std::fs::write(meta_root.join("metadatas/products.json"), r#"{"products":[]}"#).unwrap();
    let d = meta_root.join("canonical").join("my-custom").join("1.0.0");
    std::fs::create_dir_all(&d).unwrap();

    // 只放 API 文件，甚至不写 version.json（测试目录自动扫描补全）
    let api1 = r#"{"name":"CustomAlpha","cmd_name":"custom-alpha","description_zh":"自定义测试接口甲","operation":{"api_style":"ROA","method":"GET","url":"/alpha"},"parameters":[]}"#;
    std::fs::write(d.join("CustomAlpha.json"), api1).unwrap();

    let mut cfg = ServerConfig::default();
    cfg.profiles = vec![ProfileConfig {
        id: "default".into(), name: "自定义".into(), description: "".into(),
        enabled: true, readonly: true, include_region_param: true, max_output_kb: 64,
        default_region: None, credential_id: None,
        products: vec![ProductRule { product: "my-custom".into(), version: Some("1.0.0".into()), apis: vec!["*".into()], exclude: vec![], base_url: None, auth: None, locked: false, unlocked_apis: None }],
        expose_mode: "flat".into(), hybrid_flat_count: 30,
    }];
    let (base, _data_dir) = spawn_test_server(&meta_root, cfg).await;
    let client = reqwest::Client::new();

    // 验证未登记在 products.json 的自定义目录能在产品列表搜到
    let p: Value = client.get(format!("{base}/api/catalog/products?q=my-custom")).send().await.unwrap().json().await.unwrap();
    assert!(p["items"].as_array().unwrap().iter().any(|x| x["dir"] == "my-custom"), "自定义目录应被自动扫描识别: {p}");

    let a: Value = client.get(format!("{base}/api/catalog/products/my-custom/apis")).send().await.unwrap().json().await.unwrap();
    assert!(a["items"].as_array().unwrap().iter().any(|x| x["name"] == "CustomAlpha"), "未写 version.json 的磁盘文件应能被补全识别: {a}");

    // 往磁盘写第二个接口文件，然后调用刷新缓存接口（不重启服务）
    let api2 = r#"{"name":"CustomBeta","cmd_name":"custom-beta","description_zh":"自定义测试接口乙","operation":{"api_style":"ROA","method":"GET","url":"/beta"},"parameters":[]}"#;
    std::fs::write(d.join("CustomBeta.json"), api2).unwrap();

    let rl: Value = client.post(format!("{base}/api/meta/reload")).send().await.unwrap().json().await.unwrap();
    assert_eq!(rl["ok"], true);

    let a2: Value = client.get(format!("{base}/api/catalog/products/my-custom/apis")).send().await.unwrap().json().await.unwrap();
    let names: Vec<&str> = a2["items"].as_array().unwrap().iter().filter_map(|x| x["name"].as_str()).collect();
    assert!(names.contains(&"CustomAlpha") && names.contains(&"CustomBeta"), "刷新缓存后应免重启加载新文件: {names:?}");

    let _ = std::fs::remove_dir_all(&meta_root);
}

#[tokio::test]
async fn feature2_openapi_import_and_third_party_auth_with_masking() {
    let meta_root = std::env::temp_dir().join(format!("openapi-import-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(meta_root.join("canonical")).unwrap();
    std::fs::create_dir_all(meta_root.join("metadatas")).unwrap();
    std::fs::write(meta_root.join("metadatas/products.json"), r#"{"products":[]}"#).unwrap();

    let (fake_base, mut rx) = start_fake_third_party_server().await;
    let yaml_doc = format!(
        "openapi: 3.0.0\ninfo:\n  title: DemoSvc\n  version: \"1.2.3\"\nservers:\n  - url: {fake_base}\npaths:\n  /v1/books:\n    post:\n      operationId: CreateBook\n      summary: 创建图书\n      requestBody:\n        required: true\n        content:\n          application/json:\n            schema:\n              type: object\n              required: [title]\n              properties:\n                title:\n                  type: string\n                  description: 书名\n                pages:\n                  type: integer\n      responses:\n        '200':\n          description: ok\n"
    );

    let mut cfg = ServerConfig::default();
    cfg.admin_token = Some("adm".into());
    cfg.mcp_auth_token = Some("mcp-tok".into());
    cfg.profiles = vec![ProfileConfig {
        id: "default".into(), name: "默认".into(), description: "".into(),
        enabled: true, readonly: false, include_region_param: true, max_output_kb: 64,
        default_region: None, credential_id: None,
        products: vec![ProductRule { product: "ecs".into(), version: None, apis: vec!["DescribeRegions".into()], exclude: vec![], base_url: None, auth: None, locked: false, unlocked_apis: None }],
        expose_mode: "flat".into(), hybrid_flat_count: 30,
    }];
    let (base, _dd) = spawn_test_server(&meta_root, cfg).await;
    let client = reqwest::Client::new();
    let ah = format!("Bearer adm");

    // 1. 导入 OpenAPI 文档
    let imp_r = client.post(format!("{base}/api/openapi/import"))
        .header("Authorization", &ah)
        .json(&json!({
            "document": yaml_doc,
            "product_key": "demo-books",
            "base_url": null,
            "auth": { "kind": "bearer", "token": "real-third-token-777" }
        }))
        .send().await.unwrap();
    let imp_j: Value = imp_r.json().await.unwrap();
    assert_eq!(imp_j["ok"], true, "导入失败: {imp_j}");
    assert_eq!(imp_j["imported_count"], 1);
    let rule = imp_j["rule"].clone();

    // 2. 创建一个新配置档使用这个第三方规则
    let ext_profile = json!({
        "id": "books-mcp", "name": "图书服务", "description": "第三方接口", "enabled": true, "readonly": false,
        "include_region_param": true, "max_output_kb": 64, "default_region": null, "credential_id": null,
        "products": [rule], "expose_mode": "flat", "hybrid_flat_count": 30
    });
    let cr = client.post(format!("{base}/api/profiles")).header("Authorization", &ah).json(&ext_profile).send().await.unwrap();
    assert_eq!(cr.status(), 200);

    // 验证 GET 返回的配置档 auth.token 已脱敏为 ******
    let list_j: Value = client.get(format!("{base}/api/profiles")).header("Authorization", &ah).send().await.unwrap().json().await.unwrap();
    let ext_item = list_j["items"].as_array().unwrap().iter().find(|x| x["profile"]["id"] == "books-mcp").unwrap();
    assert_eq!(ext_item["profile"]["products"][0]["auth"]["token"], "******", "返回前端时 token 必须脱敏");

    // 3. 模拟前端拿脱敏后的 profile 原样点保存（验证后端 merge 保留原 token 而不是把 ****** 存进去！）
    let masked_prof = ext_item["profile"].clone();
    let up_r = client.put(format!("{base}/api/profiles/books-mcp")).header("Authorization", &ah).json(&masked_prof).send().await.unwrap();
    assert_eq!(up_r.status(), 200);

    // 4. 通过 HTTP MCP 连 /mcp/books-mcp 调用导入的 CreateBook（后端会从磁盘读取真实 token 发送给第三方 Mock）
    let mh = [("Authorization", "Bearer mcp-tok"), ("Accept", "application/json, text/event-stream")];
    let r = client.post(format!("{base}/mcp/books-mcp")).headers(mh.iter().map(|(k,v)| (k.parse::<reqwest::header::HeaderName>().unwrap(), v.parse::<reqwest::header::HeaderValue>().unwrap())).collect::<reqwest::header::HeaderMap>()).json(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}})).send().await.unwrap();
    let sid = r.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
    let _ = r.text().await.unwrap();

    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("Authorization", "Bearer mcp-tok".parse().unwrap());
    headers.insert("Accept", "application/json, text/event-stream".parse().unwrap());
    if let Some(s) = &sid { headers.insert("mcp-session-id", s.parse().unwrap()); }
    client.post(format!("{base}/mcp/books-mcp")).headers(headers.clone()).json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).send().await.unwrap();

    // tools/list 确认工具名
    let tl = client.post(format!("{base}/mcp/books-mcp")).headers(headers.clone()).json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})).send().await.unwrap();
    let tl_j = parse_mcp(&tl.text().await.unwrap(), "text/event-stream");
    let tools = tl_j["result"]["tools"].as_array().unwrap();
    let book_tool = tools.iter().map(|t| t["name"].as_str().unwrap()).find(|n| n.contains("create_book")).expect("应包含 create_book 工具").to_string();

    // 调用工具（参数名用生成的 snake_case: title / pages）
    let call = client.post(format!("{base}/mcp/books-mcp")).headers(headers).json(&json!({
        "jsonrpc":"2.0","id":3,"method":"tools/call",
        "params": {"name": book_tool, "arguments": {"title": "Rust 元数据实战", "pages": 320}}
    })).send().await.unwrap();
    let call_j = parse_mcp(&call.text().await.unwrap(), "text/event-stream");
    let result = &call_j["result"];
    assert!(result.get("isError").and_then(|v| v.as_bool()).unwrap_or(false) == false, "第三方调用失败: {call_j}");
    assert!(result["content"][0]["text"].as_str().unwrap().contains("fake-third-party"));

    // 验证第三方服务器收到的请求：带 Bearer token（且不是 ******）、JSON body 正确、无阿里云签名头
    let (req_line, headers_str, body_str, _) = rx.recv().await.unwrap();
    assert!(req_line.starts_with("POST /v1/books"), "请求路径错误: {req_line}");
    assert!(headers_str.contains("real-third-token-777"), "必须发送真实 token 而非掩码: {headers_str}");
    assert!(!headers_str.contains("******"));
    assert!(!headers_str.to_ascii_lowercase().contains("x-acs-signature"), "第三方接口不能携带阿里云签名 header");
    assert!(body_str.contains("Rust 元数据实战") && body_str.contains("320"), "body 应为合并的 JSON 对象: {body_str}");

    let _ = std::fs::remove_dir_all(&meta_root);
}

#[tokio::test]
async fn feature3_meta_and_hybrid_expose_modes_and_global_search() {
    // 用真实仓库根目录测试跨产品全局搜索
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut cfg = ServerConfig::default();
    cfg.profiles = vec![ProfileConfig {
        id: "default".into(), name: "检索模式".into(), description: "".into(),
        enabled: true, readonly: true, include_region_param: true, max_output_kb: 64,
        default_region: None, credential_id: None,
        products: vec![ProductRule { product: "ecs".into(), version: Some("2014-05-26".into()), apis: vec!["DescribeInstances".into(), "DescribeSecurityGroups".into(), "DescribeRegions".into(), "RunInstances".into()], exclude: vec![], base_url: None, auth: None, locked: false, unlocked_apis: None }],
        expose_mode: "meta".into(), hybrid_flat_count: 1,
    }];
    let (base, _dd) = spawn_test_server(&repo_root, cfg).await;
    let client = reqwest::Client::new();

    // 1. 跨产品全局搜索（控制台用）
    let gs: Value = client.get(format!("{base}/api/catalog/global-search?q=安全组")).send().await.unwrap().json().await.unwrap();
    assert!(gs["total"].as_i64().unwrap() >= 1, "全局搜索安全组应有结果: {gs}");

    // 2. meta 模式下的 MCP：tools/list 只返回 3 个元工具
    let mh = reqwest::header::HeaderMap::from_iter([
        ("Accept".parse::<reqwest::header::HeaderName>().unwrap(), "application/json, text/event-stream".parse().unwrap())
    ]);
    let init = client.post(format!("{base}/mcp")).headers(mh.clone()).json(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}})).send().await.unwrap();
    let sid = init.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
    let _ = init.text().await.unwrap();
    let mut hdrs = mh.clone();
    if let Some(s) = &sid { hdrs.insert("mcp-session-id", s.parse().unwrap()); }
    client.post(format!("{base}/mcp")).headers(hdrs.clone()).json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).send().await.unwrap();

    let tl = client.post(format!("{base}/mcp")).headers(hdrs.clone()).json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})).send().await.unwrap();
    let tl_j = parse_mcp(&tl.text().await.unwrap(), "text/event-stream");
    let tool_names: Vec<String> = tl_j["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
    assert_eq!(tool_names.len(), 3, "meta 模式应只暴露 3 个元工具: {tool_names:?}");
    assert!(tool_names.contains(&"search_tools".to_string()) && tool_names.contains(&"call_tool".to_string()));

    // 调用 search_tools 搜「安全组」
    let s = client.post(format!("{base}/mcp")).headers(hdrs.clone()).json(&json!({
        "jsonrpc":"2.0","id":3,"method":"tools/call",
        "params": {"name": "search_tools", "arguments": {"query": "安全组"}}
    })).send().await.unwrap();
    let sj = parse_mcp(&s.text().await.unwrap(), "text/event-stream");
    let text = sj["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("ecs_describe_security_groups"), "search_tools 应命中 ecs_describe_security_groups: {text}");
    // 只读闸：配置档 readonly=true 时 RunInstances 不在白名单候选内
    let s2 = client.post(format!("{base}/mcp")).headers(hdrs.clone()).json(&json!({
        "jsonrpc":"2.0","id":4,"method":"tools/call",
        "params": {"name": "search_tools", "arguments": {"query": "RunInstances"}}
    })).send().await.unwrap();
    let sj2 = parse_mcp(&s2.text().await.unwrap(), "text/event-stream");
    assert!(!sj2["result"]["content"][0]["text"].as_str().unwrap().contains("run_instances"), "只读模式下 search_tools 不应返回 RunInstances");

    // get_tool_schema
    let gs2 = client.post(format!("{base}/mcp")).headers(hdrs.clone()).json(&json!({
        "jsonrpc":"2.0","id":5,"method":"tools/call",
        "params": {"name": "get_tool_schema", "arguments": {"tool_name": "ecs_describe_security_groups"}}
    })).send().await.unwrap();
    let gsj = parse_mcp(&gs2.text().await.unwrap(), "text/event-stream");
    assert!(gsj["result"]["content"][0]["text"].as_str().unwrap().contains("input_schema"));

    // 3. 切换为 hybrid 模式（hybrid_flat_count=1 -> 1 个平铺工具 + 3 个元工具 = 4 个）
    let p = client.get(format!("{base}/api/bootstrap")).send().await.unwrap().json::<Value>().await.unwrap();
    let mut prof = p["profiles"][0].clone();
    prof["expose_mode"] = json!("hybrid");
    let up = client.put(format!("{base}/api/profiles/default")).json(&prof).send().await.unwrap();
    assert_eq!(up.status(), 200);

    let tl2 = client.post(format!("{base}/mcp")).headers(hdrs).json(&json!({"jsonrpc":"2.0","id":6,"method":"tools/list","params":{}})).send().await.unwrap();
    let tl2_j = parse_mcp(&tl2.text().await.unwrap(), "text/event-stream");
    let tn2: Vec<&str> = tl2_j["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    assert_eq!(tn2.len(), 4, "hybrid 1 个平铺 + 3 个元工具应为 4 个: {tn2:?}");
}
#[tokio::test]
async fn feature4_sessions_audit_rollback_and_two_step_openapi() {
    let meta_root = std::env::temp_dir().join(format!("audit-meta-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(meta_root.join("canonical")).unwrap();
    std::fs::create_dir_all(meta_root.join("metadatas")).unwrap();
    // 复制少量真实 sts 元数据供测试（或软链接不行跨平台，用真实仓库路径做 meta_store 但 openapi 写入临时目录）
    // 这里用真实仓库做只读 meta，session 测试直接用 sts 白名单
    let repo_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut cfg = ServerConfig::default();
    cfg.admin_token = Some("adm2".into());
    cfg.profiles[0].products = vec![ProductRule {
        product: "sts".into(), version: None, apis: vec!["GetCallerIdentity".into()], exclude: vec![],
        base_url: None, auth: None, locked: false, unlocked_apis: None,
    }];
    cfg.profiles[0].id = "default".into();
    cfg.profiles[0].readonly = true;

    let data_dir = std::env::temp_dir().join(format!("audit-data-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&data_dir).unwrap();
    let meta_store = MetaStore::from_dir(&repo_root).unwrap();
    let state = AppState::new(cfg, data_dir.clone(), meta_root.clone(), meta_store, "127.0.0.1".into(), 0).unwrap();
    let app = build_app(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::new();
    let ah = "Bearer adm2";

    // 1. 模拟 MCP 客户端 initialize 建立真实会话
    let init = client.post(format!("{base}/mcp"))
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"Claude-Test-Client","version":"9.9"}}}))
        .send().await.unwrap();
    let sid_opt = init.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
    let istatus = init.status();
    let itext = init.text().await.unwrap();
    if sid_opt.is_none() {
        panic!("no session id, status={istatus} body={itext}");
    }
    let sid = sid_opt.unwrap();
    let mut mh = reqwest::header::HeaderMap::new();
    mh.insert("Accept", "application/json, text/event-stream".parse().unwrap());
    mh.insert("mcp-session-id", sid.parse().unwrap());
    client.post(format!("{base}/mcp")).headers(mh.clone()).json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"})).send().await.unwrap();
    client.post(format!("{base}/mcp")).headers(mh.clone()).json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})).send().await.unwrap();

    let s1: Value = client.get(format!("{base}/api/sessions")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    let sess_arr = s1["sessions"].as_array().unwrap();
    assert!(sess_arr.iter().any(|s| s["client_name"] == "Claude-Test-Client" && s["status"] == "synced"), "应存在已同步的真实会话: {s1}");

    // 2. 保存修改配置档 -> config_version +1，会话状态变为 syncing（客户端还没拉新工具列表）
    let b: Value = client.get(format!("{base}/api/bootstrap")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    let mut prof = b["profiles"][0].clone();
    let ver_before = b["config_version"].as_u64().unwrap();
    prof["description"] = json!("修改后描述");
    let up: Value = client.put(format!("{base}/api/profiles/default")).header("Authorization", ah).json(&prof).send().await.unwrap().json().await.unwrap();
    assert_eq!(up["config_version"].as_u64().unwrap(), ver_before + 1);

    let s2: Value = client.get(format!("{base}/api/sessions")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    assert!(s2["sessions"].as_array().unwrap().iter().any(|s| s["client_name"] == "Claude-Test-Client" && s["status"] == "syncing"), "保存后会话应处于待同步状态: {s2}");

    // 客户端收到 tools/list_changed 后重新拉取 tools/list -> 会话恢复 synced
    client.post(format!("{base}/mcp")).headers(mh.clone()).json(&json!({"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}})).send().await.unwrap();
    let s3: Value = client.get(format!("{base}/api/sessions")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    assert!(s3["sessions"].as_array().unwrap().iter().any(|s| s["client_name"] == "Claude-Test-Client" && s["status"] == "synced"), "客户端重拉工具列表后应恢复已同步: {s3}");

    // 3. 审计历史与回滚（版本单调递增）
    let h1: Value = client.get(format!("{base}/api/config/history")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    let items = h1["items"].as_array().unwrap();
    assert!(items.len() >= 1);
    let hist_id = items.iter().find(|it| it["action"] == "baseline").unwrap()["id"].as_str().unwrap();
    let cur_ver = h1["current_config_version"].as_u64().unwrap();
    let rb: Value = client.post(format!("{base}/api/config/rollback")).header("Authorization", ah).json(&json!({"history_id": hist_id, "profile_id": "default"})).send().await.unwrap().json().await.unwrap();
    assert_eq!(rb["ok"], true);
    assert_eq!(rb["config_version"].as_u64().unwrap(), cur_ver + 1, "回滚必须推进版本号而非倒退");
    let b2: Value = client.get(format!("{base}/api/bootstrap")).header("Authorization", ah).send().await.unwrap().json().await.unwrap();
    assert_eq!(b2["profiles"][0]["description"], b["profiles"][0]["description"], "回滚后描述应恢复最初值");

    // 4. OpenAPI 预览不落盘 + 按勾选导入
    let yaml = "openapi: 3.0.0\ninfo:\n  title: Demo\n  version: '1.0.0'\nservers:\n  - url: http://127.0.0.1:19000\npaths:\n  /a:\n    get:\n      operationId: GetA\n      responses:\n        '200': {description: ok}\n  /b:\n    delete:\n      operationId: DelB\n      responses:\n        '200': {description: ok}\n";
    let prev: Value = client.post(format!("{base}/api/openapi/preview"))
        .header("Authorization", ah)
        .json(&json!({"document": yaml, "product_key": "preview-svc"}))
        .send().await.unwrap().json().await.unwrap();
    assert_eq!(prev["operations"].as_array().unwrap().len(), 2);
    assert!(!meta_root.join("canonical/preview-svc").exists(), "预览接口绝不能写磁盘文件");

    let imp: Value = client.post(format!("{base}/api/openapi/import"))
        .header("Authorization", ah)
        .json(&json!({
            "document": yaml, "product_key": "preview-svc",
            "selected": [{"key": "GET /a", "name": "MyChosenGetA"}]
        }))
        .send().await.unwrap().json().await.unwrap();
    assert_eq!(imp["ok"], true);
    assert!(meta_root.join("canonical/preview-svc/1.0.0/MyChosenGetA.json").is_file(), "勾选的接口应按新名称落盘");
    assert!(!meta_root.join("canonical/preview-svc/1.0.0/DelB.json").is_file(), "未勾选的接口不应落盘");

    let _ = std::fs::remove_dir_all(&meta_root);
    let _ = std::fs::remove_dir_all(&data_dir);
}