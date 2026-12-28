use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BuildDefaults {
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub mcp_readonly: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct McpOptions {
    #[serde(default)]
    pub readonly: Option<bool>,
    #[serde(default)]
    pub include_region_param: Option<bool>,
    #[serde(default)]
    pub max_output_kb: Option<usize>,
    #[serde(default)]
    pub language: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProductFilter {
    #[serde(default)]
    pub version: Option<String>,
    /// 白名单通配符列表，支持 "*" 和 "Describe*"。默认 ["*"]。
    #[serde(default)]
    pub apis: Option<Vec<String>>,
    /// 排除规则（通配符），优先级高于 apis。
    #[serde(default)]
    pub exclude: Vec<String>,
}

impl ProductFilter {
    pub fn patterns(&self) -> Vec<String> {
        self.apis
            .clone()
            .unwrap_or_else(|| vec!["*".to_string()])
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BuildTarget {
    pub name: String,
    /// "cli" 或 "mcp"
    #[serde(rename = "type", alias = "kind")]
    pub kind: String,
    #[serde(default)]
    pub platforms: Vec<String>,
    #[serde(default)]
    pub transport: Option<String>,
    #[serde(default)]
    pub mcp: Option<McpOptions>,
    #[serde(default)]
    pub products: BTreeMap<String, Option<ProductFilter>>,
}

impl BuildTarget {
    pub fn is_mcp(&self) -> bool {
        self.kind.eq_ignore_ascii_case("mcp")
    }

    pub fn normalized_products(&self) -> BTreeMap<String, ProductFilter> {
        self.products
            .iter()
            .map(|(k, v)| (k.clone(), v.clone().unwrap_or_default()))
            .collect()
    }

    pub fn effective_mcp_options(&self, defaults: &BuildDefaults) -> McpOptions {
        let m = self.mcp.clone().unwrap_or_default();
        McpOptions {
            readonly: Some(m.readonly.or(defaults.mcp_readonly).unwrap_or(false)),
            include_region_param: Some(m.include_region_param.unwrap_or(true)),
            max_output_kb: Some(m.max_output_kb.unwrap_or(64)),
            language: Some(
                m.language
                    .or_else(|| defaults.language.clone())
                    .unwrap_or_else(|| "zh".to_string()),
            ),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BuildConfig {
    #[serde(default)]
    pub version: Option<u32>,
    #[serde(default)]
    pub defaults: BuildDefaults,
    #[serde(default)]
    pub targets: Vec<BuildTarget>,
}

impl BuildConfig {
    pub fn from_yaml_str(s: &str) -> Result<Self> {
        let cfg: BuildConfig = serde_yaml::from_str(s)?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn from_path(path: impl AsRef<Path>) -> Result<Self> {
        let text = std::fs::read_to_string(path.as_ref())?;
        Self::from_yaml_str(&text)
    }

    pub fn validate(&self) -> Result<()> {
        let mut seen = std::collections::HashSet::new();
        for t in &self.targets {
            if t.name.is_empty() {
                return Err(Error::msg("build.yaml: target name 不能为空"));
            }
            if !seen.insert(&t.name) {
                return Err(Error::msg(format!("build.yaml: target name 重复: {}", t.name)));
            }
            let k = t.kind.to_ascii_lowercase();
            if k != "cli" && k != "mcp" {
                return Err(Error::msg(format!(
                    "build.yaml: target '{}' 的 type 必须是 cli 或 mcp，当前为 '{}'",
                    t.name, t.kind
                )));
            }
            if t.products.is_empty() {
                return Err(Error::msg(format!(
                    "build.yaml: target '{}' 的 products 不能为空",
                    t.name
                )));
            }
        }
        Ok(())
    }
}

/// 支持 '*' 和 '?' 的简单 glob 匹配（API 名不含特殊路径字符）。
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    if pattern == "*" {
        return true;
    }
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut i, mut j, mut star_idx, mut match_idx) = (0usize, 0usize, None, 0usize);
    while j < t.len() {
        if i < p.len() && (p[i] == '?' || p[i] == t[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star_idx = Some(i);
            match_idx = j;
            i += 1;
        } else if let Some(si) = star_idx {
            i = si + 1;
            match_idx += 1;
            j = match_idx;
        } else {
            return false;
        }
    }
    while i < p.len() && p[i] == '*' {
        i += 1;
    }
    i == p.len()
}

pub fn api_matches_filter(api_name: &str, deprecated: bool, f: &ProductFilter) -> bool {
    let patterns = f.patterns();
    let exact = patterns.iter().any(|p| p == api_name);
    let included = patterns.iter().any(|p| wildcard_match(p, api_name));
    if !included {
        return false;
    }
    if f.exclude.iter().any(|p| wildcard_match(p, api_name)) {
        return false;
    }
    // 非精确点名的接口自动过滤已废弃接口
    if deprecated && !exact {
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wildcard_and_filter() {
        assert!(wildcard_match("Describe*", "DescribeInstances"));
        assert!(!wildcard_match("Describe*", "DeleteInstance"));
        assert!(wildcard_match("*", "Anything"));
        let f = ProductFilter {
            version: None,
            apis: Some(vec!["Describe*".into()]),
            exclude: vec!["*Deprecated*".into()],
        };
        assert!(api_matches_filter("DescribeInstances", false, &f));
        assert!(!api_matches_filter("DeleteInstance", false, &f));
        assert!(!api_matches_filter("DescribeInstances", true, &f));
    }
}
