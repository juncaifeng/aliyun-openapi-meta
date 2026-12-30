use meta_core::model::GenericAuth;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::path::Path;

use crate::config::ProductRule;

fn resolve_ref<'a>(root: &'a Value, mut node: &'a Value) -> &'a Value {
    for _ in 0..8 {
        if let Some(r) = node.get("$ref").and_then(|v| v.as_str()) {
            if let Some(ptr) = r.strip_prefix("#/") {
                let mut cur = root;
                for seg in ptr.split('/') {
                    let key = seg.replace("~1", "/").replace("~0", "~");
                    cur = cur.get(&key).unwrap_or(&Value::Null);
                }
                if cur.is_null() {
                    return node;
                }
                node = cur;
                continue;
            }
        }
        break;
    }
    node
}

fn schema_type_and_children(schema: &Value, root: &Value, depth: usize) -> (String, Option<Vec<Value>>, Option<Box<Value>>) {
    if depth > 12 {
        return ("object".into(), None, None);
    }
    let s = resolve_ref(root, schema);
    let t = s.get("type").and_then(|v| v.as_str()).unwrap_or("string").to_ascii_lowercase();
    match t.as_str() {
        "integer" => ("int".into(), None, None),
        "number" => ("float".into(), None, None),
        "boolean" => ("bool".into(), None, None),
        "array" => {
            let elem = s.get("items").map(|it| {
                let mut obj = Map::new();
                obj.insert("name".into(), json!(""));
                obj.insert("raw_name".into(), json!(""));
                fill_param_common(it, root, depth + 1, &mut obj);
                Value::Object(obj)
            });
            ("array".into(), None, elem.map(Box::new))
        }
        "object" => {
            let mut fields = Vec::new();
            if let Some(props) = s.get("properties").and_then(|p| p.as_object()) {
                let req_arr: Vec<&str> = s.get("required").and_then(|r| r.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                for (k, sub) in props {
                    let sub_r = resolve_ref(root, sub);
                    let mut f = Map::new();
                    f.insert("name".into(), json!(meta_core::model::to_snake_case(k)));
                    f.insert("raw_name".into(), json!(k));
                    f.insert("required".into(), json!(req_arr.contains(&k.as_str())));
                    fill_param_common(sub_r, root, depth + 1, &mut f);
                    fields.push(Value::Object(f));
                }
            }
            ("object".into(), Some(fields), None)
        }
        _ => ("string".into(), None, None),
    }
}

fn fill_param_common(schema: &Value, root: &Value, depth: usize, obj: &mut Map<String, Value>) {
    let s = resolve_ref(root, schema);
    let (ty, fields, elem) = schema_type_and_children(schema, root, depth);
    obj.insert("type".into(), json!(ty));
    if let Some(f) = fields { obj.insert("fields".into(), Value::Array(f)); }
    if let Some(e) = elem { obj.insert("element".into(), *e); }
    if let Some(ev) = s.get("enum") { obj.insert("enum".into(), ev.clone()); }
    if let Some(d) = s.get("description").and_then(|d| d.as_str()) {
        obj.insert("help_zh".into(), json!(d));
        obj.insert("help_en".into(), json!(d));
    }
    if let Some(ex) = s.get("example") { obj.insert("example".into(), ex.clone()); }
}

fn param_to_json(p: &Value, root: &Value) -> Option<Value> {
    let p = resolve_ref(root, p);
    let raw_name = p.get("name").and_then(|n| n.as_str())?.to_string();
    let loc_raw = p.get("in").and_then(|l| l.as_str()).unwrap_or("query").to_ascii_lowercase();
    let (loc, req) = match loc_raw.as_str() {
        "path" => ("path", true),
        "query" => ("query", p.get("required").and_then(|r| r.as_bool()).unwrap_or(false)),
        "header" => ("header", p.get("required").and_then(|r| r.as_bool()).unwrap_or(false)),
        _ => return None, // cookie 等首版忽略
    };
    let mut obj = Map::new();
    obj.insert("name".into(), json!(meta_core::model::to_snake_case(&raw_name)));
    obj.insert("raw_name".into(), json!(raw_name.clone()));
    obj.insert("location".into(), json!(loc));
    obj.insert("required".into(), json!(req));
    obj.insert("options".into(), json!([format!("--{}", meta_core::model::to_kebab_case(&raw_name))]));
    if let Some(desc) = p.get("description").and_then(|d| d.as_str()) {
        obj.insert("help_zh".into(), json!(desc));
        obj.insert("help_en".into(), json!(desc));
    }
    if let Some(sc) = p.get("schema") {
        fill_param_common(sc, root, 0, &mut obj);
    } else {
        obj.insert("type".into(), json!("string"));
    }
    Some(Value::Object(obj))
}

fn sanitize_ident(s: &str) -> String {
    let mut out: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' }).collect();
    if out.is_empty() || out.chars().next().unwrap().is_ascii_digit() {
        out = format!("Api_{out}");
    }
    out
}

fn default_op_name(method: &str, path: &str) -> String {
    let mut name = method.to_string();
    for seg in path.split('/') {
        let clean: String = seg.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if !clean.is_empty() {
            let mut ch = clean.chars();
            if let Some(f) = ch.next() {
                name.push_str(&f.to_ascii_uppercase().to_string());
                name.push_str(ch.as_str());
            }
        }
    }
    name
}

pub fn import_openapi_document(
    doc_text: &str,
    product_key_input: &str,
    version_input: Option<&str>,
    base_url_override: Option<&str>,
    auth: Option<GenericAuth>,
    meta_root: &Path,
    selected: Option<Vec<(String, String)>>,
) -> Result<(ProductRule, usize, Vec<String>, String), String> {
    let product_key: String = product_key_input
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let product_key = product_key.trim_matches('-').to_string();
    if product_key.is_empty() || product_key.len() > 64 {
        return Err("产品标识（product_key）不能为空且长度需 <= 64".to_string());
    }

    let doc: Value = serde_yaml::from_str(doc_text).map_err(|e| format!("OpenAPI 文档解析失败（支持 JSON 或 YAML）: {e}"))?;
    let paths = doc.get("paths").and_then(|p| p.as_object()).ok_or_else(|| "文档中未找到 OpenAPI paths 对象（请确认是 OpenAPI 3.x 文档）".to_string())?;

    // 计算 base_url
    let server_url = doc.get("servers").and_then(|s| s.as_array()).and_then(|arr| arr.first()).and_then(|s| s.get("url")).and_then(|u| u.as_str()).unwrap_or("");
    let raw_base = base_url_override.map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or(server_url);
    let base_url = raw_base.trim_end_matches('/').to_string();
    if !(base_url.starts_with("https://") || base_url.starts_with("http://")) {
        return Err(format!("必须提供有效的 base_url（文档 servers 未提供有效 URL，请在导入参数中显式填写 http(s):// 地址，当前解析为 '{raw_base}'）"));
    }

    let ver_raw = version_input
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| doc.get("info").and_then(|i| i.get("version")).and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "1.0.0".to_string());
    let version: String = ver_raw.chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' }).collect();

    let out_dir = meta_root.join("canonical").join(&product_key).join(&version);
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建元数据目录失败: {e}"))?;

    // 读取已有 version.json（支持重复导入合并）
    let version_json_path = out_dir.join("version.json");
    let mut version_doc: Value = if version_json_path.is_file() {
        std::fs::read_to_string(&version_json_path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };
    if version_doc.get("apis").is_none() {
        version_doc["apis"] = json!({});
    }
    version_doc["version"] = json!(version);
    version_doc["style"] = json!("restful");
    if version_doc.get("endpoints").is_none() {
        version_doc["endpoints"] = json!([]);
    }

    // selected: (key, 目标 action 名)
    if let Some(sel) = &selected {
        let mut names_check: BTreeSet<String> = BTreeSet::new();
        for (_, nm) in sel {
            if nm.is_empty() || !nm.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false) || !nm.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err(format!("接口名称 '{nm}' 格式不合法（须以字母开头，仅含字母/数字/下划线）"));
            }
            if !names_check.insert(nm.clone()) {
                return Err(format!("接口名称 '{nm}' 与其他选中项重名，请修改后再导入"));
            }
        }
    }

    let mut imported_count = 0usize;
    let mut imported_names: Vec<String> = Vec::new();
    let mut warnings = Vec::new();
    let mut used_names: BTreeSet<String> = BTreeSet::new();
    let methods = ["get", "post", "put", "delete", "patch", "head", "options"];

    for (path, path_item) in paths {
        let path_item_r = resolve_ref(&doc, path_item);
        for m in &methods {
            let Some(op_val) = path_item_r.get(*m) else { continue };
            let op = resolve_ref(&doc, op_val);
            if !op.is_object() { continue; }
            let op_key = format!("{} {}", m.to_ascii_uppercase(), path);
            let selected_name_for_key = selected.as_ref().and_then(|sel| sel.iter().find(|(k, _)| k == &op_key)).map(|(_, n)| n.clone());
            if selected.is_some() && selected_name_for_key.is_none() {
                continue;
            }

            let mut op_name = selected_name_for_key.or_else(|| op.get("operationId").and_then(|v| v.as_str()).map(sanitize_ident).filter(|s| !s.is_empty()))
                .unwrap_or_else(|| default_op_name(&m.to_ascii_uppercase(), path));
            let base_name = op_name.clone();
            let mut seq = 2;
            while used_names.contains(&op_name) {
                op_name = format!("{base_name}_{seq}");
                seq += 1;
            }
            used_names.insert(op_name.clone());

            let cmd_name = meta_core::model::to_kebab_case(&op_name);
            let desc_zh = op.get("summary").and_then(|s| s.as_str())
                .or_else(|| op.get("description").and_then(|s| s.as_str()))
                .unwrap_or("");
            let desc_short: String = desc_zh.chars().take(300).collect();
            let desc_final = if desc_short.is_empty() { format!("{} {}", m.to_ascii_uppercase(), path) } else { desc_short };

            // 合并 parameters（path 级 + op 级）
            let mut merged_params: Vec<(String, Value)> = Vec::new();
            let mut add_params = |arr_opt: Option<&Value>| {
                if let Some(arr) = arr_opt.and_then(|a| a.as_array()) {
                    for item in arr {
                        let ir = resolve_ref(&doc, item);
                        if let Some(pj) = param_to_json(ir, &doc) {
                            let key = format!("{}:{}", pj.get("location").and_then(|v| v.as_str()).unwrap_or(""), pj.get("raw_name").and_then(|v| v.as_str()).unwrap_or(""));
                            if let Some(pos) = merged_params.iter().position(|(k, _)| k == &key) {
                                merged_params[pos] = (key, pj);
                            } else {
                                merged_params.push((key, pj));
                            }
                        }
                    }
                }
            };
            add_params(path_item_r.get("parameters"));
            add_params(op.get("parameters"));

            // requestBody -> body 参数（JSON 属性平铺为 location=body，直接合并成 JSON body；非标量整体用 direct_body）
            if let Some(rb_val) = op.get("requestBody") {
                let rb = resolve_ref(&doc, rb_val);
                let rb_req = rb.get("required").and_then(|r| r.as_bool()).unwrap_or(false);
                if let Some(content) = rb.get("content").and_then(|c| c.as_object()) {
                    let media = content.get("application/json")
                        .or_else(|| content.iter().find(|(k, _)| k.contains("json")).map(|(_, v)| v));
                    if let Some(media_obj) = media {
                        if let Some(schema) = media_obj.get("schema") {
                            let sr = resolve_ref(&doc, schema);
                            let st = sr.get("type").and_then(|t| t.as_str()).unwrap_or("");
                            if st == "object" && sr.get("properties").and_then(|p| p.as_object()).map(|p| !p.is_empty()).unwrap_or(false) {
                                let req_props: Vec<&str> = sr.get("required").and_then(|r| r.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                                for (pk, pv) in sr.get("properties").and_then(|p| p.as_object()).unwrap() {
                                    let mut obj = Map::new();
                                    obj.insert("name".into(), json!(meta_core::model::to_snake_case(pk)));
                                    obj.insert("raw_name".into(), json!(pk));
                                    obj.insert("location".into(), json!("body"));
                                    obj.insert("param_style".into(), json!("json"));
                                    obj.insert("required".into(), json!(req_props.contains(&pk.as_str())));
                                    fill_param_common(pv, &doc, 0, &mut obj);
                                    merged_params.push((format!("body:{pk}"), Value::Object(obj)));
                                }
                            } else {
                                let mut obj = Map::new();
                                obj.insert("name".into(), json!("body"));
                                obj.insert("raw_name".into(), json!("body"));
                                obj.insert("location".into(), json!("body"));
                                obj.insert("param_style".into(), json!("json"));
                                obj.insert("direct_body".into(), json!(true));
                                obj.insert("required".into(), json!(rb_req));
                                fill_param_common(sr, &doc, 0, &mut obj);
                                merged_params.push(("body:__direct__".into(), Value::Object(obj)));
                            }
                        }
                    } else if content.keys().any(|k| k.contains("form-data") || k.contains("octet-stream")) {
                        warnings.push(format!("{} 包含 multipart/二进制上传 body，已跳过文件上传参数", op_name));
                    }
                }
            }

            let parameters: Vec<Value> = merged_params.into_iter().map(|(_, v)| v).collect();
            let api_json = json!({
                "name": op_name,
                "product_code": product_key,
                "cmd_name": cmd_name,
                "cmd_full_name": format!("{} {}", product_key, cmd_name),
                "description_zh": desc_final,
                "description_en": desc_final,
                "deprecated": op.get("deprecated").and_then(|d| d.as_bool()).unwrap_or(false),
                "method": m.to_ascii_uppercase(),
                "protocol": "HTTPS",
                "pathPattern": path,
                "operation": {
                    "action": op_name,
                    "api_style": "ROA",
                    "api_version": version,
                    "method": m.to_ascii_uppercase(),
                    "url": path,
                    "protocol": "HTTPS",
                    "req_body_type": "json"
                },
                "parameters": parameters,
            });

            let file_path = out_dir.join(format!("{op_name}.json"));
            let txt = serde_json::to_string_pretty(&api_json).map_err(|e| e.to_string())?;
            std::fs::write(&file_path, txt).map_err(|e| format!("写入接口文件失败 {}: {e}", file_path.display()))?;

            imported_names.push(op_name.clone());
            version_doc["apis"][&op_name] = json!({
                "cmd_name": cmd_name,
                "description_zh": desc_final,
                "description_en": desc_final,
                "deprecated": api_json.get("deprecated").cloned().unwrap_or(json!(false)),
            });
            imported_count += 1;
        }
    }

    if imported_count == 0 {
        return Err("文档中未解析到任何 HTTP 接口（paths 为空或全部无法识别）".to_string());
    }

    let vtxt = serde_json::to_string_pretty(&version_doc).map_err(|e| e.to_string())?;
    std::fs::write(&version_json_path, vtxt).map_err(|e| format!("写入 version.json 失败: {e}"))?;

    let apis_for_rule = if selected.is_some() { imported_names } else { vec!["*".to_string()] };
    let rule = ProductRule {
        product: product_key,
        version: Some(version),
        apis: apis_for_rule,
        exclude: vec![],
        base_url: Some(base_url),
        auth,
        locked: false,
        unlocked_apis: None,
    };
    Ok((rule, imported_count, warnings, out_dir.to_string_lossy().to_string()))
}

