use crate::error::{Error, Result};
use crate::model::{ApiMeta, ParamMeta};
use crate::sign::percent_encode;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BodyKind {
    None,
    Form,
    Json,
}

#[derive(Debug, Clone)]
pub struct RequestSpec {
    pub method: String,
    pub uri_path: String,
    pub query: Vec<(String, String)>,
    pub headers: Vec<(String, String)>,
    pub form: Vec<(String, String)>,
    pub json_body: Option<Vec<u8>>,
    pub direct_body: Option<Vec<u8>>,
    pub body_kind: BodyKind,
    pub content_type: Option<String>,
    pub host_params: Vec<(String, String)>,
}

impl RequestSpec {
    pub fn http_body(&self) -> (Option<Vec<u8>>, Option<String>) {
        if let Some(b) = &self.direct_body {
            let ct = self
                .content_type
                .clone()
                .unwrap_or_else(|| "application/json; charset=utf-8".to_string());
            return (Some(b.clone()), Some(ct));
        }
        if let Some(b) = &self.json_body {
            let ct = self
                .content_type
                .clone()
                .unwrap_or_else(|| "application/json; charset=utf-8".to_string());
            return (Some(b.clone()), Some(ct));
        }
        if self.body_kind == BodyKind::Form && !self.form.is_empty() {
            let encoded = self
                .form
                .iter()
                .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
                .collect::<Vec<_>>()
                .join("&");
            let ct = self
                .content_type
                .clone()
                .filter(|s| s.contains("form"))
                .unwrap_or_else(|| "application/x-www-form-urlencoded".to_string());
            return (Some(encoded.into_bytes()), Some(ct));
        }
        (None, None)
    }
}

pub fn scalar_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "true".into() } else { "false".into() },
        Value::Number(n) => n.to_string(),
        Value::Null => String::new(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn compact_json_string(v: &Value) -> String {
    if let Value::String(s) = v {
        if let Ok(parsed) = serde_json::from_str::<Value>(s) {
            if parsed.is_object() || parsed.is_array() {
                return serde_json::to_string(&parsed).unwrap_or_else(|_| s.clone());
            }
        }
        return s.clone();
    }
    serde_json::to_string(v).unwrap_or_default()
}

pub fn coerce_structured(p: &ParamMeta, v: &Value) -> Value {
    if let Value::String(s) = v {
        let t = p.type_lower();
        let is_complex = matches!(t.as_str(), "array" | "object" | "map" | "list")
            || p.param_style.as_deref() == Some("json")
            || p.direct_body;
        if is_complex {
            if let Ok(parsed) = serde_json::from_str::<Value>(s.trim()) {
                return parsed;
            }
        }
    }
    v.clone()
}

pub fn normalize_fields(p: &ParamMeta, val: &Value) -> Value {
    match val {
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if v.is_null() {
                    continue;
                }
                if let Some(fields) = &p.fields {
                    if let Some(f) = fields
                        .iter()
                        .find(|f| f.name == *k || f.effective_raw_name() == k)
                    {
                        let target_key = f.effective_raw_name().to_string();
                        out.insert(target_key, normalize_fields(f, v));
                        continue;
                    }
                }
                out.insert(k.clone(), v.clone());
            }
            Value::Object(out)
        }
        Value::Array(arr) => {
            if let Some(elem) = &p.element {
                Value::Array(arr.iter().map(|item| normalize_fields(elem, item)).collect())
            } else {
                val.clone()
            }
        }
        _ => val.clone(),
    }
}

