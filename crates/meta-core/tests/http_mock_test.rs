use meta_core::client::{InvokeOptions, SignatureMode, invoke};
use meta_core::endpoint::EndpointContext;
use meta_core::model::ApiMeta;
use meta_core::provider::ApiTarget;
use meta_core::sign::{
    Credentials, rpc_v1_canonical_query, rpc_v1_signature, rpc_v1_string_to_sign,
    sha256_hex, v3_authorization_from_parts, v3_canonical_query,
};
use serde_json::{Map, json};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct CapturedRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn start_mock_server(status_code: u16, response_body: &'static str) -> (String, tokio::sync::oneshot::Receiver<CapturedRequest>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();

    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            // 读到 header 结束
            let header_end;
            loop {
                let n = stream.read(&mut tmp).await.unwrap_or(0);
                if n == 0 { return; }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
            }
            let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
            let mut lines = header_text.split("\r\n");
            let first = lines.next().unwrap_or("");
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("").to_string();
            let target = parts.next().unwrap_or("").to_string();

            let mut headers = HashMap::new();
            let mut content_length = 0usize;
            for l in lines {
                if l.is_empty() { continue; }
                if let Some((k, v)) = l.split_once(':') {
                    let lk = k.trim().to_ascii_lowercase();
                    let lv = v.trim().to_string();
                    if lk == "content-length" {
                        content_length = lv.parse().unwrap_or(0);
                    }
                    headers.insert(lk, lv);
                }
            }
            let mut body = buf[header_end..].to_vec();
            while body.len() < content_length {
                let n = stream.read(&mut tmp).await.unwrap_or(0);
                if n == 0 { break; }
                body.extend_from_slice(&tmp[..n]);
            }

            let _ = tx.send(CapturedRequest { method, target, headers, body });

            let status_text = if status_code == 200 { "OK" } else { "Error" };
            let resp = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status_code,
                status_text,
                response_body.len(),
                response_body
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });

    (format!("http://127.0.0.1:{}", addr.port()), rx)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn url_decode(s: &str) -> String {
    let mut bytes = Vec::new();
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                bytes.push(v);
                i += 3;
                continue;
            }
        } else if b[i] == b'+' {
            bytes.push(b' ');
            i += 1;
            continue;
        }
        bytes.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn parse_pairs(qs: &str) -> Vec<(String, String)> {
    if qs.is_empty() {
        return Vec::new();
    }
    qs.split('&')
        .filter(|s| !s.is_empty())
        .map(|part| {
            let (k, v) = part.split_once('=').unwrap_or((part, ""));
            (url_decode(k), url_decode(v))
        })
        .collect()
}

#[tokio::test]
async fn rpc_v1_server_side_signature_verification() {
    let (base_url, rx) = start_mock_server(200, r#"{"RequestId":"test-123"}"#).await;

    let raw_api = r#"{
        "name": "TestRpcCreate",
        "product_code": "demo",
        "method": "POST",
        "operation": {"action": "TestRpcCreate", "api_style": "RPC", "api_version": "2024-01-01", "method": "POST"},
        "parameters": [
            {"name": "region_id", "raw_name": "RegionId", "type": "string", "location": "query", "required": true},
            {"name": "disk_list", "raw_name": "DiskList", "type": "array", "location": "body", "param_style": "repeatList", "required": true}
        ]
    }"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let mut ec = EndpointContext::default();
    ec.product_dir = "demo".into();
    ec.api_style = "rpc".into();
    ec.regional_endpoints.insert("cn-test".into(), base_url.clone());

    let target = ApiTarget {
        dir: "demo".into(),
        product_code: "demo".into(),
        version: "2024-01-01".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(ec),
    };

    let mut params = Map::new();
    params.insert("region_id".into(), json!("cn-test"));
    params.insert("disk_list".into(), json!([{"Size": 100, "Category": "cloud"}]));

    let opts = InvokeOptions {
        credentials: Some(Credentials::new("test-ak-123", "test-secret-abc", None)),
        region: Some("cn-test".into()),
        signature_mode: SignatureMode::V1,
        ..Default::default()
    };

    let res = invoke(&target, &params, &opts, None).await.unwrap();
    assert_eq!(res.status, 200);

    let captured = rx.await.unwrap();
    assert_eq!(captured.method, "POST");
    let (path, query_str) = captured.target.split_once('?').unwrap_or((&captured.target, ""));
    assert_eq!(path, "/");
    let q_pairs = parse_pairs(query_str);
    let b_pairs = parse_pairs(&String::from_utf8(captured.body.clone()).unwrap());

    // form 参数绝不能出现在 URL query 中
    assert!(q_pairs.iter().all(|(k, _)| k != "DiskList.1.Size"));
    assert!(b_pairs.contains(&("DiskList.1.Size".to_string(), "100".to_string())));
    assert!(b_pairs.contains(&("DiskList.1.Category".to_string(), "cloud".to_string())));

    // 服务端视角：把 query (除 Signature) + form 合并后重算签名
    let sent_sig = q_pairs.iter().find(|(k, _)| k == "Signature").unwrap().1.clone();
    let mut to_verify: Vec<(String, String)> = q_pairs.into_iter().filter(|(k, _)| k != "Signature").collect();
    to_verify.extend(b_pairs);
    let canon = rpc_v1_canonical_query(&to_verify);
    let sts = rpc_v1_string_to_sign("POST", &canon);
    let expect_sig = rpc_v1_signature(&sts, "test-secret-abc").unwrap();
    assert_eq!(sent_sig, expect_sig, "服务端重算签名必须一致");
}

