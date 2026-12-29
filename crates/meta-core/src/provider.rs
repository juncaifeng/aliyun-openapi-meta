use crate::bundle::BundlePayload;
use crate::endpoint::EndpointContext;
use crate::error::{Error, Result};
use crate::model::{ApiMeta, ApiBrief, ProductSummary, ProductsFile, VersionMeta};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
pub struct ProductInfo {
    pub dir: String,
    pub code: String,
    pub name_zh: Option<String>,
    pub name_en: Option<String>,
    pub api_style: String,
    pub default_version: Option<String>,
    pub versions: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ApiListItem {
    pub name: String,
    pub cmd_name: String,
    pub description_zh: Option<String>,
    pub description_en: Option<String>,
    pub deprecated: bool,
    pub importance_score: f64,
}

#[derive(Debug, Clone)]
pub struct ResolvedVersion {
    pub dir: String,
    pub version: String,
    pub endpoint_ctx: Arc<EndpointContext>,
}

#[derive(Debug, Clone)]
pub struct ApiTarget {
    pub dir: String,
    pub product_code: String,
    pub version: String,
    pub api: Arc<ApiMeta>,
    pub endpoint_ctx: Arc<EndpointContext>,
}

pub struct DirInner {
    root: PathBuf,
    summaries: Vec<ProductSummary>,
    version_cache: Mutex<HashMap<String, Arc<VersionMeta>>>,
    api_cache: Mutex<HashMap<String, Arc<ApiMeta>>>,
    search_index: Mutex<Option<Vec<crate::search::SearchCandidate>>>,
}

pub struct BundleIndex {
    payload: BundlePayload,
}

#[derive(Clone)]
pub enum MetaStore {
    Dir(Arc<DirInner>),
    Bundle(Arc<BundleIndex>),
}

impl MetaStore {
    pub fn from_dir(root: impl AsRef<Path>) -> Result<Self> {
        let root = root.as_ref().to_path_buf();
        let canonical = root.join("canonical");
        if !canonical.is_dir() {
            return Err(Error::msg(format!(
                "元数据目录 '{}' 下不存在 canonical/ 目录，请传入包含 canonical 的仓库根目录",
                root.display()
            )));
        }
        let products_path = root.join("metadatas").join("products.json");
        let summaries = if products_path.is_file() {
            let text = std::fs::read_to_string(&products_path)?;
            let pf: ProductsFile = serde_json::from_str(&text)?;
            pf.products
        } else {
            Vec::new()
        };
        Ok(Self::Dir(Arc::new(DirInner {
            root,
            summaries,
            version_cache: Mutex::new(HashMap::new()),
            api_cache: Mutex::new(HashMap::new()),
            search_index: Mutex::new(None),
        })))
    }

    pub fn from_bundle(payload: BundlePayload) -> Self {
        Self::Bundle(Arc::new(BundleIndex { payload }))
    }

