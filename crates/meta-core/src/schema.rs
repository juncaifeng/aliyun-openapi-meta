use crate::model::{ApiMeta, ParamMeta, is_readonly_api};
use serde_json::{Map, Value, json};

fn parse_num(v: &Value) -> Option<f64> {
    if let Some(n) = v.as_f64() {
        return Some(n);
    }
    v.as_str().and_then(|s| s.parse::<f64>().ok())
}

fn clean_description(s: &str, max_chars: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max_chars {
        return t.to_string();
    }
    let mut out: String = t.chars().take(max_chars).collect();
    out.push_str("...");
    out
}

pub fn param_to_json_schema(p: &ParamMeta, lang: &str, depth: usize) -> Map<String, Value> {
    let mut obj = Map::new();
    if depth > 12 {
        obj.insert("type".into(), json!("object"));
        return obj;
    }

    let t = p.type_lower();
    match t.as_str() {
        "int" | "integer" | "long" | "int32" | "int64" => {
            obj.insert("type".into(), json!("integer"));
        }
        "float" | "double" | "number" => {
            obj.insert("type".into(), json!("number"));
        }
        "bool" | "boolean" => {
            obj.insert("type".into(), json!("boolean"));
        }
        "array" | "list" => {
            obj.insert("type".into(), json!("array"));
            if let Some(elem) = &p.element {
                obj.insert(
                    "items".into(),
                    Value::Object(param_to_json_schema(elem, lang, depth + 1)),
                );
            } else {
                obj.insert("items".into(), json!({"type": "string"}));
            }
        }
        "object" => {
            obj.insert("type".into(), json!("object"));
            if let Some(fields) = &p.fields {
                if !fields.is_empty() {
                    let mut props = Map::new();
                    let mut req = Vec::new();
                    for f in fields {
                        let fname = if !f.name.is_empty() {
                            f.name.clone()
                        } else {
                            crate::model::to_snake_case(f.effective_raw_name())
                        };
                        if fname.is_empty() {
                            continue;
                        }
                        props.insert(
                            fname.clone(),
                            Value::Object(param_to_json_schema(f, lang, depth + 1)),
                        );
                        if f.required {
                            req.push(Value::String(fname));
                        }
                    }
                    obj.insert("properties".into(), Value::Object(props));
                    if !req.is_empty() {
                        obj.insert("required".into(), Value::Array(req));
                    }
                }
            }
        }
        "map" => {
            obj.insert("type".into(), json!("object"));
            obj.insert("additionalProperties".into(), json!(true));
        }
        _ => {
            obj.insert("type".into(), json!("string"));
        }
    }

    if let Some(ev) = &p.enum_values {
        if let Some(arr) = ev.as_array() {
            if !arr.is_empty() {
                obj.insert("enum".into(), Value::Array(arr.clone()));
            }
        }
    }

    let mut desc = p.help(lang);
    if desc.trim().is_empty() {
        if let Some(ex) = &p.example {
            desc = format!("示例值: {}", crate::serialize::scalar_to_string(ex));
        }
    }
    let mut clean = clean_description(&desc, 600);
    if p.required {
        clean = format!("[必填] {clean}");
    }
    if !clean.is_empty() {
        obj.insert("description".into(), Value::String(clean));
    }

    if let Some(ex) = &p.example {
        if !ex.is_null() {
            obj.insert("examples".into(), json!([ex]));
        }
    }
    if let Some(min) = p.minimum.as_ref().and_then(parse_num) {
        obj.insert("minimum".into(), json!(min));
    }
    if let Some(max) = p.maximum.as_ref().and_then(parse_num) {
        obj.insert("maximum".into(), json!(max));
    }

    obj
}