fn flatten_repeat(prefix: &str, val: &Value, out: &mut Vec<(String, String)>) {
    match val {
        Value::Array(arr) => {
            for (i, item) in arr.iter().enumerate() {
                if item.is_null() {
                    continue;
                }
                flatten_repeat(&format!("{}.{}", prefix, i + 1), item, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if v.is_null() {
                    continue;
                }
                flatten_repeat(&format!("{}.{}", prefix, k), v, out);
            }
        }
        other => {
            out.push((prefix.to_string(), scalar_to_string(other)));
        }
    }
}

fn emit_flat(target: &mut Vec<(String, String)>, p: &ParamMeta, raw_value: &Value) {
    let key = p.effective_raw_name().to_string();
    let coerced = coerce_structured(p, raw_value);
    let normalized = normalize_fields(p, &coerced);
    let style = p.param_style.as_deref().unwrap_or("");

    if normalized.is_null() {
        return;
    }

    match style {
        "simple" | "spaceDelimited" | "pipeDelimited" => {
            let sep = match style {
                "simple" => ",",
                "spaceDelimited" => " ",
                _ => "|",
            };
            if let Value::Array(arr) = &normalized {
                let s = arr.iter().map(scalar_to_string).collect::<Vec<_>>().join(sep);
                target.push((key, s));
            } else {
                target.push((key, scalar_to_string(&normalized)));
            }
            return;
        }
        "json" => {
            target.push((key, compact_json_string(&normalized)));
            return;
        }
        _ => {}
    }

    match &normalized {
        Value::Array(_) | Value::Object(_) => {
            flatten_repeat(&key, &normalized, target);
        }
        Value::String(s)
            if p.type_lower() == "array" && s.contains(',') && !s.trim().starts_with('[') =>
        {
            let arr: Vec<Value> = s
                .split(',')
                .map(|x| x.trim())
                .filter(|x| !x.is_empty())
                .map(|x| Value::String(x.to_string()))
                .collect();
            flatten_repeat(&key, &Value::Array(arr), target);
        }
        other => {
            target.push((key, scalar_to_string(other)));
        }
    }
}

pub fn lookup_value<'a>(params: &'a Map<String, Value>, p: &ParamMeta) -> Option<&'a Value> {
    if !p.name.is_empty() {
        if let Some(v) = params.get(&p.name) {
            return Some(v);
        }
        let kebab = p.name.replace('_', "-");
        if kebab != p.name {
            if let Some(v) = params.get(&kebab) {
                return Some(v);
            }
        }
    }
    let raw = p.effective_raw_name();
    if !raw.is_empty() {
        if let Some(v) = params.get(raw) {
            return Some(v);
        }
    }
    for opt in &p.options {
        let flag = opt.trim_start_matches('-');
        if !flag.is_empty() {
            if let Some(v) = params.get(flag) {
                return Some(v);
            }
        }
    }
    None
}

fn replace_path_params(template: &str, path_vars: &[(String, String)]) -> Result<String> {
    let mut result = String::new();
    let chars: Vec<char> = template.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let open = chars[i];
        let close = match open {
            '{' => '}',
            '[' => ']',
            _ => {
                result.push(open);
                i += 1;
                continue;
            }
        };
        let mut end = i + 1;
        while end < chars.len() && chars[end] != close && chars[end] != open {
            end += 1;
        }
        if end < chars.len() && chars[end] == close {
            let key: String = chars[i + 1..end].iter().collect();
            let found = path_vars
                .iter()
                .find(|(k, _)| k == &key)
                .or_else(|| path_vars.iter().find(|(k, _)| k.eq_ignore_ascii_case(&key)));
            match found {
                Some((_, v)) => result.push_str(&percent_encode(v)),
                None => {
                    return Err(Error::msg(format!(
                        "缺少路径参数 '{key}'（URL 模板: {template}），请传入对应参数"
                    )));
                }
            }
            i = end + 1;
        } else {
            result.push(open);
            i += 1;
        }
    }
    Ok(result)
}