    pub fn list_products(&self) -> Result<Vec<ProductInfo>> {
        match self {
            MetaStore::Dir(inner) => {
                let mut out: Vec<ProductInfo> = inner
                    .summaries
                    .iter()
                    .map(|s| ProductInfo {
                        dir: s.dir_name(),
                        code: s.code.clone(),
                        name_zh: s.name.zh.clone(),
                        name_en: s.name.en.clone(),
                        api_style: s.api_style_lower(),
                        default_version: s.default_version().map(|s| s.to_string()),
                        versions: s.versions.clone(),
                    })
                    .collect();
                // 若 products.json 缺失，从 canonical 目录扫描补齐
                if out.is_empty() {
                    let mut entries: Vec<_> = std::fs::read_dir(inner.root.join("canonical"))?
                        .filter_map(|e| e.ok())
                        .collect();
                    entries.sort_by_key(|e| e.file_name());
                    for e in entries {
                        if e.path().is_dir() {
                            let dir = e.file_name().to_string_lossy().to_string();
                            let versions = self.list_version_dirs_raw(&dir);
                            out.push(ProductInfo {
                                dir: dir.clone(),
                                code: dir,
                                name_zh: None,
                                name_en: None,
                                api_style: "rpc".into(),
                                default_version: versions.first().cloned(),
                                versions,
                            });
                        }
                    }
                }
                // 合并扫描 canonical/ 下未登记在 products.json 里的自定义产品目录
                if let Ok(rd) = std::fs::read_dir(inner.root.join("canonical")) {
                    for e in rd.filter_map(|x| x.ok()) {
                        if !e.path().is_dir() { continue; }
                        let dir = e.file_name().to_string_lossy().to_string();
                        if out.iter().any(|x: &ProductInfo| x.dir.eq_ignore_ascii_case(&dir)) {
                            continue;
                        }
                        let mut versions = self.list_version_dirs_raw(&dir);
                        versions.reverse(); // 字典序最新的版本放前面
                        let default_version = versions.first().cloned();
                        out.push(ProductInfo {
                            dir: dir.clone(),
                            code: dir,
                            name_zh: None,
                            name_en: None,
                            api_style: "rpc".into(),
                            default_version,
                            versions,
                        });
                    }
                }
                Ok(out)
            }
            MetaStore::Bundle(b) => Ok(b
                .payload
                .products
                .iter()
                .map(|p| ProductInfo {
                    dir: p.dir.clone(),
                    code: p.code.clone(),
                    name_zh: p.name_zh.clone(),
                    name_en: p.name_en.clone(),
                    api_style: p.api_style.clone(),
                    default_version: Some(p.default_version.clone()),
                    versions: p.versions.iter().map(|v| v.version.clone()).collect(),
                })
                .collect()),
        }
    }

    fn list_version_dirs_raw(&self, dir: &str) -> Vec<String> {
        if let MetaStore::Dir(inner) = self {
            if let Ok(rd) = std::fs::read_dir(inner.root.join("canonical").join(dir)) {
                let mut vs: Vec<String> = rd
                    .filter_map(|e| e.ok())
                    .filter(|e| e.path().is_dir())
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .collect();
                vs.sort();
                return vs;
            }
        }
        Vec::new()
    }

    pub fn resolve_summary_public(&self, key: &str) -> Result<(String, Option<ProductSummary>)> {
        self.resolve_summary(key)
    }

    fn resolve_summary(&self, key: &str) -> Result<(String, Option<ProductSummary>)> {
        match self {
            MetaStore::Dir(inner) => {
                let kl = key.to_ascii_lowercase();
                // 1. 精确目录名（code.to_lowercase()）
                for s in &inner.summaries {
                    if s.dir_name() == kl {
                        return Ok((s.dir_name(), Some(s.clone())));
                    }
                }
                // 2. code 忽略大小写
                for s in &inner.summaries {
                    if s.code.eq_ignore_ascii_case(key) {
                        return Ok((s.dir_name(), Some(s.clone())));
                    }
                }
                // 3. location_service_code
                for s in &inner.summaries {
                    if s.location_service_code
                        .as_deref()
                        .map(|l| l.eq_ignore_ascii_case(key))
                        .unwrap_or(false)
                    {
                        return Ok((s.dir_name(), Some(s.clone())));
                    }
                }
                // 4. 磁盘目录直接存在（可能未列入 products.json）
                let p = inner.root.join("canonical").join(&kl);
                if p.is_dir() {
                    return Ok((kl, None));
                }
                Err(Error::msg(format!(
                    "未找到产品 '{key}'（既不是产品目录名/code，也不是 location_service_code）"
                )))
            }
            MetaStore::Bundle(b) => {
                let kl = key.to_ascii_lowercase();
                for p in &b.payload.products {
                    if p.dir.to_ascii_lowercase() == kl
                        || p.code.eq_ignore_ascii_case(key)
                        || p.code.to_ascii_lowercase() == kl
                    {
                        return Ok((p.dir.clone(), None));
                    }
                }
                Err(Error::msg(format!(
                    "当前打包产物中不包含产品 '{key}'，请确认打包时的白名单"
                )))
            }
        }
    }

