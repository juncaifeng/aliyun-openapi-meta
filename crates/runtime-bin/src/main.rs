mod cli;
mod mcp;

use anyhow::{Context, Result};
use meta_core::bundle::{self, BundlePayload};
use meta_core::provider::MetaStore;

fn extract_arg_value(args: &[String], flag: &str) -> Option<String> {
    let prefix = format!("{flag}=");
    for i in 0..args.len() {
        if args[i] == flag {
            if let Some(v) = args.get(i + 1) {
                return Some(v.clone());
            }
        } else if let Some(rest) = args[i].strip_prefix(&prefix) {
            return Some(rest.to_string());
        }
    }
    None
}

fn build_store(meta_dir: Option<String>, embedded: Option<BundlePayload>) -> Result<MetaStore> {
    if let Some(p) = embedded {
        return Ok(MetaStore::from_bundle(p));
    }
    let dir = meta_dir.unwrap_or_else(|| ".".to_string());
    Ok(MetaStore::from_dir(dir)?)
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let force_mcp = args.iter().any(|a| a == "--mcp");
    let force_cli = args.iter().any(|a| a == "--cli");
    let meta_dir = extract_arg_value(&args, "--meta-dir");

    let embedded = bundle::read_self_embedded().context("读取二进制内嵌元数据失败")?;

    if force_mcp {
        let store = build_store(meta_dir, embedded.as_ref().map(|(_, p)| p.clone()))?;
        let settings = match &embedded {
            Some((_, p)) => mcp::McpSettings {
                readonly: p.readonly,
                include_region_param: p.include_region_param,
                max_output_kb: p.max_output_kb,
                language: p.language.clone(),
            },
            None => mcp::McpSettings::default(),
        };
        let products_filter = extract_arg_value(&args, "--products");
        let products: Option<Vec<String>> = products_filter.map(|s| {
            s.split(',')
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect()
        });
        return mcp::run(store, settings, products, embedded.is_some()).await;
    }

    if force_cli {
        let store = build_store(meta_dir, embedded.as_ref().map(|(_, p)| p.clone()))?;
        let lang = embedded.as_ref().map(|(_, p)| p.language.clone());
        return cli::run(store, lang).await;
    }

    match embedded {
        Some((_kind, payload)) => {
            let is_mcp = payload.kind.eq_ignore_ascii_case("mcp");
            let lang = payload.language.clone();
            let settings = mcp::McpSettings {
                readonly: payload.readonly,
                include_region_param: payload.include_region_param,
                max_output_kb: payload.max_output_kb,
                language: payload.language.clone(),
            };
            let store = MetaStore::from_bundle(payload);
            if is_mcp {
                mcp::run(store, settings, None, true).await
            } else {
                cli::run(store, Some(lang)).await
            }
        }
        None => {
            // 裸二进制默认按 CLI 运行（可通过 --meta-dir 指定元数据目录）
            let store = build_store(meta_dir, None)?;
            cli::run(store, None).await
        }
    }
}