#[tokio::test]
async fn roa_v3_server_side_signature_verification() {
    let (base_url, rx) = start_mock_server(200, r#"{"Data":"ok"}"#).await;

    let raw_api = r#"{
        "name": "Retrieve",
        "pathPattern": "/{WorkspaceId}/index/retrieve",
        "operation": {"action": "Retrieve", "api_style": "ROA", "api_version": "2023-12-29", "method": "POST", "url": "/{WorkspaceId}/index/retrieve", "req_body_type": "json"},
        "parameters": [
            {"name": "workspace_id", "raw_name": "WorkspaceId", "type": "string", "location": "path", "required": true},
            {"name": "query", "raw_name": "Query", "type": "string", "location": "body", "required": true},
            {"name": "top_k", "raw_name": "DenseSimilarityTopK", "type": "int", "location": "body"}
        ]
    }"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let mut ec = EndpointContext::default();
    ec.product_dir = "bailian".into();
    ec.api_style = "restful".into();
    ec.regional_endpoints.insert("cn-beijing".into(), base_url.clone());

    let target = ApiTarget {
        dir: "bailian".into(),
        product_code: "bailian".into(),
        version: "2023-12-29".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(ec),
    };

    let mut params = Map::new();
    params.insert("workspace_id".into(), json!("ws 100"));
    params.insert("query".into(), json!("你好，世界"));
    params.insert("top_k".into(), json!(10));

    let opts = InvokeOptions {
        credentials: Some(Credentials::new("test-ak-roa", "secret-roa-xyz", Some("sts-token-123".into()))),
        signature_mode: SignatureMode::V3,
        ..Default::default()
    };

    let res = invoke(&target, &params, &opts, Some("cn-beijing")).await.unwrap();
    assert_eq!(res.status, 200);

    let captured = rx.await.unwrap();
    assert_eq!(captured.method, "POST");
    let (path, query_str) = captured.target.split_once('?').unwrap_or((&captured.target, ""));
    assert_eq!(path, "/ws%20100/index/retrieve", "path 参数需正确编码且不被 reqwest 二次编码");

    // 服务端视角校验 payload hash
    let body_hash = sha256_hex(&captured.body);
    assert_eq!(captured.headers.get("x-acs-content-sha256").unwrap(), &body_hash);

    // 按 SignedHeaders 列表提取服务端实际收到的 header 值重算 V3 签名
    let auth = captured.headers.get("authorization").unwrap();
    assert!(auth.starts_with("ACS3-HMAC-SHA256 "));
    let signed_headers_part = auth
        .split("SignedHeaders=")
        .nth(1)
        .unwrap()
        .split(',')
        .next()
        .unwrap();
    let signed_keys: Vec<&str> = signed_headers_part.split(';').collect();

    // 构造与服务端一致的 canonical headers 字符串
    let mut canon_headers_str = String::new();
    for k in &signed_keys {
        let v = captured.headers.get(*k).unwrap_or_else(|| panic!("缺少 header {k}"));
        canon_headers_str.push_str(&format!("{}:{}\n", k, v.trim()));
    }
    let canon_q = v3_canonical_query(&parse_pairs(query_str));
    let auth_check = v3_authorization_from_parts(
        "POST",
        path,
        &canon_q,
        &canon_headers_str,
        signed_headers_part,
        &body_hash,
        "test-ak-roa",
        "secret-roa-xyz",
    );
    assert_eq!(auth, &auth_check, "V3 服务端按 SignedHeaders 重算签名应完全一致");
}

