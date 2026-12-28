use crate::error::{Error, Result};
use base64::Engine;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;

type HmacSha1 = Hmac<Sha1>;
type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Credentials {
    pub access_key_id: String,
    pub access_key_secret: String,
    pub security_token: Option<String>,
}

impl Credentials {
    pub fn new(ak: impl Into<String>, sk: impl Into<String>, token: Option<String>) -> Self {
        Self {
            access_key_id: ak.into(),
            access_key_secret: sk.into(),
            security_token: token.filter(|t| !t.is_empty()),
        }
    }

    pub fn from_env() -> Option<Self> {
        let read_first = |keys: &[&str]| -> Option<String> {
            for k in keys {
                if let Ok(v) = std::env::var(k) {
                    if !v.trim().is_empty() {
                        return Some(v.trim().to_string());
                    }
                }
            }
            None
        };
        let ak = read_first(&[
            "ALIBABA_CLOUD_ACCESS_KEY_ID",
            "ALICLOUD_ACCESS_KEY_ID",
            "ALICLOUD_ACCESS_KEY",
        ])?;
        let sk = read_first(&[
            "ALIBABA_CLOUD_ACCESS_KEY_SECRET",
            "ALICLOUD_ACCESS_KEY_SECRET",
            "ALICLOUD_SECRET_KEY",
        ])?;
        let token = read_first(&[
            "ALIBABA_CLOUD_SECURITY_TOKEN",
            "ALICLOUD_SECURITY_TOKEN",
            "ALICLOUD_STS_TOKEN",
        ]);
        Some(Self::new(ak, sk, token))
    }

    /// 读取官方 aliyun-cli 的配置文件 ~/.aliyun/config.json
    pub fn from_profile(profile: Option<&str>) -> Result<Option<(Self, Option<String>)>> {
        let path = match std::env::var("ALIBABA_CLOUD_CONFIG_FILE") {
            Ok(p) if !p.is_empty() => PathBuf::from(p),
            _ => match std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
                Ok(h) => PathBuf::from(h).join(".aliyun").join("config.json"),
                Err(_) => return Ok(None),
            },
        };
        if !path.exists() {
            return Ok(None);
        }
        let text = std::fs::read_to_string(&path)?;
        Self::parse_profile_json(&text, profile)
    }

    pub fn parse_profile_json(
        text: &str,
        profile: Option<&str>,
    ) -> Result<Option<(Self, Option<String>)>> {
        let v: Value = serde_json::from_str(text)?;
        let current = profile
            .map(|s| s.to_string())
            .or_else(|| v.get("current").and_then(|c| c.as_str()).map(|s| s.to_string()));
        let profiles = match v.get("profiles").and_then(|p| p.as_array()) {
            Some(arr) => arr,
            None => return Ok(None),
        };
        let found = match &current {
            Some(name) => profiles
                .iter()
                .find(|p| p.get("name").and_then(|n| n.as_str()) == Some(name.as_str())),
            None => profiles.first(),
        };
        let p = match found {
            Some(p) => p,
            None => return Ok(None),
        };
        let ak = p.get("access_key_id").and_then(|x| x.as_str()).unwrap_or("");
        let sk = p
            .get("access_key_secret")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        if ak.is_empty() || sk.is_empty() {
            return Ok(None);
        }
        let token = p
            .get("security_token")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        let region = p
            .get("region_id")
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        Ok(Some((Self::new(ak, sk, token), region)))
    }
}

/// RFC3986 百分号编码：仅保留 A-Z a-z 0-9 - _ . ~，其余全部编码为大写 %XX。
/// 与阿里云官方 quote(x, safe="~") 完全等价。
pub fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0xF) as usize] as char);
            }
        }
    }
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex_lower(&h.finalize())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

// ==================== RPC V1 (HMAC-SHA1) ====================