pub fn api_to_input_schema(
    api: &ApiMeta,
    include_region_param: bool,
    lang: &str,
) -> Map<String, Value> {
    let mut root = Map::new();
    root.insert("type".into(), json!("object"));
    let mut props = Map::new();
    let mut required = Vec::new();

    for p in &api.parameters {
        let key = if !p.name.is_empty() {
            p.name.clone()
        } else {
            crate::model::to_snake_case(p.effective_raw_name())
        };
        if key.is_empty() {
            continue;
        }
        let is_region_id_param = p.effective_raw_name().eq_ignore_ascii_case("regionid") || p.name == "region_id";
        let mut pschema = param_to_json_schema(p, lang, 0);
        if include_region_param && is_region_id_param {
            if let Some(Value::String(desc)) = pschema.get("description") {
                let extra = if lang.starts_with("zh") {
                    "（可选：不填时自动使用公共参数 region 或默认地域）"
                } else {
                    " (Optional: defaults to the common region parameter or default region)"
                };
                pschema.insert("description".into(), Value::String(format!("{desc}{extra}")));
            }
        }
        props.insert(key.clone(), Value::Object(pschema));
        if p.required && !(include_region_param && is_region_id_param) {
            required.push(Value::String(key));
        }
    }

    if include_region_param && !props.contains_key("region") {
        props.insert(
            "region".into(),
            json!({
                "type": "string",
                "description": "阿里云地域 ID，例如 cn-hangzhou、cn-beijing。不填则使用环境变量 ALIBABA_CLOUD_REGION 或默认地域。"
            }),
        );
    }

    root.insert("properties".into(), Value::Object(props));
    if !required.is_empty() {
        root.insert("required".into(), Value::Array(required));
    }
    root
}

pub fn tool_name_for(product_dir: &str, api: &ApiMeta) -> String {
    let p: String = product_dir
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    let c: String = api
        .effective_cmd_name()
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' { ch } else { '_' })
        .collect::<String>()
        .replace('-', "_");
    format!("{}_{}", p.to_ascii_lowercase(), c.to_ascii_lowercase())
}

pub fn tool_description(api: &ApiMeta, lang: &str) -> String {
    let d = api.description(lang);
    let ro = is_readonly_api(api);
    let tag = if ro { "[只读]" } else { "[写操作]" };
    let name = &api.name;
    let desc = d.trim().replace('\n', " ");
    let full = format!("{tag} {name}: {desc}");
    clean_description(&full, 500)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_input_schema_nested() {
        let raw = r#"{
            "name": "CreateThing",
            "parameters": [
                {"name": "name", "raw_name": "Name", "type": "string", "required": true, "help_zh": "名称"},
                {"name": "config", "raw_name": "Config", "type": "object", "param_style": "json", "fields": [
                    {"name": "mode", "raw_name": "Mode", "type": "string", "enum": ["a", "b"], "required": true},
                    {"name": "count", "raw_name": "Count", "type": "int"}
                ]},
                {"name": "ids", "raw_name": "Ids", "type": "array", "element": {"type": "string"}}
            ]
        }"#;
        let api: ApiMeta = serde_json::from_str(raw).unwrap();
        let s = api_to_input_schema(&api, true, "zh");
        assert_eq!(s["type"], "object");
        assert_eq!(s["required"], json!(["name"]));
        let props = s["properties"].as_object().unwrap();
        assert!(props.contains_key("region"));
        assert_eq!(props["config"]["properties"]["mode"]["enum"], json!(["a", "b"]));
        assert_eq!(props["config"]["required"], json!(["mode"]));
        assert_eq!(props["ids"]["items"]["type"], "string");
        assert_eq!(tool_name_for("ecs", &api), "ecs_create_thing");
    }

    #[test]
    fn readonly_detection() {
        let retrieve: ApiMeta = serde_json::from_str(
            r#"{"name":"Retrieve","method":"POST","operation":{"api_style":"ROA","method":"POST","operation_type":"read","system_operation_type":"none"}}"#,
        )
        .unwrap();
        assert!(is_readonly_api(&retrieve));

        let write: ApiMeta = serde_json::from_str(
            r#"{"name":"Delete","method":"POST","operation":{"api_style":"RPC","method":"POST","operation_type":"write","system_operation_type":"delete"}}"#,
        )
        .unwrap();
        assert!(!is_readonly_api(&write));
    }
}