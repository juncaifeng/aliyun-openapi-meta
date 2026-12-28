use crate::error::{Error, Result};
use crate::model::{EndpointInfo, ProductSummary};
use std::collections::HashMap;

#[derive(Debug, Clone, Default)]
pub struct EndpointContext {
    pub product_dir: String,
    pub api_style: String,
    pub global_endpoint: Option<String>,
    pub regional_endpoints: HashMap<String, String>,
    pub regional_vpc_endpoints: HashMap<String, String>,
    pub version_endpoints: Vec<EndpointInfo>,
}

impl EndpointContext {
    pub fn from_summary(dir: &str, summary: &ProductSummary) -> Self {
        Self {
            product_dir: dir.to_string(),
            api_style: summary.api_style_lower(),
            global_endpoint: summary.global_endpoint.clone(),
            regional_endpoints: summary.regional_endpoints.clone(),
            regional_vpc_endpoints: summary.regional_vpc_endpoints.clone(),
            version_endpoints: Vec::new(),
        }
    }
}

fn clean_endpoint(ep: &str) -> Option<String> {
    let e = ep.trim();
    if e.is_empty() {
        return None;
    }
    if e.starts_with("http://") || e.starts_with("https://") {
        Some(e.trim_end_matches('/').to_string())
    } else {
        Some(format!("https://{}", e.trim_end_matches('/')))
    }
}

pub fn resolve_default_region(ctx: &EndpointContext) -> Option<String> {
    for k in ["ALIBABA_CLOUD_REGION", "ALIBABA_CLOUD_REGION_ID"] {
        if let Ok(v) = std::env::var(k) {
            if !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    if ctx.regional_endpoints.contains_key("cn-hangzhou") {
        return Some("cn-hangzhou".to_string());
    }
    ctx.regional_endpoints.keys().next().cloned()
}

/// 解析完整 endpoint（带 https:// 前缀，不以 '/' 结尾）。
pub fn resolve_endpoint(
    ctx: &EndpointContext,
    region: Option<&str>,
    use_vpc: bool,
    override_endpoint: Option<&str>,
) -> Result<String> {
    if let Some(ep) = override_endpoint.filter(|s| !s.trim().is_empty()) {
        return clean_endpoint(ep).ok_or_else(|| Error::msg("endpoint 为空"));
    }

    let region_owned = region
        .filter(|r| !r.trim().is_empty())
        .map(|s| s.trim().to_string())
        .or_else(|| resolve_default_region(ctx));
    let region = region_owned.as_deref().unwrap_or("");

    if use_vpc && !region.is_empty() {
        if let Some(ep) = ctx
            .regional_vpc_endpoints
            .get(region)
            .filter(|s| !s.trim().is_empty())
            .and_then(|s| clean_endpoint(s))
        {
            return Ok(ep);
        }
        if let Some(ep) = ctx
            .version_endpoints
            .iter()
            .find(|e| e.region_id.as_deref() == Some(region))
            .and_then(|e| e.vpc_endpoint.as_deref())
            .and_then(clean_endpoint)
        {
            return Ok(ep);
        }
    }

    if !region.is_empty() {
        if let Some(ep) = ctx
            .regional_endpoints
            .get(region)
            .filter(|s| !s.trim().is_empty())
            .and_then(|s| clean_endpoint(s))
        {
            return Ok(ep);
        }
        if let Some(ep) = ctx
            .version_endpoints
            .iter()
            .find(|e| e.region_id.as_deref() == Some(region))
            .and_then(|e| e.endpoint.as_deref())
            .and_then(clean_endpoint)
        {
            return Ok(ep);
        }
    }

    // 模板兜底：从已知 endpoint 推断产品域名前缀
    let prefix = infer_prefix(ctx);
    if !region.is_empty() {
        if let Some(p) = &prefix {
            return Ok(format!("https://{}.{}.aliyuncs.com", p, region));
        }
    }

    if let Some(ep) = ctx
        .global_endpoint
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(clean_endpoint)
    {
        return Ok(ep);
    }

    if let Some(p) = prefix {
        return Ok(format!("https://{}.aliyuncs.com", p));
    }

    Err(Error::msg(format!(
        "无法解析产品 '{}' 的 endpoint，请通过 --region 或 --endpoint 显式指定",
        ctx.product_dir
    )))
}

fn infer_prefix(ctx: &EndpointContext) -> Option<String> {
    for (region, ep) in &ctx.regional_endpoints {
        let h = ep.trim().trim_start_matches("https://").trim_start_matches("http://");
        let suffix = format!(".{}.aliyuncs.com", region);
        if let Some(pre) = h.strip_suffix(&suffix) {
            if !pre.is_empty() {
                return Some(pre.to_string());
            }
        }
        if let Some(first) = h.split('.').next() {
            if !first.is_empty() {
                return Some(first.to_string());
            }
        }
    }
    if let Some(g) = &ctx.global_endpoint {
        let h = g.trim().trim_start_matches("https://");
        if let Some(first) = h.split('.').next() {
            if !first.is_empty() {
                return Some(first.to_string());
            }
        }
    }
    if !ctx.product_dir.is_empty() {
        return Some(ctx.product_dir.clone());
    }
    None
}

/// 从 URL 字符串中提取 host（用于 V3 签名）
pub fn host_from_endpoint(endpoint: &str) -> String {
    let s = endpoint
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    s.split('/').next().unwrap_or(s).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_priority_and_fallback() {
        let mut ctx = EndpointContext {
            product_dir: "demo".into(),
            api_style: "rpc".into(),
            ..Default::default()
        };
        ctx.regional_endpoints
            .insert("cn-beijing".into(), "demo.custom.aliyuncs.com".into());
        assert_eq!(
            resolve_endpoint(&ctx, Some("cn-beijing"), false, None).unwrap(),
            "https://demo.custom.aliyuncs.com"
        );
        // 未配置的地域走模板拼接
        assert_eq!(
            resolve_endpoint(&ctx, Some("cn-hangzhou"), false, None).unwrap(),
            "https://demo.cn-hangzhou.aliyuncs.com"
        );
        assert_eq!(
            resolve_endpoint(&ctx, Some("cn-hangzhou"), false, Some("my.endpoint.test")).unwrap(),
            "https://my.endpoint.test"
        );
    }
}