pub fn rpc_v1_canonical_query(params: &[(String, String)]) -> String {
    let mut sorted: Vec<(&str, &str)> = params
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    sorted.sort_by(|a, b| a.0.cmp(b.0).then(a.1.cmp(b.1)));
    sorted
        .into_iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

pub fn rpc_v1_string_to_sign(method: &str, canonical_query: &str) -> String {
    format!(
        "{}&{}&{}",
        method.to_ascii_uppercase(),
        percent_encode("/"),
        percent_encode(canonical_query)
    )
}

pub fn rpc_v1_signature(string_to_sign: &str, secret: &str) -> Result<String> {
    let key = format!("{secret}&");
    let mut mac = HmacSha1::new_from_slice(key.as_bytes())
        .map_err(|e| Error::msg(format!("HMAC key error: {e}")))?;
    mac.update(string_to_sign.as_bytes());
    Ok(base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes()))
}

pub fn sign_rpc_v1_query(
    method: &str,
    action: &str,
    version: &str,
    query_params: &[(String, String)],
    form_params: &[(String, String)],
    cred: &Credentials,
    timestamp: &str,
    nonce: &str,
) -> Vec<(String, String)> {
    let mut all = vec![
        ("Format".to_string(), "JSON".to_string()),
        ("SignatureMethod".to_string(), "HMAC-SHA1".to_string()),
        ("SignatureVersion".to_string(), "1.0".to_string()),
        ("AccessKeyId".to_string(), cred.access_key_id.clone()),
        ("SignatureNonce".to_string(), nonce.to_string()),
        ("Timestamp".to_string(), timestamp.to_string()),
        ("Version".to_string(), version.to_string()),
        ("Action".to_string(), action.to_string()),
    ];
    if let Some(t) = &cred.security_token {
        all.push(("SecurityToken".to_string(), t.clone()));
    }
    // 返回值只包含公共参数 + query 参数（form 参数放在 HTTP body 中发送，避免 query/body 重复）。
    // 签名计算时合并公共参数 + query 参数 + form 参数。
    let mut sign_set = all.clone();
    for (k, v) in form_params.iter() {
        if sign_set.iter().any(|(ek, _)| ek == k) {
            continue;
        }
        sign_set.push((k.clone(), v.clone()));
    }
    for (k, v) in query_params.iter() {
        if sign_set.iter().any(|(ek, _)| ek == k) {
            continue;
        }
        sign_set.push((k.clone(), v.clone()));
        if !all.iter().any(|(ek, _)| ek == k) {
            all.push((k.clone(), v.clone()));
        }
    }
    let canonical = rpc_v1_canonical_query(&sign_set);
    let sts = rpc_v1_string_to_sign(method, &canonical);
    let sig = rpc_v1_signature(&sts, &cred.access_key_secret).unwrap_or_default();
    all.push(("Signature".to_string(), sig));
    all.sort_by(|a, b| a.0.cmp(&b.0));
    all
}

// ==================== V3 (ACS3-HMAC-SHA256) ====================

pub fn v3_canonical_query(query_params: &[(String, String)]) -> String {
    let mut encoded: Vec<(String, String)> = query_params
        .iter()
        .map(|(k, v)| (percent_encode(k), percent_encode(v)))
        .collect();
    encoded.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    encoded
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

/// 对齐官方 alibabacloud_openapi_util.get_canonicalized_headers：
/// 对传入的所有非空 header 全部纳入签名（因此调用方不要传 user-agent 等不打算签的 header）。
pub fn v3_canonical_headers(headers: &[(String, String)]) -> (String, String) {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for (k, v) in headers {
        let lk = k.to_ascii_lowercase();
        if lk.is_empty() {
            continue;
        }
        map.entry(lk).or_default().push(v.trim().to_string());
    }
    let mut keys: Vec<String> = map.keys().cloned().collect();
    keys.sort();
    let mut canon = String::new();
    for k in &keys {
        let mut vals = map.get(k).cloned().unwrap_or_default();
        vals.sort();
        canon.push_str(&format!("{}:{}\n", k, vals.join(",")));
    }
    let signed = keys.join(";");
    (canon, signed)
}

pub fn v3_authorization_from_parts(
    method: &str,
    canonical_uri: &str,
    canonical_query: &str,
    canonical_headers: &str,
    signed_headers: &str,
    hashed_payload_hex: &str,
    access_key_id: &str,
    secret: &str,
) -> String {
    // 与官方 Python get_authorization 中 f-string 拼接格式完全一致
    // canonical_headers 本身每行末尾带换行，拼接后再加一个换行，中间会形成一个空行（官方实现原样行为）。
    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.to_ascii_uppercase(),
        canonical_uri,
        canonical_query,
        canonical_headers,
        signed_headers,
        hashed_payload_hex
    );
    let cr_hash = sha256_hex(canonical_request.as_bytes());
    let string_to_sign = format!("ACS3-HMAC-SHA256\n{cr_hash}");
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(string_to_sign.as_bytes());
    let sig = hex_lower(&mac.finalize().into_bytes());
    format!(
        "ACS3-HMAC-SHA256 Credential={access_key_id},SignedHeaders={signed_headers},Signature={sig}"
    )
}

