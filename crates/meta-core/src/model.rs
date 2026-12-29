use serde::{de::Deserializer, Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub fn de_string<'de, D>(d: D) -> std::result::Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(d)?;
    Ok(match v {
        Some(Value::String(s)) => s,
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    })
}

pub fn de_opt_string<'de, D>(d: D) -> std::result::Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let s = de_string(d)?;
    Ok(if s.is_empty() { None } else { Some(s) })
}

pub fn de_bool<'de, D>(d: D) -> std::result::Result<bool, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(d)?;
    Ok(match v {
        Some(Value::Bool(b)) => b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true") || s == "1",
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    })
}

pub fn de_string_vec<'de, D>(d: D) -> std::result::Result<Vec<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(d)?;
    let mut out = Vec::new();
    match v {
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    out.push(s.to_string());
                } else if item.is_number() || item.is_boolean() {
                    out.push(item.to_string());
                }
            }
        }
        Some(Value::String(s)) if !s.is_empty() => out.push(s),
        _ => {}
    }
    Ok(out)
}

pub fn de_opt_string_vec<'de, D>(d: D) -> std::result::Result<Option<Vec<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    let v = de_string_vec(d)?;
    Ok(if v.is_empty() { None } else { Some(v) })
}

pub fn de_opt_fields<'de, D>(d: D) -> std::result::Result<Option<Vec<ParamMeta>>, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(d)?;
    Ok(match v {
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                if let Ok(p) = serde_json::from_value::<ParamMeta>(item) {
                    out.push(p);
                }
            }
            Some(out)
        }
        _ => None,
    })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LocalizedName {
    #[serde(default, deserialize_with = "de_opt_string")]
    pub en: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub zh: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProductSummary {
    #[serde(default, deserialize_with = "de_string")]
    pub code: String,
    #[serde(default)]
    pub name: LocalizedName,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub api_style: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub location_service_code: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub version: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub plugin_default_version: Option<String>,
    #[serde(default, deserialize_with = "de_string_vec")]
    pub versions: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub global_endpoint: Option<String>,
    #[serde(default)]
    pub regional_endpoints: HashMap<String, String>,
    #[serde(default)]
    pub regional_vpc_endpoints: HashMap<String, String>,
}

impl ProductSummary {
    pub fn dir_name(&self) -> String {
        self.code.to_lowercase()
    }

    pub fn default_version(&self) -> Option<&str> {
        self.plugin_default_version
            .as_deref()
            .or(self.version.as_deref())
    }

    pub fn api_style_lower(&self) -> String {
        self.api_style
            .as_deref()
            .unwrap_or("rpc")
            .to_ascii_lowercase()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProductsFile {
    #[serde(default)]
    pub products: Vec<ProductSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EndpointInfo {
    #[serde(default, deserialize_with = "de_opt_string")]
    pub region_id: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub region_name_en: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub region_name_zh: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub endpoint: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub vpc_endpoint: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ApiBrief {
    #[serde(default, deserialize_with = "de_opt_string")]
    pub cmd_name: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub description_en: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub description_zh: Option<String>,
    #[serde(default, deserialize_with = "de_bool")]
    pub deprecated: bool,
    #[serde(default)]
    pub importance_score: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VersionMeta {
    #[serde(default, deserialize_with = "de_string")]
    pub version: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub style: Option<String>,
    #[serde(default)]
    pub apis: HashMap<String, ApiBrief>,
    #[serde(default)]
    pub endpoints: Vec<EndpointInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OperationMeta {
    #[serde(default, deserialize_with = "de_opt_string")]
    pub action: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub api_style: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub api_version: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub method: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub url: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub protocol: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub operation_type: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub system_operation_type: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub content_type: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub req_body_type: Option<String>,
    #[serde(default)]
    pub body_mapping: Option<Value>,
    #[serde(default, deserialize_with = "de_bool")]
    pub is_file_transfer_api: bool,
    #[serde(default, deserialize_with = "de_bool")]
    pub is_sse: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ParamMeta {
    #[serde(default, deserialize_with = "de_string")]
    pub name: String,
    #[serde(default, deserialize_with = "de_string")]
    pub raw_name: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub location: Option<String>,
    #[serde(default, rename = "type", deserialize_with = "de_opt_string")]
    pub param_type: Option<String>,
    #[serde(default, deserialize_with = "de_bool")]
    pub required: bool,
    #[serde(default, deserialize_with = "de_bool")]
    pub doc_required: bool,
    #[serde(default, deserialize_with = "de_string_vec")]
    pub options: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub param_style: Option<String>,
    #[serde(default)]
    pub element: Option<Box<ParamMeta>>,
    #[serde(default, deserialize_with = "de_opt_fields")]
    pub fields: Option<Vec<ParamMeta>>,
    #[serde(default, rename = "enum")]
    pub enum_values: Option<Value>,
    #[serde(default)]
    pub minimum: Option<Value>,
    #[serde(default)]
    pub maximum: Option<Value>,
    #[serde(default)]
    pub example: Option<Value>,
    #[serde(default)]
    pub value: Option<Value>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub help_zh: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub help_en: Option<String>,
    #[serde(default, deserialize_with = "de_bool")]
    pub direct_body: bool,
    #[serde(default, deserialize_with = "de_bool")]
    pub is_file_transfer_url: bool,
}

impl ParamMeta {
    pub fn effective_raw_name(&self) -> &str {
        if !self.raw_name.is_empty() {
            &self.raw_name
        } else {
            &self.name
        }
    }

    pub fn type_lower(&self) -> String {
        self.param_type
            .as_deref()
            .unwrap_or("string")
            .to_ascii_lowercase()
    }

    pub fn help(&self, lang: &str) -> String {
        let primary = if lang.starts_with("zh") {
            self.help_zh.as_deref().or(self.help_en.as_deref())
        } else {
            self.help_en.as_deref().or(self.help_zh.as_deref())
        };
        primary.unwrap_or("").to_string()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ApiMeta {
    #[serde(default, deserialize_with = "de_string")]
    pub name: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub product_code: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub cmd_name: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub cmd_full_name: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub description_zh: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub description_en: Option<String>,
    #[serde(default, deserialize_with = "de_bool")]
    pub deprecated: bool,
    #[serde(default, deserialize_with = "de_bool")]
    pub multi_version: bool,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub method: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub protocol: Option<String>,
    #[serde(default, rename = "pathPattern", deserialize_with = "de_opt_string")]
    pub path_pattern: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub kebab_example: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub camel_example: Option<String>,
    #[serde(default)]
    pub operation: OperationMeta,
    #[serde(default)]
    pub parameters: Vec<ParamMeta>,
    #[serde(default)]
    pub responses: Option<Value>,
    #[serde(default)]
    pub components: Option<Value>,
    #[serde(default)]
    pub timeout_ms: Option<Value>,
}

impl ApiMeta {
    pub fn effective_cmd_name(&self) -> String {
        if let Some(c) = &self.cmd_name {
            if !c.is_empty() {
                return c.clone();
            }
        }
        to_kebab_case(&self.name)
    }

    pub fn is_roa(&self) -> bool {
        if let Some(st) = &self.operation.api_style {
            return st.eq_ignore_ascii_case("ROA") || st.eq_ignore_ascii_case("restful");
        }
        self.path_pattern.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
    }

    pub fn effective_method(&self) -> String {
        self.operation
            .method
            .as_deref()
            .or(self.method.as_deref())
            .unwrap_or(if self.is_roa() { "POST" } else { "POST" })
            .to_ascii_uppercase()
    }

    pub fn effective_action(&self) -> String {
        self.operation
            .action
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.name.clone())
    }

    pub fn description(&self, lang: &str) -> String {
        if lang.starts_with("zh") {
            self.description_zh
                .as_deref()
                .or(self.description_en.as_deref())
                .unwrap_or("")
                .to_string()
        } else {
            self.description_en
                .as_deref()
                .or(self.description_zh.as_deref())
                .unwrap_or("")
                .to_string()
        }
    }
}

pub fn to_kebab_case(s: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = s.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c == '_' || c == ' ' {
            if !out.ends_with('-') && !out.is_empty() {
                out.push('-');
            }
            continue;
        }
        if c.is_uppercase() {
            let prev_lower = i > 0 && chars[i - 1].is_lowercase();
            let next_lower = i + 1 < chars.len() && chars[i + 1].is_lowercase();
            if !out.is_empty() && !out.ends_with('-') && (prev_lower || next_lower) {
                out.push('-');
            }
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub fn to_snake_case(s: &str) -> String {
    to_kebab_case(s).replace('-', "_")
}

/// 判断一个接口是否为只读（用于 MCP 只读白名单过滤与 annotations 提示）。
/// 注意: 有些查询接口 (如百炼 Retrieve) method=POST 但 operation_type=read；
/// 有些 FC 查询接口 operation_type=readAndWrite 但 method=GET / system_operation_type=get。
pub fn is_readonly_api(api: &ApiMeta) -> bool {
    let sys_op = api.operation.system_operation_type.as_deref().unwrap_or("");
    let op_type = api.operation.operation_type.as_deref().unwrap_or("");
    let method = api.effective_method();
    if op_type.eq_ignore_ascii_case("write") {
        return false;
    }
    sys_op.eq_ignore_ascii_case("get")
        || op_type.eq_ignore_ascii_case("read")
        || method == "GET"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GenericAuth {
    /// none | bearer | api_key | basic
    #[serde(default = "default_auth_kind")]
    pub kind: String,
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub header_name: Option<String>,
    #[serde(default)]
    pub query_name: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

fn default_auth_kind() -> String {
    "none".to_string()
}

impl Default for GenericAuth {
    fn default() -> Self {
        Self {
            kind: default_auth_kind(),
            token: None,
            header_name: None,
            query_name: None,
            api_key: None,
            username: None,
            password: None,
        }
    }
}
