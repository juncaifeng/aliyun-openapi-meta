use crate::endpoint::{host_from_endpoint, resolve_endpoint};
use crate::error::{Error, Result};
use crate::model::ApiMeta;
use crate::provider::ApiTarget;
use crate::serialize::{BodyKind, build_request_spec};
use crate::sign::{
    Credentials, percent_encode, roa_v1_sign, sign_rpc_v1_query, sign_v3_headers,
};
use serde_json::{Map, Value};
use std::str::FromStr;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureMode {
    Auto,
    V1,
    V3,
    RoaV1,
}

impl Default for SignatureMode {
    fn default() -> Self {
        SignatureMode::Auto
    }
}

impl FromStr for SignatureMode {
    type Err = Error;
    fn from_str(s: &str) -> Result<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "auto" => Ok(SignatureMode::Auto),
            "v1" | "rpc-v1" | "hmac-sha1" => Ok(SignatureMode::V1),
            "v3" | "acs3" | "acs3-hmac-sha256" => Ok(SignatureMode::V3),
            "roa-v1" | "roa" | "acs" => Ok(SignatureMode::RoaV1),
            other => Err(Error::msg(format!(
                "未知的 signature-mode '{other}'（可选 auto / v1 / v3 / roa-v1）"
            ))),
        }
    }
}

#[derive(Debug, Clone)]
pub struct InvokeOptions {
    pub credentials: Option<Credentials>,
    pub region: Option<String>,
    pub endpoint: Option<String>,
    pub use_vpc: bool,
    pub signature_mode: SignatureMode,
    pub timeout_secs: u64,
    pub max_output_bytes: usize,
    /// 自定义第三方接口固定 base_url（设置后走通用 HTTP 调用，不走阿里云域名与签名）
    pub base_url: Option<String>,
    /// 通用 HTTP 接口鉴权方式（仅在 base_url 设置时生效）
    pub auth: Option<crate::model::GenericAuth>,
}