pub fn build_request_spec(api: &ApiMeta, params: &Map<String, Value>) -> Result<RequestSpec> {
    let is_roa = api.is_roa();
    let op = &api.operation;

    let use_json_body = if op
        .req_body_type
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("json"))
        == Some(true)
    {
        true
    } else if op
        .req_body_type
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("formData") || s.eq_ignore_ascii_case("form"))
        == Some(true)
    {
        false
    } else if let Some(ct) = &op.content_type {
        if ct.to_ascii_lowercase().contains("json") {
            true
        } else if ct.to_ascii_lowercase().contains("x-www-form-urlencoded") {
            false
        } else {
            is_roa
        }
    } else {
        is_roa
    };

    let body_kind = if use_json_body { BodyKind::Json } else { BodyKind::Form };
    let mut spec = RequestSpec {
        method: api.effective_method(),
        uri_path: String::new(),
        query: Vec::new(),
        headers: Vec::new(),
        form: Vec::new(),
        json_body: None,
        direct_body: None,
        body_kind,
        content_type: None,
        host_params: Vec::new(),
    };

    let mut path_vars: Vec<(String, String)> = Vec::new();
    let mut json_map: BTreeMap<String, Value> = BTreeMap::new();
    let mut json_map_order: Vec<String> = Vec::new();

    for p in &api.parameters {
        let val = match lookup_value(params, p) {
            Some(v) if !v.is_null() => v.clone(),
            _ => match &p.value {
                Some(fixed) if !fixed.is_null() => fixed.clone(),
                _ if p.required => {
                    let flag = p
                        .options
                        .first()
                        .cloned()
                        .unwrap_or_else(|| format!("--{}", p.name.replace('_', "-")));
                    let hint = {
                        let h = p.help("zh");
                        if h.is_empty() {
                            String::new()
                        } else {
                            let short: String = h.chars().take(100).collect();
                            format!(" — {}", short.replace('\n', " "))
                        }
                    };
                    return Err(Error::msg(format!(
                        "缺少必填参数 '{flag}'（参数名 {}，API 字段 {}）{hint}",
                        p.name,
                        p.effective_raw_name()
                    )));
                }
                _ => continue,
            },
        };

        if p.direct_body {
            let cv = coerce_structured(p, &val);
            spec.direct_body = Some(serde_json::to_vec(&cv)?);
            spec.content_type = Some(
                op.content_type
                    .clone()
                    .unwrap_or_else(|| "application/json; charset=utf-8".to_string()),
            );
            continue;
        }

        let loc = p
            .location
            .as_deref()
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_else(|| {
                if p.param_style.is_some() {
                    "body".to_string()
                } else {
                    "query".to_string()
                }
            });

        match loc.as_str() {
            "path" => {
                let s = scalar_to_string(&val);
                let raw = p.effective_raw_name().to_string();
                path_vars.push((raw.clone(), s.clone()));
                if !p.name.is_empty() && p.name != raw {
                    path_vars.push((p.name.clone(), s));
                }
            }
            "header" => {
                spec.headers
                    .push((p.effective_raw_name().to_string(), scalar_to_string(&val)));
            }
            "host" => {
                spec.host_params
                    .push((p.effective_raw_name().to_string(), scalar_to_string(&val)));
            }
            "query" => {
                emit_flat(&mut spec.query, p, &val);
            }
            "body" | "formdata" | "form" => {
                if use_json_body {
                    let cv = coerce_structured(p, &val);
                    let k = p.effective_raw_name().to_string();
                    if !json_map.contains_key(&k) {
                        json_map_order.push(k.clone());
                    }
                    json_map.insert(k, cv);
                } else {
                    emit_flat(&mut spec.form, p, &val);
                }
            }
            _ => {
                emit_flat(&mut spec.query, p, &val);
            }
        }
    }

    if use_json_body && spec.direct_body.is_none() && !json_map_order.is_empty() {
        let mut m = Map::new();
        for k in &json_map_order {
            if let Some(v) = json_map.get(k) {
                m.insert(k.clone(), v.clone());
            }
        }
        spec.json_body = Some(serde_json::to_vec(&Value::Object(m))?);
    }

    let raw_template = op
        .url
        .as_deref()
        .filter(|s| !s.is_empty())
        .or(api.path_pattern.as_deref().filter(|s| !s.is_empty()))
        .unwrap_or("");

    let encoded_path = if raw_template.is_empty() {
        "/".to_string()
    } else {
        let replaced = replace_path_params(raw_template, &path_vars)?;
        if replaced.starts_with('/') {
            replaced
        } else {
            format!("/{replaced}")
        }
    };
    spec.uri_path = encoded_path;

    Ok(spec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rpc_repeat_list_array_and_object() {
        let raw = r#"{
            "name": "RunInstances",
            "operation": {"api_style": "RPC", "method": "POST", "action": "RunInstances"},
            "parameters": [
                {"name": "security_group_ids", "raw_name": "SecurityGroupIds", "type": "array", "location": "query", "param_style": "repeatList", "required": true},
                {"name": "data_disk", "raw_name": "DataDisk", "type": "array", "location": "query", "param_style": "repeatList",
                 "element": {"type": "object", "fields": [
                    {"name": "size", "raw_name": "Size", "type": "int"},
                    {"name": "category", "raw_name": "Category", "type": "string"}
                 ]}}
            ]
        }"#;
        let api: ApiMeta = serde_json::from_str(raw).unwrap();
        let mut params = Map::new();
        params.insert("security_group_ids".into(), json!("sg-1,sg-2"));
        params.insert(
            "data_disk".into(),
            json!([{"size": 100, "category": "cloud_essd"}, {"Size": 50}]),
        );
        let spec = build_request_spec(&api, &params).unwrap();
        assert!(spec.query.contains(&("SecurityGroupIds.1".into(), "sg-1".into())));
        assert!(spec.query.contains(&("SecurityGroupIds.2".into(), "sg-2".into())));
        assert!(spec.query.contains(&("DataDisk.1.Size".into(), "100".into())));
        assert!(spec.query.contains(&("DataDisk.1.Category".into(), "cloud_essd".into())));
        assert!(spec.query.contains(&("DataDisk.2.Size".into(), "50".into())));
    }

    #[test]
    fn roa_path_form_and_json() {
        let raw = r#"{
            "name": "AddFile",
            "pathPattern": "/[WorkspaceId]/datacenter/file",
            "operation": {"api_style": "ROA", "method": "PUT", "url": "/{WorkspaceId}/datacenter/file", "req_body_type": "formData", "content_type": "application/x-www-form-urlencoded"},
            "parameters": [
                {"name": "workspace_id", "raw_name": "WorkspaceId", "type": "string", "location": "path", "required": true},
                {"name": "file_name", "raw_name": "FileName", "type": "string", "location": "formData", "required": true}
            ]
        }"#;
        let api: ApiMeta = serde_json::from_str(raw).unwrap();
        let mut params = Map::new();
        params.insert("workspace_id".into(), json!("ws 123"));
        params.insert("file_name".into(), json!("a.txt"));
        let spec = build_request_spec(&api, &params).unwrap();
        assert_eq!(spec.uri_path, "/ws%20123/datacenter/file");
        assert_eq!(spec.body_kind, BodyKind::Form);
        assert!(spec.form.contains(&("FileName".into(), "a.txt".into())));

        let raw2 = r#"{
            "name": "Retrieve",
            "operation": {"api_style": "ROA", "method": "POST", "url": "/{WorkspaceId}/index/retrieve", "req_body_type": "json"},
            "parameters": [
                {"name": "workspace_id", "raw_name": "WorkspaceId", "location": "path", "required": true},
                {"name": "query", "raw_name": "Query", "location": "body", "required": true},
                {"name": "top_k", "raw_name": "TopK", "type": "int", "location": "body"}
            ]
        }"#;
        let api2: ApiMeta = serde_json::from_str(raw2).unwrap();
        let mut p2 = Map::new();
        p2.insert("workspace_id".into(), json!("abc"));
        p2.insert("query".into(), json!("hello"));
        p2.insert("top_k".into(), json!(5));
        let s2 = build_request_spec(&api2, &p2).unwrap();
        assert_eq!(s2.uri_path, "/abc/index/retrieve");
        let b: Value = serde_json::from_slice(&s2.json_body.unwrap()).unwrap();
        assert_eq!(b["Query"], json!("hello"));
        assert_eq!(b["TopK"], json!(5));
    }

    #[test]
    fn direct_body_not_wrapped() {
        let raw = r#"{
            "name": "Invoke",
            "operation": {"api_style": "ROA", "method": "POST", "url": "/invoke", "content_type": "application/json"},
            "parameters": [
                {"name": "body", "raw_name": "body", "type": "map", "location": "body", "direct_body": true, "param_style": "json"}
            ]
        }"#;
        let api: ApiMeta = serde_json::from_str(raw).unwrap();
        let mut p = Map::new();
        p.insert("body".into(), json!({"a": 1}));
        let s = build_request_spec(&api, &p).unwrap();
        let v: Value = serde_json::from_slice(&s.direct_body.unwrap()).unwrap();
        assert_eq!(v, json!({"a": 1}));
    }

    #[test]
    fn missing_required_error() {
        let raw = r#"{
            "name": "Foo",
            "operation": {"api_style": "RPC"},
            "parameters": [{"name": "instance_id", "raw_name": "InstanceId", "required": true, "options": ["--instance-id"]}]
        }"#;
        let api: ApiMeta = serde_json::from_str(raw).unwrap();
        let err = build_request_spec(&api, &Map::new()).unwrap_err();
        assert!(err.to_string().contains("--instance-id"));
    }
}