    pub fn default_version(&self, dir: &str, summary: Option<&ProductSummary>) -> Result<String> {
        match self {
            MetaStore::Dir(inner) => {
                if let Some(s) = summary {
                    if let Some(dv) = s.default_version() {
                        return Ok(dv.to_string());
                    }
                }
                if let Some(s) = inner.summaries.iter().find(|s| s.dir_name() == dir) {
                    if let Some(dv) = s.default_version() {
                        return Ok(dv.to_string());
                    }
                }
                let vs = self.list_version_dirs_raw(dir);
                vs.first().cloned().ok_or_else(|| {
                    Error::msg(format!("产品目录 '{dir}' 下没有任何版本子目录"))
                })
            }
            MetaStore::Bundle(b) => {
                let key = dir.to_ascii_lowercase();
                b.payload
                    .products
                    .iter()
                    .find(|p| p.dir.to_ascii_lowercase() == key)
                    .map(|p| p.default_version.clone())
                    .ok_or_else(|| Error::msg(format!("bundle 中无产品 '{dir}'")))
            }
        }
    }

    fn dir_version_meta(&self, inner: &Arc<DirInner>, dir: &str, version: &str) -> Result<Arc<VersionMeta>> {
        let key = format!("{dir}/{version}");
        if let Some(v) = inner
            .version_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
        {
            return Ok(v.clone());
        }
        let p = inner
            .root
            .join("canonical")
            .join(dir)
            .join(version)
            .join("version.json");
        let vm: VersionMeta = if p.is_file() {
            let text = std::fs::read_to_string(&p)?;
            serde_json::from_str(&text)?
        } else {
            VersionMeta {
                version: version.to_string(),
                ..Default::default()
            }
        };
        let arc = Arc::new(vm);
        inner
            .version_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, arc.clone());
        Ok(arc)
    }

    pub fn resolve_version(&self, product_key: &str, version: Option<&str>) -> Result<ResolvedVersion> {
        let (dir, summary) = self.resolve_product_summary(product_key)?;
        let ver = version
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or(self.default_version(&dir, summary.as_ref())?);

        let endpoint_ctx = match self {
            MetaStore::Dir(inner) => {
                let vm = self.dir_version_meta(inner, &dir, &ver)?;
                let mut ec = summary
                    .as_ref()
                    .map(|s| EndpointContext::from_summary(&dir, s))
                    .unwrap_or_else(|| EndpointContext {
                        product_dir: dir.clone(),
                        ..Default::default()
                    });
                ec.version_endpoints = vm.endpoints.clone();
                ec
            }
            MetaStore::Bundle(b) => {
                let p = b
                    .payload
                    .products
                    .iter()
                    .find(|p| p.dir.eq_ignore_ascii_case(&dir))
                    .ok_or_else(|| Error::msg(format!("bundle 中无产品 '{dir}'")))?;
                let v = p
                    .versions
                    .iter()
                    .find(|v| v.version == ver)
                    .ok_or_else(|| {
                        Error::msg(format!(
                            "打包产物中产品 '{}' 只包含版本 {}，不包含版本 '{}'",
                            dir,
                            p.versions.iter().map(|v| v.version.as_str()).collect::<Vec<_>>().join(", "),
                            ver
                        ))
                    })?;
                EndpointContext {
                    product_dir: dir.clone(),
                    api_style: p.api_style.clone(),
                    global_endpoint: p.global_endpoint.clone(),
                    regional_endpoints: p.regional_endpoints.clone(),
                    regional_vpc_endpoints: p.regional_vpc_endpoints.clone(),
                    version_endpoints: v.endpoints.clone(),
                }
            }
        };

        Ok(ResolvedVersion {
            dir,
            version: ver,
            endpoint_ctx: Arc::new(endpoint_ctx),
        })
    }

    fn resolve_product_summary(&self, key: &str) -> Result<(String, Option<ProductSummary>)> {
        self.resolve_summary(key)
    }