pub fn sign_v3_headers(
    method: &str,
    encoded_uri_path: &str,
    query_params: &[(String, String)],
    input_headers: &[(String, String)],
    host: &str,
    body_bytes: &[u8],
    cred: &Credentials,
    timestamp: &str,
    nonce: &str,
) -> Vec<(String, String)> {
    let mut headers: Vec<(String, String)> = vec![
        ("host".to_string(), host.to_string()),
        ("accept".to_string(), "application/json".to_string()),
    ];
    for (k, v) in input_headers {
        let lk = k.to_ascii_lowercase();
        if lk == "host" || lk == "authorization" || lk == "content-length" {
            continue;
        }
        if let Some(slot) = headers.iter_mut().find(|(ek, _)| ek.eq_ignore_ascii_case(k)) {
            slot.1 = v.clone();
        } else {
            headers.push((k.clone(), v.clone()));
        }
    }
    let set_h = |headers: &mut Vec<(String, String)>, k: &str, v: String| {
        if let Some(slot) = headers.iter_mut().find(|(ek, _)| ek.eq_ignore_ascii_case(k)) {
            slot.1 = v;
        } else {
            headers.push((k.to_string(), v));
        }
    };
    set_h(&mut headers, "x-acs-content-sha256", sha256_hex(body_bytes));
    set_h(&mut headers, "x-acs-date", timestamp.to_string());
    set_h(&mut headers, "x-acs-signature-nonce", nonce.to_string());
    if let Some(t) = &cred.security_token {
        set_h(&mut headers, "x-acs-security-token", t.clone());
    }

    let canon_uri = if encoded_uri_path.is_empty() {
        "/".to_string()
    } else {
        encoded_uri_path.to_string()
    };
    let canonical_query = v3_canonical_query(query_params);
    let (canon_headers, signed_headers) = v3_canonical_headers(&headers);
    let payload_hash = sha256_hex(body_bytes);
    let auth = v3_authorization_from_parts(
        method,
        &canon_uri,
        &canonical_query,
        &canon_headers,
        &signed_headers,
        &payload_hash,
        &cred.access_key_id,
        &cred.access_key_secret,
    );
    headers.push(("Authorization".to_string(), auth));
    headers
}

// ==================== ROA 经典签名 (acs AK:HMAC-SHA1) ====================

pub fn roa_v1_string_to_sign(
    method: &str,
    accept: &str,
    content_md5: &str,
    content_type: &str,
    date: &str,
    headers: &[(String, String)],
    canonical_resource: &str,
) -> String {
    let mut acs: Vec<(String, String)> = headers
        .iter()
        .filter(|(k, _)| k.to_ascii_lowercase().starts_with("x-acs-"))
        .map(|(k, v)| (k.to_ascii_lowercase(), v.clone()))
        .collect();
    acs.sort_by(|a, b| a.0.cmp(&b.0));
    let canon_acs = acs
        .into_iter()
        .map(|(k, v)| format!("{k}:{v}\n"))
        .collect::<String>();
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}{}",
        method.to_ascii_uppercase(),
        accept,
        content_md5,
        content_type,
        date,
        canon_acs,
        canonical_resource
    )
}

