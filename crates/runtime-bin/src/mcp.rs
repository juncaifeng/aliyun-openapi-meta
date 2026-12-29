use anyhow::{Result, anyhow};
use meta_core::client::{InvokeOptions, SignatureMode, invoke};
use meta_core::model::{is_readonly_api};
use meta_core::provider::{ApiTarget, MetaStore};
use meta_core::schema::{api_to_input_schema, tool_description, tool_name_for};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct McpSettings {
    pub readonly: bool,
    pub include_region_param: bool,
    pub max_output_kb: usize,
    pub language: String,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            readonly: false,
            include_region_param: true,
            max_output_kb: 64,
            language: "zh".to_string(),
        }
    }
}

#[derive(Clone)]
pub struct McpServer {
    settings: McpSettings,
    tools: Vec<Tool>,
    routes: HashMap<String, ApiTarget>,
}

impl McpServer {
    pub fn build(
        store: &MetaStore,
        settings: McpSettings,
        allowed_products: Option<Vec<String>>,
    ) -> Result<Self> {
        let mut tools = Vec::new();
        let mut routes = HashMap::new();
        let mut used_names: HashSet<String> = HashSet::new();

        let products: Vec<String> = match &allowed_products {
            Some(list) => {
                let mut resolved = Vec::new();
                for key in list {
                    let (dir, _) = store
                        .resolve_summary_public(key)
                        .map_err(|e| anyhow!(e.to_string()))?;
                    resolved.push(dir);
                }
                resolved
            }
            None => store
                .list_products()
                .map_err(|e| anyhow!(e.to_string()))?
                .into_iter()
                .map(|p| p.dir)
                .collect(),
        };

        for dir in products {
            let (rv, items) = store
                .list_apis(&dir, None)
                .map_err(|e| anyhow!(e.to_string()))?;
            for item in &items {
                if item.deprecated {
                    continue;
                }
                let target = match store.get_api(&dir, &item.name, Some(&rv.version)) {
                    Ok(t) => t,
                    Err(e) => {
                        eprintln!("[warn] 跳过无法加载的接口 {}.{}: {}", dir, item.name, e);
                        continue;
                    }
                };
                let ro = is_readonly_api(&target.api);
                if settings.readonly && !ro {
                    continue;
                }

                let base_name = tool_name_for(&dir, &target.api);
                let mut tool_name = base_name.clone();
                if used_names.contains(&tool_name) {
                    tool_name = format!("{}_{}", base_name, item.name.to_ascii_lowercase());
                }
                used_names.insert(tool_name.clone());

                let schema: Map<String, Value> =
                    api_to_input_schema(&target.api, settings.include_region_param, &settings.language);
                let desc = tool_description(&target.api, &settings.language);
                let mut tool = Tool::new(tool_name.clone(), desc, schema);
                tool.annotations = Some(
                    ToolAnnotations::new()
                        .read_only(ro)
                        .destructive(!ro)
                        .open_world(true),
                );
                tools.push(tool);
                routes.insert(tool_name, target);
            }
        }

        tools.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Self {
            settings,
            tools,
            routes,
        })
    }

    pub fn tool_count(&self) -> usize {
        self.tools.len()
    }
}

impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "aliyun-openapi-meta-mcp",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(
                "阿里云 OpenAPI 白名单工具集。每个工具对应一个云产品 API，入参字段名使用 JSON Schema 中的 properties 名称；可通过可选的 region 参数指定地域（如 cn-hangzhou）。",
            )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> std::result::Result<ListToolsResult, ErrorData> {
        let mut res = ListToolsResult::default();
        res.tools = self.tools.clone();
        Ok(res)
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        self.tools
            .iter()
            .find(|t| t.name.as_ref() == name)
            .cloned()
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> std::result::Result<CallToolResponse, ErrorData> {
        let name = request.name.as_ref();
        let target = match self.routes.get(name) {
            Some(t) => t,
            None => {
                return Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                    "未知工具 '{name}'，请先调用 tools/list 获取可用工具列表。"
                ))])
                .into());
            }
        };

        let mut params: Map<String, Value> = request.arguments.clone().unwrap_or_default();
        let region = params
            .remove("region")
            .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty());

        // 安全兜底：运行时再次校验只读限制（防止未来出现修改配置后的绕过）
        if self.settings.readonly && !is_readonly_api(&target.api) {
            return Ok(CallToolResult::error(vec![ContentBlock::text(
                "当前 MCP 服务处于只读模式，拒绝执行写操作接口。".to_string(),
            )])
            .into());
        }

        let signature_mode = std::env::var("ALIBABA_CLOUD_SIGNATURE_MODE")
            .ok()
            .and_then(|s| s.parse::<SignatureMode>().ok())
            .unwrap_or(SignatureMode::Auto);
        let timeout_secs = std::env::var("ALIBABA_CLOUD_TIMEOUT_SECS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(30);

        let opts = InvokeOptions {
            credentials: None, // 让 invoke 从环境变量自动读取凭证
            region: std::env::var("ALIBABA_CLOUD_REGION").ok(),
            endpoint: std::env::var("ALIBABA_CLOUD_ENDPOINT").ok(),
            use_vpc: std::env::var("ALIBABA_CLOUD_USE_VPC")
                .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
                .unwrap_or(false),
            signature_mode,
            timeout_secs,
            max_output_bytes: self.settings.max_output_kb.max(1) * 1024,
            base_url: None,
            auth: None,
        };

        match invoke(target, &params, &opts, region.as_deref()).await {
            Ok(res) => Ok(CallToolResult::success(vec![ContentBlock::text(res.text)]).into()),
            Err(e) => Ok(CallToolResult::error(vec![ContentBlock::text(format!(
                "阿里云 API 调用失败: {e}"
            ))])
            .into()),
        }
    }
}

pub async fn run(
    store: MetaStore,
    settings: McpSettings,
    allowed_products: Option<Vec<String>>,
    is_bundle: bool,
) -> Result<()> {
    if !is_bundle && allowed_products.is_none() {
        return Err(anyhow!(
            "使用未内嵌 meta 的裸二进制启动 MCP 时，必须通过 --products ecs,sts 指定产品白名单，避免工具数量爆炸"
        ));
    }

    let server = McpServer::build(&store, settings, allowed_products)?;
    let count = server.tool_count();
    if count == 0 {
        return Err(anyhow!("白名单与过滤条件下没有任何可用 MCP 工具，请检查 build.yaml 配置"));
    }
    eprintln!("aliyun-mcp 已启动（stdio），共加载 {} 个白名单工具", count);

    // 使用 stdio transport 启动（stdout 专用于 JSON-RPC 消息，日志只写 stderr）
    let transport = rmcp::transport::io::stdio();
    let running = server.serve(transport).await.map_err(|e| anyhow!("MCP 握手失败: {e}"))?;
    running.waiting().await.map_err(|e| anyhow!("MCP 运行异常结束: {e}"))?;
    Ok(())
}