    /// 列出某产品某版本的 API 摘要（不加载每个 API 详情文件，很快）。
    pub fn list_apis(&self, product_key: &str, version: Option<&str>) -> Result<(ResolvedVersion, Vec<ApiListItem>)> {
        let rv = self.resolve_version(product_key, version)?;
        let mut items: Vec<ApiListItem> = match self {
            MetaStore::Dir(inner) => {
                let vm = self.dir_version_meta(inner, &rv.dir, &rv.version)?;
                let mut out: Vec<ApiListItem> = vm
                    .apis
                    .iter()
                    .map(|(name, b)| api_list_item_from_brief(name, b))
                    .collect();
                // 扫描磁盘目录，把未在 version.json 中索引但实际存在的 API JSON 也补充进来
                let dir_path = inner.root.join("canonical").join(&rv.dir).join(&rv.version);
                if let Ok(rd) = std::fs::read_dir(&dir_path) {
                    for e in rd.filter_map(|x| x.ok()) {
                        let fname = e.file_name().to_string_lossy().to_string();
                        if !fname.ends_with(".json") || fname == "version.json" {
                            continue;
                        }
                        let stem = fname.trim_end_matches(".json").to_string();
                        if out.iter().any(|i| i.name.eq_ignore_ascii_case(&stem)) {
                            continue;
                        }
                        if let Ok(at) = self.get_api(&rv.dir, &stem, Some(&rv.version)) {
                            out.push(ApiListItem {
                                cmd_name: at.api.effective_cmd_name(),
                                name: at.api.name.clone(),
                                description_zh: at.api.description_zh.clone(),
                                description_en: at.api.description_en.clone(),
                                deprecated: at.api.deprecated,
                                importance_score: 0.0,
                            });
                        } else {
                            out.push(ApiListItem {
                                cmd_name: crate::model::to_kebab_case(&stem),
                                name: stem,
                                description_zh: None,
                                description_en: None,
                                deprecated: false,
                                importance_score: 0.0,
                            });
                        }
                    }
                }
                out
            },
            MetaStore::Bundle(b) => {
                let p = b.payload.products.iter().find(|p| p.dir.eq_ignore_ascii_case(&rv.dir)).unwrap();
                let v = p.versions.iter().find(|v| v.version == rv.version).unwrap();
                v.apis
                    .iter()
                    .map(|a| ApiListItem {
                        name: a.name.clone(),
                        cmd_name: a.effective_cmd_name(),
                        description_zh: a.description_zh.clone(),
                        description_en: a.description_en.clone(),
                        deprecated: a.deprecated,
                        importance_score: 0.0,
                    })
                    .collect()
            },
        };
        items.sort_by(|a, b| a.name.cmp(&b.name));
        Ok((rv, items))
    }