/// 只解析不落盘：供前端「第 1 步解析预览」展示操作列表、方法与磁盘重名状态
pub fn preview_openapi(
    doc_text: &str,
    product_key_input: &str,
    version_input: Option<&str>,
    base_url_override: Option<&str>,
    meta_root: &Path,
) -> Result<Value, String> {
    let doc: Value = serde_yaml::from_str(doc_text).map_err(|e| format!("OpenAPI 文档解析失败: {e}"))?;
    let paths = doc.get("paths").and_then(|p| p.as_object()).ok_or_else(|| "未找到 OpenAPI paths 对象".to_string())?;
    let server_url = doc.get("servers").and_then(|s| s.as_array()).and_then(|a| a.first()).and_then(|s| s.get("url")).and_then(|u| u.as_str()).unwrap_or("");
    let raw_base = base_url_override.map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or(server_url);
    let base_url = raw_base.trim_end_matches('/').to_string();
    let ver_raw = version_input.map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| s.to_string())
        .or_else(|| doc.get("info").and_then(|i| i.get("version")).and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "1.0.0".to_string());
    let version: String = ver_raw.chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' }).collect();
    let pk: String = product_key_input.trim().to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    let out_dir = meta_root.join("canonical").join(&pk).join(&version);

    let title = doc.get("info").and_then(|i| i.get("title")).and_then(|t| t.as_str()).unwrap_or("");
    let methods = ["get", "post", "put", "delete", "patch", "head", "options"];
    let mut ops = Vec::new();
    for (path, path_item) in paths {
        let pir = resolve_ref(&doc, path_item);
        for m in &methods {
            let Some(op_val) = pir.get(*m) else { continue };
            let op = resolve_ref(&doc, op_val);
            if !op.is_object() { continue; }
            let key = format!("{} {}", m.to_ascii_uppercase(), path);
            let action = op.get("operationId").and_then(|v| v.as_str()).map(sanitize_ident).filter(|s| !s.is_empty())
                .unwrap_or_else(|| default_op_name(&m.to_ascii_uppercase(), path));
            let desc = op.get("summary").and_then(|s| s.as_str()).unwrap_or("");
            let param_count = op.get("parameters").and_then(|p| p.as_array()).map(|a| a.len()).unwrap_or(0);
            let is_read_only = matches!(*m, "get" | "head");
            ops.push(json!({
                "key": key,
                "method": m.to_ascii_uppercase(),
                "path": path,
                "action": action,
                "description": desc,
                "param_count": param_count,
                "is_read_only": is_read_only,
                "exists_on_disk": out_dir.join(format!("{action}.json")).is_file(),
            }));
        }
    }
    Ok(json!({
        "title": title,
        "version": version,
        "base_url": base_url,
        "product_key": pk,
        "operations": ops,
    }))
}