impl Default for InvokeOptions {
    fn default() -> Self {
        Self {
            credentials: None,
            region: None,
            endpoint: None,
            use_vpc: false,
            signature_mode: SignatureMode::Auto,
            timeout_secs: 30,
            max_output_bytes: 64 * 1024,
            base_url: None,
            auth: None,
        }
    }
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct TimingBreakdown {
    pub serialize_ms: u64,
    pub sign_ms: u64,
    pub network_ms: u64,
    pub network_attempted: bool,
}

#[derive(Debug, Clone)]
pub struct InvokeResult {
    pub status: u16,
    pub text: String,
    pub truncated: bool,
    pub request_id: Option<String>,
    pub timing: TimingBreakdown,
}

fn encode_query_pairs(pairs: &[(String, String)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn format_iso8601_now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn format_gmt_now() -> String {
    chrono::Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

fn api_timeout_secs(api: &ApiMeta, fallback: u64) -> u64 {
    if let Some(t) = &api.timeout_ms {
        let ms = t
            .as_u64()
            .or_else(|| t.as_str().and_then(|s| s.parse::<u64>().ok()))
            .unwrap_or(0);
        if ms > 0 {
            return (ms / 1000).max(1).min(120);
        }
    }
    fallback
}

fn truncate_utf8(s: &str, max_bytes: usize) -> (String, bool) {
    if max_bytes == 0 || s.len() <= max_bytes {
        return (s.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = s[..end].to_string();
    out.push_str(&format!(
        "\n\n... [结果过大已截断：原始约 {} 字节，已截取前 {} 字节。请使用分页参数(NextToken/PageNumber/MaxResults)或过滤条件缩小范围]",
        s.len(),
        end
    ));
    (out, true)
}

pub fn aggregate_sse(raw: &str) -> String {
    let mut datas: Vec<&str> = Vec::new();
    for line in raw.lines() {
        let l = line.trim_end_matches('\r');
        if let Some(rest) = l.strip_prefix("data:") {
            datas.push(rest.strip_prefix(' ').unwrap_or(rest));
        }
    }
    if datas.is_empty() {
        return raw.to_string();
    }
    let parsed: Option<Vec<Value>> = datas
        .iter()
        .filter(|s| !s.trim().is_empty() && s.trim() != "[DONE]")
        .map(|s| serde_json::from_str::<Value>(s).ok())
        .collect();
    match parsed {
        Some(arr) if !arr.is_empty() => {
            serde_json::to_string_pretty(&Value::Array(arr)).unwrap_or_else(|_| datas.join(""))
        }
        _ => datas.join(""),
    }
}

/// 校验 region 参数只允许安全字符，防止拼接子域名时发生 SSRF 或 URL 截断注入
pub fn validate_region_safe(region: &str) -> Result<()> {
    let ok = !region.is_empty()
        && region.len() <= 64
        && region.chars().next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false)
        && region.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if ok { Ok(()) } else {
        Err(Error::msg(format!("非法 region 参数 '{region}'（只允许字母、数字和连字符 '-'）")))
    }
}

fn single_http_method(raw: &str) -> String {
    let first = raw.split('|').next().unwrap_or("POST").trim();
    if first.is_empty() { "POST".into() } else { first.to_ascii_uppercase() }
}

fn build_http_client(timeout: u64) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout.max(1)))
        .user_agent(format!("aliyun-openapi-meta-rs/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(Error::from)
}

struct PreparedHttp {
    method: reqwest::Method,
    url: String,
    headers: Vec<(String, String)>,
    body_vec: Vec<u8>,
}

fn prepare_once(
    target: &ApiTarget,
    spec: &crate::serialize::RequestSpec,
    method_str: &str,
    cred_opt: Option<&Credentials>,
    opts: &InvokeOptions,
    region: Option<&str>,
    version: &str,
    action: &str,
) -> Result<PreparedHttp> {
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| Error::msg(format!("非法 HTTP method '{method_str}': {e}")))?;
    let (body_bytes_opt, body_ct) = spec.http_body();
    let body_vec = body_bytes_opt.unwrap_or_default();
    let body_slice: &[u8] = &body_vec;

    // ---------- 通用第三方 HTTP 调用分支（固定 base_url + 自定义鉴权，不附带阿里云签名） ----------
    if let Some(custom_base) = opts.base_url.as_deref().filter(|s| !s.trim().is_empty()) {
        let base_clean = custom_base.trim().trim_end_matches('/');
        if !(base_clean.starts_with("https://") || base_clean.starts_with("http://")) {
            return Err(Error::msg("自定义 base_url 必须以 http:// 或 https:// 开头"));
        }
        let path_part = if spec.uri_path.starts_with('/') { spec.uri_path.clone() } else { format!("/{}", spec.uri_path) };
        let mut query = spec.query.clone();
        let mut headers: Vec<(String, String)> = spec.headers.clone();
        if let Some(ct) = &body_ct {
            if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-type")) {
                headers.push(("content-type".into(), ct.clone()));
            }
        }
        if let Some(auth) = &opts.auth {
            match auth.kind.to_ascii_lowercase().as_str() {
                "bearer" => {
                    if let Some(t) = auth.token.as_deref().filter(|s| !s.is_empty()) {
                        headers.push(("Authorization".into(), format!("Bearer {t}")));
                    }
                }
                "api_key" => {
                    let val = auth.api_key.as_deref().or(auth.token.as_deref()).unwrap_or("");
                    if !val.is_empty() {
                        if let Some(qn) = auth.query_name.as_deref().filter(|s| !s.is_empty()) {
                            query.push((qn.to_string(), val.to_string()));
                        } else {
                            let hn = auth.header_name.as_deref().filter(|s| !s.is_empty()).unwrap_or("X-API-Key");
                            headers.push((hn.to_string(), val.to_string()));
                        }
                    }
                }
                "basic" => {
                    use base64::Engine;
                    let raw = format!("{}:{}", auth.username.as_deref().unwrap_or(""), auth.password.as_deref().unwrap_or(""));
                    let b64 = base64::engine::general_purpose::STANDARD.encode(raw.as_bytes());
                    headers.push(("Authorization".into(), format!("Basic {b64}")));
                }
                _ => {}
            }
        }
        let qs = encode_query_pairs(&query);
        let url = if qs.is_empty() { format!("{}{}", base_clean, path_part) } else { format!("{}{}?{}", base_clean, path_part, qs) };
        let _ = region;
        return Ok(PreparedHttp { method, url, headers, body_vec });
    }

    // ---------- 阿里云 POP / ROA 调用分支 ----------
    let cred = match cred_opt {
        Some(c) => c,
        None => return Err(Error::msg("未找到阿里云凭证，请在环境变量或凭证管理中配置 AccessKey")),
    };
    let endpoint_url = resolve_endpoint(&target.endpoint_ctx, region, opts.use_vpc, opts.endpoint.as_deref())?;
    let host = host_from_endpoint(&endpoint_url);
    let host_only = host.split(':').next().unwrap_or(&host);
    let is_loopback_host = matches!(host_only, "127.0.0.1" | "localhost" | "[::1]" | "::1");
    let has_explicit_ep = opts.endpoint.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    if !has_explicit_ep && !is_loopback_host && !host.ends_with(".aliyuncs.com") {
        return Err(Error::msg(format!("出于安全考虑，阿里云签名请求的目标域名必须以 .aliyuncs.com 结尾，当前为: {host}")));
    }
    if target.dir.eq_ignore_ascii_case("sls") && opts.endpoint.is_none() && host.ends_with("log.aliyuncs.com") {
        return Err(Error::msg("SLS（日志服务）数据面接口使用私有签名与域名规则，首版 meta-core 暂不支持直接调用。"));
    }

    let mode = match opts.signature_mode {
        SignatureMode::Auto => if target.api.is_roa() { SignatureMode::V3 } else { SignatureMode::V1 },
        m => m,
    };

    match mode {
        SignatureMode::V1 => {
            let ts = format_iso8601_now();
            let nonce = uuid::Uuid::new_v4().to_string();
            let signed_q = sign_rpc_v1_query(method_str, action, version, &spec.query, &spec.form, cred, &ts, &nonce);
            let qs = encode_query_pairs(&signed_q);
            let url = format!("{}{}?{}", endpoint_url, spec.uri_path, qs);
            let mut h = spec.headers.clone();
            if spec.body_kind == BodyKind::Form && method_str != "GET" && method_str != "HEAD" {
                let ct = body_ct.clone().unwrap_or_else(|| "application/x-www-form-urlencoded".to_string());
                h.push(("content-type".into(), ct));
            } else if let Some(ct) = &body_ct {
                h.push(("content-type".into(), ct.clone()));
            }
            Ok(PreparedHttp { method, url, headers: h, body_vec })
        }
        SignatureMode::V3 => {
            let ts = format_iso8601_now();
            let nonce = uuid::Uuid::new_v4().to_string();
            let mut input_h = spec.headers.clone();
            input_h.push(("x-acs-version".into(), version.to_string()));
            input_h.push(("x-acs-action".into(), action.to_string()));
            if let Some(ct) = &body_ct {
                input_h.push(("content-type".into(), ct.clone()));
            }
            let headers_vec = sign_v3_headers(method_str, &spec.uri_path, &spec.query, &input_h, &host, body_slice, cred, &ts, &nonce);
            let qs = encode_query_pairs(&spec.query);
            let url = if qs.is_empty() { format!("{}{}", endpoint_url, spec.uri_path) } else { format!("{}{}?{}", endpoint_url, spec.uri_path, qs) };
            Ok(PreparedHttp { method, url, headers: headers_vec, body_vec })
        }
        SignatureMode::RoaV1 => {
            let gmt = format_gmt_now();
            let nonce = uuid::Uuid::new_v4().to_string();
            let mut extra = vec![("x-acs-version".to_string(), version.to_string()), ("x-acs-action".to_string(), action.to_string())];
            for (k, v) in &spec.headers { extra.push((k.clone(), v.clone())); }
            let ct_str = body_ct.clone().unwrap_or_default();
            let auth = roa_v1_sign(method_str, &spec.uri_path, &spec.query, "application/json", "", &ct_str, &gmt, &nonce, &extra, cred)?;
            let mut h = extra;
            h.push(("accept".into(), "application/json".into()));
            h.push(("date".into(), gmt));
            h.push(("x-acs-signature-method".into(), "HMAC-SHA1".into()));
            h.push(("x-acs-signature-version".into(), "1.0".into()));
            h.push(("x-acs-signature-nonce".into(), nonce));
            h.push(("Authorization".into(), auth));
            if let Some(ct) = body_ct { h.push(("content-type".into(), ct)); }
            let qs = encode_query_pairs(&spec.query);
            let url = if qs.is_empty() { format!("{}{}", endpoint_url, spec.uri_path) } else { format!("{}{}?{}", endpoint_url, spec.uri_path, qs) };
            Ok(PreparedHttp { method, url, headers: h, body_vec })
        }
        SignatureMode::Auto => unreachable!(),
    }
}

async fn send_prepared(prep: PreparedHttp, timeout: u64) -> Result<(u16, String, String)> {
    let client = build_http_client(timeout)?;
    let method_str = prep.method.as_str().to_string();
    let mut req = client.request(prep.method, &prep.url);
    for (k, v) in &prep.headers {
        if k.eq_ignore_ascii_case("host") { continue; }
        req = req.header(k.as_str(), v.as_str());
    }
    if !prep.body_vec.is_empty() || method_str == "POST" || method_str == "PUT" || method_str == "PATCH" {
        req = req.body(prep.body_vec);
    }
    let resp = req.send().await?;
    let status = resp.status().as_u16();
    let resp_ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let text = resp.text().await?;
    Ok((status, text, resp_ct))
}

/// 核心调用入口：执行一次 OpenAPI 请求并返回文本结果（兼容阿里云 POP/ROA 与通用第三方 HTTP 接口）。
pub async fn invoke(
    target: &ApiTarget,
    params: &Map<String, Value>,
    opts: &InvokeOptions,
    region_override: Option<&str>,
) -> Result<InvokeResult> {
    invoke_traced(target, params, opts, region_override).await.0
}

pub async fn invoke_traced(
    target: &ApiTarget,
    params: &Map<String, Value>,
    opts: &InvokeOptions,
    region_override: Option<&str>,
) -> (std::result::Result<InvokeResult, Error>, TimingBreakdown) {
    let mut timing = TimingBreakdown::default();
    let res: Result<InvokeResult> = async {
    use std::time::Instant;
    let is_generic = opts.base_url.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);

    let cred_opt: Option<Credentials> = if is_generic {
        opts.credentials.clone()
    } else {
        let c = opts.credentials.clone().or_else(Credentials::from_env);
        if c.is_none() {
            return Err(Error::msg("未找到阿里云凭证。请设置环境变量 ALIBABA_CLOUD_ACCESS_KEY_ID 和 ALIBABA_CLOUD_ACCESS_KEY_SECRET，或在凭证管理中配置 AccessKey。"));
        }
        c
    };

    let region = region_override
        .filter(|r| !r.trim().is_empty())
        .map(|s| s.trim().to_string())
        .or_else(|| opts.region.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()));
    if let Some(r) = &region {
        validate_region_safe(r)?;
    }

    let mut effective_params = params.clone();
    if !is_generic {
        let effective_region_for_param = region
            .clone()
            .or_else(|| std::env::var("ALIBABA_CLOUD_REGION").ok().filter(|s| !s.trim().is_empty()))
            .or_else(|| crate::endpoint::resolve_default_region(&target.endpoint_ctx));
        if let Some(def_r) = &effective_region_for_param {
            validate_region_safe(def_r)?;
            for p in &target.api.parameters {
                if p.effective_raw_name().eq_ignore_ascii_case("regionid") || p.name == "region_id" {
                    if crate::serialize::lookup_value(&effective_params, p).is_none() {
                        let key = if !p.name.is_empty() { p.name.clone() } else { p.effective_raw_name().to_string() };
                        effective_params.insert(key, Value::String(def_r.clone()));
                    }
                }
            }
        }
    }

    let t_ser = Instant::now();
    let spec = build_request_spec(&target.api, &effective_params)?;
    timing.serialize_ms = t_ser.elapsed().as_millis() as u64;
    let version = target.api.operation.api_version.as_deref().filter(|s| !s.is_empty()).unwrap_or(&target.version).to_string();
    let action = target.api.effective_action();
    let mut method_used = single_http_method(&spec.method);
    let timeout = api_timeout_secs(&target.api, opts.timeout_secs);

    let mut attempt = execute_single(target, &spec, &method_used, cred_opt.as_ref(), opts, region.as_deref(), &version, &action, timeout, &mut timing).await;
    if method_used == "GET" {
        let should_retry = match &attempt {
            Ok((st, raw, _)) if !(*st >= 200 && *st < 300) => raw.to_ascii_lowercase().contains("unsupportedhttpmethod") || raw.to_ascii_lowercase().contains("http method is not supported"),
            Ok(_) => false,
            Err(e) => {
                let el = e.to_string().to_ascii_lowercase();
                el.contains("unsupportedhttpmethod") || el.contains("http method is not supported")
            }
        };
        if should_retry {
            method_used = "POST".to_string();
            attempt = execute_single(target, &spec, &method_used, cred_opt.as_ref(), opts, region.as_deref(), &version, &action, timeout, &mut timing).await;
        }
    }

    let (status, raw_text, resp_ct) = attempt?;
    let is_sse = target.api.operation.is_sse || resp_ct.contains("text/event-stream");
    let parsed_json: Option<Value> = serde_json::from_str::<Value>(&raw_text).ok();
    let ok_request_id = parsed_json.as_ref().and_then(|v| {
        v.get("RequestId").or_else(|| v.get("requestId")).or_else(|| v.get("request_id")).and_then(|r| r.as_str()).map(|s| s.to_string())
    });
    let content_text = if is_sse {
        aggregate_sse(&raw_text)
    } else if let Some(v) = &parsed_json {
        if (200..300).contains(&status) { serde_json::to_string_pretty(v).unwrap_or_else(|_| raw_text.clone()) } else { raw_text.clone() }
    } else {
        raw_text.clone()
    };

    if !(200..300).contains(&status) {
        let mut code = None;
        let mut message = content_text.clone();
        let request_id = ok_request_id;
        if let Some(v) = &parsed_json {
            code = v.get("Code").or_else(|| v.get("code")).and_then(|c| c.as_str().map(|s| s.to_string()).or_else(|| Some(c.to_string())));
            if let Some(m) = v.get("Message").or_else(|| v.get("message")).and_then(|m| m.as_str()) { message = m.to_string(); }
        }
        let (msg_trunc, _) = truncate_utf8(&message, 2000);
        return Err(Error::Api { status, code, message: msg_trunc, request_id });
    }

    let (final_text, truncated) = truncate_utf8(&content_text, opts.max_output_bytes);
    Ok(InvokeResult { status, text: final_text, truncated, request_id: ok_request_id, timing: TimingBreakdown::default() })
    }.await;
    let final_res = res.map(|mut r| { r.timing = timing.clone(); r });
    (final_res, timing)
}

