use crate::config::{BuildDefaults, BuildTarget, api_matches_filter};
use crate::endpoint::EndpointContext;
use crate::error::{Error, Result};
use crate::model::{ApiMeta, EndpointInfo, is_readonly_api};
use crate::provider::MetaStore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const MAGIC: &[u8; 8] = b"ALIMETA1";
pub const KIND_CLI: u8 = 1;
pub const KIND_MCP: u8 = 2;
/// 末尾固定字节数：u64 压缩长度(8) + magic(8) + kind(1)
pub const FOOTER_FIXED_LEN: usize = 17;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundledVersion {
    pub version: String,
    #[serde(default)]
    pub endpoints: Vec<EndpointInfo>,
    #[serde(default)]
    pub apis: Vec<ApiMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundledProduct {
    pub dir: String,
    pub code: String,
    #[serde(default)]
    pub name_zh: Option<String>,
    #[serde(default)]
    pub name_en: Option<String>,
    pub api_style: String,
    pub default_version: String,
    #[serde(default)]
    pub global_endpoint: Option<String>,
    #[serde(default)]
    pub regional_endpoints: HashMap<String, String>,
    #[serde(default)]
    pub regional_vpc_endpoints: HashMap<String, String>,
    pub versions: Vec<BundledVersion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundlePayload {
    pub kind: String,
    pub language: String,
    pub readonly: bool,
    pub include_region_param: bool,
    pub max_output_kb: usize,
    pub products: Vec<BundledProduct>,
}

impl BundlePayload {
    pub fn endpoint_contexts(&self) -> HashMap<(String, String), EndpointContext> {
        let mut map = HashMap::new();
        for p in &self.products {
            for v in &p.versions {
                map.insert(
                    (p.dir.clone(), v.version.clone()),
                    EndpointContext {
                        product_dir: p.dir.clone(),
                        api_style: p.api_style.clone(),
                        global_endpoint: p.global_endpoint.clone(),
                        regional_endpoints: p.regional_endpoints.clone(),
                        regional_vpc_endpoints: p.regional_vpc_endpoints.clone(),
                        version_endpoints: v.endpoints.clone(),
                    },
                );
            }
        }
        map
    }
}

/// 根据 build.yaml 的一个 target，从 MetaStore 抽取白名单内的 API 构造 BundlePayload。
/// 返回 (payload, 过滤日志)。
pub fn build_bundle_payload(
    store: &MetaStore,
    target: &BuildTarget,
    defaults: &BuildDefaults,
) -> Result<(BundlePayload, Vec<String>)> {
    let mut logs = Vec::new();
    let mcp_opts = target.effective_mcp_options(defaults);
    let is_mcp = target.is_mcp();
    let readonly = is_mcp && mcp_opts.readonly.unwrap_or(false);

    let mut out_products = Vec::new();

    for (prod_key, filter) in target.normalized_products() {
        let (dir, summary_opt) = store.resolve_summary_public(&prod_key)?;
        let version = filter
            .version
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                store
                    .default_version(&dir, summary_opt.as_ref())
                    .unwrap_or_default()
            });
        if version.is_empty() {
            return Err(Error::msg(format!(
                "target '{}' 产品 '{}' 无法确定版本，请在 build.yaml 中指定 version",
                target.name, prod_key
            )));
        }

        // 获取版本下所有候选 API 名称
        let (_rv, items) = store.list_apis(&prod_key, Some(&version))?;
        let mut bundled_apis = Vec::new();
        for item in &items {
            if !api_matches_filter(&item.name, item.deprecated, &filter) {
                continue;
            }
            let target_api = store.get_api(&dir, &item.name, Some(&version))?;
            let api = (*target_api.api).clone();
            if readonly && !is_readonly_api(&api) {
                logs.push(format!(
                    "  [readonly 过滤] {}.{} (method={}, operation_type={}) 被排除",
                    dir,
                    api.name,
                    api.effective_method(),
                    api.operation.operation_type.as_deref().unwrap_or("-")
                ));
                continue;
            }
            bundled_apis.push(api);
        }

        if bundled_apis.is_empty() {
            return Err(Error::msg(format!(
                "target '{}' 产品 '{}' (版本 {}) 筛选后没有任何 API！请检查 apis/exclude/readonly 配置",
                target.name, prod_key, version
            )));
        }

        logs.push(format!(
            "  产品 {} -> 版本 {}，包含 {} 个 API",
            dir,
            version,
            bundled_apis.len()
        ));

        let (api_style, default_version, global_endpoint, regional_endpoints, regional_vpc_endpoints) =
            if let Some(s) = &summary_opt {
                (
                    s.api_style_lower(),
                    s.default_version().unwrap_or(&version).to_string(),
                    s.global_endpoint.clone(),
                    s.regional_endpoints.clone(),
                    s.regional_vpc_endpoints.clone(),
                )
            } else {
                let ec = store.resolve_version(&dir, Some(&version))?.endpoint_ctx;
                (
                    ec.api_style.clone(),
                    version.clone(),
                    ec.global_endpoint.clone(),
                    ec.regional_endpoints.clone(),
                    ec.regional_vpc_endpoints.clone(),
                )
            };

        // endpoints 从 store 的版本元信息里取
        let rv = store.resolve_version(&dir, Some(&version))?;
        let version_endpoints = rv.endpoint_ctx.version_endpoints.clone();

        out_products.push(BundledProduct {
            dir,
            code: summary_opt.as_ref().map(|s| s.code.clone()).unwrap_or_else(|| prod_key.clone()),
            name_zh: summary_opt.as_ref().and_then(|s| s.name.zh.clone()),
            name_en: summary_opt.as_ref().and_then(|s| s.name.en.clone()),
            api_style,
            default_version,
            global_endpoint,
            regional_endpoints,
            regional_vpc_endpoints,
            versions: vec![BundledVersion {
                version,
                endpoints: version_endpoints,
                apis: bundled_apis,
            }],
        });
    }

    let payload = BundlePayload {
        kind: if is_mcp { "mcp".into() } else { "cli".into() },
        language: mcp_opts.language.unwrap_or_else(|| "zh".into()),
        readonly,
        include_region_param: mcp_opts.include_region_param.unwrap_or(true),
        max_output_kb: mcp_opts.max_output_kb.unwrap_or(64),
        products: out_products,
    };
    Ok((payload, logs))
}