#[tokio::test]
async fn api_error_surface_code_and_message() {
    let (base_url, _rx) = start_mock_server(
        400,
        r#"{"Code":"InvalidInstanceId.NotFound","Message":"Instance not found","RequestId":"req-err-1"}"#,
    )
    .await;

    let raw_api = r#"{
        "name": "DescribeThings",
        "operation": {"action": "DescribeThings", "api_style": "RPC", "api_version": "2020-01-01", "method": "POST"}
    }"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let target = ApiTarget {
        dir: "demo".into(),
        product_code: "demo".into(),
        version: "2020-01-01".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(EndpointContext {
            product_dir: "demo".into(),
            api_style: "rpc".into(),
            regional_endpoints: HashMap::from([("cn-test".into(), base_url)]),
            ..Default::default()
        }),
    };
    let opts = InvokeOptions {
        credentials: Some(Credentials::new("ak", "sk", None)),
        signature_mode: SignatureMode::V1,
        ..Default::default()
    };
    let err = invoke(&target, &Map::new(), &opts, Some("cn-test")).await.unwrap_err();
    let msg = err.to_string();
    assert!(msg.contains("InvalidInstanceId.NotFound"), "错误信息应包含错误码: {msg}");
    assert!(msg.contains("Instance not found"));
    assert!(msg.contains("req-err-1"));
}
#[tokio::test]
async fn region_id_auto_filled_from_common_region() {
    let (base_url, rx) = start_mock_server(200, r#"{"Regions":[]}"#).await;
    let raw_api = r#"{
        "name": "DescribeInstances",
        "operation": {"action": "DescribeInstances", "api_style": "RPC", "api_version": "2014-05-26", "method": "POST"},
        "parameters": [
            {"name": "region_id", "raw_name": "RegionId", "type": "string", "location": "query", "options": ["--biz-region-id"], "required": true}
        ]
    }"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let target = ApiTarget {
        dir: "ecs".into(),
        product_code: "ecs".into(),
        version: "2014-05-26".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(EndpointContext {
            product_dir: "ecs".into(),
            api_style: "rpc".into(),
            regional_endpoints: HashMap::from([("cn-beijing".into(), base_url)]),
            ..Default::default()
        }),
    };
    let opts = InvokeOptions {
        credentials: Some(Credentials::new("ak", "sk", None)),
        signature_mode: SignatureMode::V1,
        ..Default::default()
    };
    // 用户不传 region_id，只传公共 region_override = cn-beijing
    invoke(&target, &Map::new(), &opts, Some("cn-beijing")).await.unwrap();
    let captured = rx.await.unwrap();
    let (_, qs) = captured.target.split_once('?').unwrap();
    let pairs = parse_pairs(qs);
    assert!(pairs.contains(&("RegionId".to_string(), "cn-beijing".to_string())));
}