    pub fn get_api(&self, product_key: &str, api_name_or_cmd: &str, version: Option<&str>) -> Result<ApiTarget> {
        let rv = self.resolve_version(product_key, version)?;
        match self {
            MetaStore::Dir(inner) => {
                let vm = self.dir_version_meta(inner, &rv.dir, &rv.version)?;
                let want = api_name_or_cmd.trim();
                let want_kebab = want.to_ascii_lowercase();

                // 确定文件 stem
                let mut matched: Option<String> = None;
                for name in vm.apis.keys() {
                    if name.eq_ignore_ascii_case(want) {
                        matched = Some(name.clone());
                        break;
                    }
                }
                if matched.is_none() {
                    for (name, b) in &vm.apis {
                        if b.cmd_name.as_deref().map(|c| c.to_ascii_lowercase()) == Some(want_kebab.clone()) {
                            matched = Some(name.clone());
                            break;
                        }
                    }
                }
                let stem = matched.unwrap_or_else(|| {
                    // 把 kebab-case 尝试转回 PascalCase
                    let pascal: String = want_kebab
                        .split('-')
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            let mut cs = s.chars();
                            match cs.next() {
                                Some(f) => f.to_ascii_uppercase().to_string() + cs.as_str(),
                                None => String::new(),
                            }
                        })
                        .collect();
                    if !pascal.is_empty() { pascal } else { want.to_string() }
                });

                let path = inner
                    .root
                    .join("canonical")
                    .join(&rv.dir)
                    .join(&rv.version)
                    .join(format!("{stem}.json"));
                let path = if path.is_file() {
                    path
                } else {
                    // 尝试在磁盘文件中按 name 或 cmd_name 模糊匹配（覆盖未写进 version.json 的手工文件）
                    let dir_path = inner.root.join("canonical").join(&rv.dir).join(&rv.version);
                    let mut found_path = None;
                    if let Ok(rd) = std::fs::read_dir(&dir_path) {
                        for e in rd.filter_map(|x| x.ok()) {
                            let fname = e.file_name().to_string_lossy().to_string();
                            if !fname.ends_with(".json") || fname == "version.json" { continue; }
                            let fpath = e.path();
                            let pkey = fpath.to_string_lossy().to_string();
                            let cached = inner.api_cache.lock().unwrap_or_else(|er| er.into_inner()).get(&pkey).cloned();
                            let meta_opt = if let Some(c) = cached {
                                Some(c)
                            } else if let Ok(txt) = std::fs::read_to_string(&fpath) {
                                serde_json::from_str::<ApiMeta>(&txt).ok().map(|m| {
                                    let arc = Arc::new(m);
                                    inner.api_cache.lock().unwrap_or_else(|er| er.into_inner()).insert(pkey, arc.clone());
                                    arc
                                })
                            } else { None };
                            if let Some(am) = meta_opt {
                                if am.name.eq_ignore_ascii_case(want) || am.effective_cmd_name().eq_ignore_ascii_case(&want_kebab) {
                                    found_path = Some(fpath);
                                    break;
                                }
                            }
                        }
                    }
                    match found_path {
                        Some(fp) => fp,
                        None => {
                            return Err(Error::msg(format!(
                                "在产品 '{}' 版本 '{}' 中未找到接口 '{}'（查找路径: {}）",
                                rv.dir, rv.version, api_name_or_cmd, path.display()
                            )));
                        }
                    }
                };
                let pkey = path.to_string_lossy().to_string();
                if let Some(a) = inner
                    .api_cache
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&pkey)
                {
                    return Ok(ApiTarget {
                        dir: rv.dir.clone(),
                        product_code: rv.dir.clone(),
                        version: rv.version.clone(),
                        api: a.clone(),
                        endpoint_ctx: rv.endpoint_ctx.clone(),
                    });
                }
                let text = std::fs::read_to_string(&path)?;
                let api: ApiMeta = serde_json::from_str(&text)?;
                let arc = Arc::new(api);
                inner
                    .api_cache
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(pkey, arc.clone());
                Ok(ApiTarget {
                    dir: rv.dir.clone(),
                    product_code: rv.dir.clone(),
                    version: rv.version.clone(),
                    api: arc,
                    endpoint_ctx: rv.endpoint_ctx,
                })
            }
            MetaStore::Bundle(b) => {
                let p = b
                    .payload
                    .products
                    .iter()
                    .find(|p| p.dir.eq_ignore_ascii_case(&rv.dir))
                    .unwrap();
                let v = p.versions.iter().find(|v| v.version == rv.version).unwrap();
                let want_lower = api_name_or_cmd.to_ascii_lowercase();
                let found = v
                    .apis
                    .iter()
                    .find(|a| a.name.eq_ignore_ascii_case(api_name_or_cmd))
                    .or_else(|| {
                        v.apis
                            .iter()
                            .find(|a| a.effective_cmd_name().to_ascii_lowercase() == want_lower)
                    })
                    .ok_or_else(|| {
                        Error::msg(format!(
                            "打包产物中产品 '{}' 版本 '{}' 不包含接口 '{}'（不在打包白名单内）",
                            rv.dir, rv.version, api_name_or_cmd
                        ))
                    })?;
                Ok(ApiTarget {
                    dir: rv.dir.clone(),
                    product_code: p.code.clone(),
                    version: rv.version.clone(),
                    api: Arc::new(found.clone()),
                    endpoint_ctx: rv.endpoint_ctx,
                })
            }
        }
    }

    /// 清空磁盘元数据缓存（version.json / Api.json / 全局搜索索引），用于手工修改磁盘 JSON 后免重启热加载。
    pub fn clear_cache(&self) {
        if let MetaStore::Dir(inner) = self {
            inner.version_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
            inner.api_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
            *inner.search_index.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    /// 跨产品全局搜索候选索引（缓存 version.json 摘要，首次构建后驻留内存，clear_cache 时失效）。
    pub fn search_index_entries(&self) -> Result<Vec<crate::search::SearchCandidate>> {
        match self {
            MetaStore::Dir(inner) => {
                {
                    let guard = inner.search_index.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(v) = &*guard {
                        return Ok(v.clone());
                    }
                }
                let products = self.list_products()?;
                let mut out = Vec::new();
                for p in products {
                    let Some(ver) = p.default_version.clone() else { continue };
                    if let Ok(vm) = self.dir_version_meta(inner, &p.dir, &ver) {
                        for (api_name, b) in &vm.apis {
                            let cmd = b.cmd_name.clone().unwrap_or_else(|| crate::model::to_kebab_case(api_name));
                            let tool_key = format!("{}_{}", p.dir, cmd.replace('-', "_").to_ascii_lowercase());
                            let ro = api_name.starts_with("Describe") || api_name.starts_with("List") || api_name.starts_with("Get") || api_name.starts_with("Query") || api_name.starts_with("Search");
                            let desc = b.description_zh.clone().or_else(|| b.description_en.clone()).unwrap_or_default();
                            out.push(crate::search::SearchCandidate {
                                product: p.dir.clone(),
                                product_name_zh: p.name_zh.clone().unwrap_or_default(),
                                version: ver.clone(),
                                api_name: api_name.clone(),
                                tool_key,
                                description_zh: desc,
                                importance_score: b.importance_score.unwrap_or(0.0),
                                readonly: ro,
                                required_params: Vec::new(),
                            });
                        }
                    }
                    // 补充未在 version.json 索引的手工文件
                    if let Ok((_rv, items)) = self.list_apis(&p.dir, Some(&ver)) {
                        for it in items {
                            if out.iter().any(|c: &crate::search::SearchCandidate| c.product == p.dir && c.api_name.eq_ignore_ascii_case(&it.name)) {
                                continue;
                            }
                            if let Ok(at) = self.get_api(&p.dir, &it.name, Some(&ver)) {
                                out.push(crate::search::SearchCandidate {
                                    product: p.dir.clone(),
                                    product_name_zh: p.name_zh.clone().unwrap_or_default(),
                                    version: ver.clone(),
                                    api_name: it.name,
                                    tool_key: format!("{}_{}", p.dir, it.cmd_name.replace('-', "_")),
                                    description_zh: it.description_zh.unwrap_or_default(),
                                    importance_score: 0.0,
                                    readonly: crate::model::is_readonly_api(&at.api),
                                    required_params: Vec::new(),
                                });
                            }
                        }
                    }
                }
                *inner.search_index.lock().unwrap_or_else(|e| e.into_inner()) = Some(out.clone());
                Ok(out)
            }
            MetaStore::Bundle(b) => {
                let mut out = Vec::new();
                for p in &b.payload.products {
                    for v in &p.versions {
                        for a in &v.apis {
                            out.push(crate::search::SearchCandidate {
                                product: p.dir.clone(),
                                product_name_zh: p.name_zh.clone().unwrap_or_default(),
                                version: v.version.clone(),
                                api_name: a.name.clone(),
                                tool_key: crate::schema::tool_name_for(&p.dir, a),
                                description_zh: a.description_zh.clone().or_else(|| a.description_en.clone()).unwrap_or_default(),
                                importance_score: 0.0,
                                readonly: crate::model::is_readonly_api(a),
                                required_params: Vec::new(),
                            });
                        }
                    }
                }
                Ok(out)
            }
        }
    }
}

fn api_list_item_from_brief(name: &str, b: &ApiBrief) -> ApiListItem {
    ApiListItem {
        name: name.to_string(),
        cmd_name: b
            .cmd_name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| crate::model::to_kebab_case(name)),
        description_zh: b.description_zh.clone(),
        description_en: b.description_en.clone(),
        deprecated: b.deprecated,
        importance_score: b.importance_score.unwrap_or(0.0),
    }
}