pub fn compress_payload(payload: &BundlePayload) -> Result<Vec<u8>> {
    let json = serde_json::to_vec(payload)?;
    let compressed = zstd::stream::encode_all(&json[..], 19)?;
    Ok(compressed)
}

/// 把压缩包字节与 kind 拼接成尾部块（追加到二进制末尾的部分）
pub fn build_trailer_bytes(compressed: &[u8], kind: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity(compressed.len() + FOOTER_FIXED_LEN);
    out.extend_from_slice(compressed);
    out.extend_from_slice(&(compressed.len() as u64).to_le_bytes());
    out.extend_from_slice(MAGIC);
    out.push(kind);
    out
}

pub fn append_payload_to_binary(raw_bin: &[u8], payload: &BundlePayload) -> Result<Vec<u8>> {
    let kind = if payload.kind.eq_ignore_ascii_case("mcp") {
        KIND_MCP
    } else {
        KIND_CLI
    };
    let compressed = compress_payload(payload)?;
    let trailer = build_trailer_bytes(&compressed, kind);
    let mut out = Vec::with_capacity(raw_bin.len() + trailer.len());
    out.extend_from_slice(raw_bin);
    out.extend_from_slice(&trailer);
    Ok(out)
}

pub fn read_payload_from_reader<R: Read + Seek>(mut reader: R) -> Result<Option<(u8, BundlePayload)>> {
    let total_len = reader.seek(SeekFrom::End(0))?;
    if total_len < FOOTER_FIXED_LEN as u64 {
        return Ok(None);
    }
    reader.seek(SeekFrom::End(-(FOOTER_FIXED_LEN as i64)))?;
    let mut tail = [0u8; FOOTER_FIXED_LEN];
    reader.read_exact(&mut tail)?;

    if &tail[8..16] != MAGIC {
        return Ok(None);
    }
    let mut len_bytes = [0u8; 8];
    len_bytes.copy_from_slice(&tail[0..8]);
    let comp_len = u64::from_le_bytes(len_bytes);
    if comp_len > total_len - FOOTER_FIXED_LEN as u64 {
        return Err(Error::msg("内嵌 meta 包损坏：长度字段越界"));
    }
    let kind = tail[16];
    let offset = total_len - FOOTER_FIXED_LEN as u64 - comp_len;
    reader.seek(SeekFrom::Start(offset))?;
    let mut compressed = vec![0u8; comp_len as usize];
    reader.read_exact(&mut compressed)?;
    let json = zstd::stream::decode_all(&compressed[..])?;
    let payload: BundlePayload = serde_json::from_slice(&json)?;
    Ok(Some((kind, payload)))
}

pub fn read_self_embedded() -> Result<Option<(u8, BundlePayload)>> {
    let exe = std::env::current_exe()?;
    let file = std::fs::File::open(exe)?;
    read_payload_from_reader(file)
}

pub fn read_from_path(path: impl AsRef<Path>) -> Result<Option<(u8, BundlePayload)>> {
    let file = std::fs::File::open(path.as_ref())?;
    read_payload_from_reader(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn footer_roundtrip() {
        let payload = BundlePayload {
            kind: "mcp".into(),
            language: "zh".into(),
            readonly: true,
            include_region_param: true,
            max_output_kb: 64,
            products: vec![],
        };
        let bin = b"#!/usr/bin/env fake-binary
FAKE CODE";
        let combined = append_payload_to_binary(bin, &payload).unwrap();
        let (kind, decoded) = read_payload_from_reader(Cursor::new(combined)).unwrap().unwrap();
        assert_eq!(kind, KIND_MCP);
        assert_eq!(decoded.kind, "mcp");
        assert!(decoded.readonly);
    }

    #[test]
    fn non_embedded_returns_none() {
        let bin = b"MZ normal executable without footer";
        let res = read_payload_from_reader(Cursor::new(bin.to_vec())).unwrap();
        assert!(res.is_none());
    }
}