#[tokio::test]
async fn generic_third_party_bearer_and_apikey_calls() {
    // 1. Bearer + JSON body POST
    let (base_url, rx) = start_mock_server(200, r#"{"ok":true,"items":[1,2]}"#).await;
    let raw_api = r#"{
        "name": "CreatePet",
        "pathPattern": "/pets",
        "operation": {"action": "CreatePet", "api_style": "ROA", "method": "POST", "url": "/pets", "req_body_type": "json"},
        "parameters": [
            {"name": "pet_name", "raw_name": "name", "type": "string", "location": "body", "required": true}
        ]
    }"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let target = ApiTarget {
        dir: "petstore".into(),
        product_code: "petstore".into(),
        version: "1.0.0".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(EndpointContext::default()),
    };
    let mut params = Map::new();
    params.insert("pet_name".into(), json!("旺财"));

    let opts = InvokeOptions {
        base_url: Some(format!("{}/v3", base_url)), // 带路径前缀的 base_url
        auth: Some(meta_core::model::GenericAuth {
            kind: "bearer".into(),
            token: Some("my-third-party-token".into()),
            ..Default::default()
        }),
        ..Default::default()
    };
    // 通用接口不需要阿里云凭证也能调
    let res = invoke(&target, &params, &opts, None).await.unwrap();
    assert_eq!(res.status, 200);
    assert!(res.text.contains(r#""ok": true"#));

    let captured = rx.await.unwrap();
    assert_eq!(captured.method, "POST");
    assert_eq!(captured.target, "/v3/pets", "base_url 带的路径前缀应与 API path 正确拼接");
    assert_eq!(captured.headers.get("authorization").unwrap(), "Bearer my-third-party-token");
    assert!(captured.headers.get("x-acs-action").is_none(), "通用接口绝不能带阿里云签名 header");
    let body_v: serde_json::Value = serde_json::from_slice(&captured.body).unwrap();
    assert_eq!(body_v["name"], json!("旺财"), "body 字段应按 raw_name 发送");

    // 2. API Key in header + query param
    let (base_url2, rx2) = start_mock_server(200, r#"{"result":"ok"}"#).await;
    let raw_get = r#"{
        "name": "SearchItems",
        "operation": {"action": "SearchItems", "api_style": "ROA", "method": "GET", "url": "/search", "req_body_type": "json"},
        "parameters": [
            {"name": "q", "raw_name": "q", "type": "string", "location": "query", "required": true}
        ]
    }"#;
    let api2: ApiMeta = serde_json::from_str(raw_get).unwrap();
    let target2 = ApiTarget {
        dir: "internal-svc".into(),
        product_code: "internal-svc".into(),
        version: "1.0.0".into(),
        api: Arc::new(api2),
        endpoint_ctx: Arc::new(EndpointContext::default()),
    };
    let mut p2 = Map::new();
    p2.insert("q".into(), json!("hello world"));
    let opts2 = InvokeOptions {
        base_url: Some(base_url2.clone()),
        auth: Some(meta_core::model::GenericAuth {
            kind: "api_key".into(),
            api_key: Some("secret-api-key-xyz".into()),
            header_name: Some("X-Custom-Key".into()),
            ..Default::default()
        }),
        ..Default::default()
    };
    invoke(&target2, &p2, &opts2, None).await.unwrap();
    let c2 = rx2.await.unwrap();
    assert_eq!(c2.headers.get("x-custom-key").unwrap(), "secret-api-key-xyz");
    let (_, qs) = c2.target.split_once('?').unwrap();
    assert!(qs.contains("q=hello%20world"));
}

#[tokio::test]
async fn region_ssrf_injection_blocked() {
    let raw_api = r#"{"name":"GetInfo","operation":{"api_style":"RPC","method":"POST"}}"#;
    let api: ApiMeta = serde_json::from_str(raw_api).unwrap();
    let target = ApiTarget {
        dir: "demo".into(),
        product_code: "demo".into(),
        version: "1.0".into(),
        api: Arc::new(api),
        endpoint_ctx: Arc::new(EndpointContext { product_dir: "demo".into(), ..Default::default() }),
    };
    let opts = InvokeOptions {
        credentials: Some(Credentials::new("ak", "sk", None)),
        ..Default::default()
    };
    for bad in ["evil.com", "a.com@evil.com", "x/../y", "cn-hangzhou:8080", "a#b"] {
        let err = invoke(&target, &Map::new(), &opts, Some(bad)).await.unwrap_err();
        assert!(err.to_string().contains("非法 region"), "恶意 region 应被拦截: {bad}");
    }
}