#[allow(clippy::too_many_arguments)]
async fn execute_single(
    target: &ApiTarget,
    spec: &crate::serialize::RequestSpec,
    method_str: &str,
    cred_opt: Option<&Credentials>,
    opts: &InvokeOptions,
    region: Option<&str>,
    version: &str,
    action: &str,
    timeout: u64,
    timing: &mut TimingBreakdown,
) -> Result<(u16, String, String)> {
    let tp = Instant::now();
    let prep = prepare_once(target, spec, method_str, cred_opt, opts, region, version, action)?;
    timing.sign_ms += tp.elapsed().as_millis() as u64;
    timing.network_attempted = true;
    let tn = Instant::now();
    let res = send_prepared(prep, timeout).await;
    timing.network_ms += tn.elapsed().as_millis() as u64;
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_aggregation_json_and_text() {
        let raw = "event: message\ndata: {\"a\":1}\n\ndata: {\"a\":2}\n\n";
        let out = aggregate_sse(raw);
        assert!(out.contains("\"a\": 1"));
        assert!(out.contains("\"a\": 2"));

        let raw_text = "data: Hello\ndata:  World\n";
        assert_eq!(aggregate_sse(raw_text), "Hello World");
    }

    #[test]
    fn truncate_on_char_boundary() {
        let s = "中文测试".to_string();
        let (out, tr) = truncate_utf8(&s, 5);
        assert!(tr);
        assert!(out.starts_with("中"));
        assert!(out.contains("已截断"));
    }
}