pub fn roa_v1_canonical_resource(encoded_path: &str, query_params: &[(String, String)]) -> String {
    if query_params.is_empty() {
        return encoded_path.to_string();
    }
    let mut qs: Vec<(&str, &str)> = query_params
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    qs.sort_by(|a, b| a.0.cmp(b.0));
    let parts: Vec<String> = qs
        .into_iter()
        .map(|(k, v)| {
            if v.is_empty() {
                k.to_string()
            } else {
                format!("{k}={v}")
            }
        })
        .collect();
    format!("{}?{}", encoded_path, parts.join("&"))
}

pub fn roa_v1_sign(
    method: &str,
    encoded_path: &str,
    query_params: &[(String, String)],
    accept: &str,
    content_md5: &str,
    content_type: &str,
    gmt_date: &str,
    nonce: &str,
    extra_headers: &[(String, String)],
    cred: &Credentials,
) -> Result<String> {
    let mut headers: Vec<(String, String)> = vec![
        ("x-acs-signature-method".to_string(), "HMAC-SHA1".to_string()),
        ("x-acs-signature-version".to_string(), "1.0".to_string()),
        ("x-acs-signature-nonce".to_string(), nonce.to_string()),
    ];
    for (k, v) in extra_headers {
        headers.push((k.clone(), v.clone()));
    }
    if let Some(t) = &cred.security_token {
        headers.push(("x-acs-security-token".to_string(), t.clone()));
    }
    let resource = roa_v1_canonical_resource(encoded_path, query_params);
    let sts = roa_v1_string_to_sign(
        method,
        accept,
        content_md5,
        content_type,
        gmt_date,
        &headers,
        &resource,
    );
    let mut mac = HmacSha1::new_from_slice(cred.access_key_secret.as_bytes())
        .map_err(|e| Error::msg(format!("HMAC error: {e}")))?;
    mac.update(sts.as_bytes());
    let sig = base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes());
    Ok(format!("acs {}:{}", cred.access_key_id, sig))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_encode_aliyun_rules() {
        assert_eq!(percent_encode("a b"), "a%20b");
        assert_eq!(percent_encode("a+b"), "a%2Bb");
        assert_eq!(percent_encode("a*b"), "a%2Ab");
        assert_eq!(percent_encode("~"), "~");
        assert_eq!(percent_encode("a/b"), "a%2Fb");
        assert_eq!(percent_encode("中文"), "%E4%B8%AD%E6%96%87");
    }

    #[test]
    fn rpc_v1_fixed_vector_self_consistency() {
        let params = vec![
            ("Action".to_string(), "DescribeInstances".to_string()),
            ("InstanceIds".to_string(), r#"["i-1","i-2"]"#.to_string()),
            ("RegionId".to_string(), "cn-hangzhou".to_string()),
            ("Version".to_string(), "2014-05-26".to_string()),
        ];
        let c = rpc_v1_canonical_query(&params);
        assert!(c.starts_with("Action=DescribeInstances&InstanceIds=%5B%22i-1%22%2C%22i-2%22%5D"));
        let sts = rpc_v1_string_to_sign("POST", &c);
        assert!(sts.starts_with("POST&%2F&"));
        let s1 = rpc_v1_signature(&sts, "secret").unwrap();
        let s2 = rpc_v1_signature(&sts, "secret").unwrap();
        assert_eq!(s1, s2);
    }

    #[test]
    fn v3_canonical_headers_format() {
        let headers = vec![
            ("x-acs-date".to_string(), "2024-01-01T00:00:00Z".to_string()),
            ("host".to_string(), "sts.aliyuncs.com".to_string()),
            ("accept".to_string(), "application/json".to_string()),
        ];
        let (canon, signed) = v3_canonical_headers(&headers);
        assert_eq!(signed, "accept;host;x-acs-date");
        assert_eq!(
            canon,
            "accept:application/json\nhost:sts.aliyuncs.com\nx-acs-date:2024-01-01T00:00:00Z\n"
        );
    }

    #[test]
    fn roa_v1_canonical_resource_empty_value() {
        let q = vec![
            ("b".to_string(), "".to_string()),
            ("a".to_string(), "1".to_string()),
        ];
        assert_eq!(roa_v1_canonical_resource("/v1/test", &q), "/v1/test?a=1&b");
        assert_eq!(roa_v1_canonical_resource("/v1/test", &[]), "/v1/test");
    }
}