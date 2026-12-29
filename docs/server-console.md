# HTTP MCP 服务与 React 控制台（配置管理 / 工具调用可观测 / ghcr.io 镜像）

本仓库新增了一个自包含的 HTTP 服务 `aliyun-server`（`crates/server`），在原有 `meta-core` 引擎之上提供：

- **HTTP MCP 服务**：遵循 MCP **Streamable HTTP** 规范（`POST/GET/DELETE /mcp` 与 `/mcp/{配置档}`），支持远程客户端（Claude Code、Cursor、OpenCode 等）通过 URL 接入。
- **多配置档隔离与在线热更新**：每个配置档拥有独立的 URL、产品/API 白名单、只读开关、默认地域和凭证。**在网页上修改配置保存后无需重启服务**，已连接的 MCP 会话不会断开，下一次 `tools/list` 立即看到新工具列表（并会主动推送 `tools/list_changed` 通知）。
- **React 控制台**：内嵌编译进二进制（`rust-embed`），单端口即可访问，无需 Nginx。
- **工具调用可观测**：使用内置 SQLite（`data/calls.db`）记录每次工具调用的参数（自动脱敏）、耗时、HTTP 状态码、错误码、RequestId 和响应预览；支持 SSE 实时推送和在线重放调试。

## 1. 本地开发运行（dev）

需要：Rust 1.88+ 与 Node.js 20+。

### 方式 A：前后端分离热更新模式（改前端代码首选）
```powershell
# Windows PowerShell（自动打开两个窗口分别跑前后端）
.\dev.ps1

# macOS / Linux
chmod +x dev.sh && ./dev.sh
```
- 后端 `aliyun-server` 运行在 `127.0.0.1:8080`（直接读取仓库根目录的 `canonical/` 元数据）。
- 前端 Vite dev server 运行在 `http://localhost:5173`（自动把 `/api` 和 `/mcp` 代理到 `8080`）。
- **开发时访问 `http://localhost:5173`**，修改 `web/src/` 下的 React 代码会立即热更新。

### 方式 B：单端口生产预览模式（跟线上完全一致）
```powershell
# Windows
.\dev.ps1 -Single

# macOS / Linux
./dev.sh --single
```
会先 `npm run build` 构建前端，再以 release 模式运行 `aliyun-server`（内嵌前端），统一访问 `http://localhost:8080`。

## 2. Docker 部署与 GitHub Packages (`ghcr.io`)

### 拉取预构建镜像
CI 工作流 `build-and-publish-ghcr` 会把镜像推送到 `ghcr.io`：
```
ghcr.io/juncaifeng/aliyun-meta-mcp-server:latest
ghcr.io/juncaifeng/aliyun-meta-mcp-server:<版本号>
```

一行命令启动：
```bash
docker run -d --name aliyun-mcp \
  -p 8080:8080 \
  -e ADMIN_TOKEN=请设置管理后台Token \
  -e MCP_AUTH_TOKEN=请设置MCP访问Token \
  -e ALIBABA_CLOUD_ACCESS_KEY_ID=你的AK \
  -e ALIBABA_CLOUD_ACCESS_KEY_SECRET=你的SK \
  -e ALIBABA_CLOUD_REGION=cn-hangzhou \
  -v aliyun-mcp-data:/data \
  ghcr.io/juncaifeng/aliyun-meta-mcp-server:latest
```
然后：
- 打开 `http://localhost:8080` → 输入 `ADMIN_TOKEN` 进入配置与观测控制台。
- MCP 客户端接入地址：`http://localhost:8080/mcp`（请求头 `Authorization: Bearer 你的MCP访问Token`）。

### 本地自行构建镜像 / docker compose
镜像为**全自包含**：内部包含编译好的前后端，以及压缩打包的全量 `canonical/` 与 `metadatas/` 元数据（首次启动自动解压到 `/data/meta` 数据卷中缓存，重启秒加载）。
```bash
docker build -t aliyun-meta-mcp-server:local .
docker compose up -d
```

### 镜像发布与可见性设置
- 推 `v*` 标签（如 `v0.2.0`）或在 **Actions → build-and-publish-ghcr → Run workflow** 手动触发，自动构建 `linux/amd64` 镜像并用 `GITHUB_TOKEN` 推送到 `ghcr.io/<owner>/aliyun-meta-mcp-server`。
- **首次发布后设置公开**：GitHub 首次推送的 Package 默认可能是私有（Private）。进入 `https://github.com/<owner>?tab=packages` 找到 `aliyun-meta-mcp-server` → **Package settings** → 底部 **Danger Zone → Change visibility → Public**，并在设置中关联源码仓库，之后即可免登录 `docker pull`。

## 3. 页面功能指南

1. **概览 Dashboard**：工具总数、调用统计、24h 趋势、凭证状态，以及各配置档一键复制的 MCP 客户端配置片段。
2. **配置档与工具**：
   - 新建/编辑/删除配置档，配置只读开关、默认地域、绑定凭证。
   - 可视化选择云产品（支持中英文搜索）与版本，勾选 API 或输入 `Describe*` 通配符批量添加，支持排除指定接口。
   - 保存前实时预览最终暴露的工具数量与名称列表。
3. **凭证管理**：添加多套命名凭证（环境变量 / AK SK / `~/.aliyun/config.json` profile），支持“测试连接”（调用 `sts GetCallerIdentity` 验证身份）。Secret 永不回显，更新时留空保留原值。
4. **调用观测**：
   - SSE 实时流自动滚动最新调用记录（带 Token 鉴权支持），支持按配置档、工具名、成败状态筛选和分页。
   - 点击任意记录查看脱敏入参与返回预览，并在底部“参数重放 / 在线调试”中直接修改参数重新调用，验证参数写法。
5. **系统设置**：
   - 配置管理后台 Token（`/api/*` 与控制台访问保护）和 MCP 访问 Token（`/mcp` Bearer 鉴权），支持一键生成随机 Token。
   - 非本机监听（如 Docker `0.0.0.0`）且未开启 Token 时，页面顶部会自动弹出安全提醒横幅。
   - 配置 `allowed_hosts`（防 DNS Rebinding）与观测日志保留条数、响应记录开关。

## 4. 环境变量与启动参数对照

| 环境变量 | 启动参数 | 说明 | 默认值 |
|---|---|---|---|
| `ALIYUN_MCP_HOST` | `--host` | HTTP 监听地址（容器内需 `0.0.0.0`） | `127.0.0.1` |
| `ALIYUN_MCP_PORT` / `PORT` | `--port` | HTTP 监听端口 | `8080` |
| `DATA_DIR` | `--data-dir` | 配置 (`config.json`) 与 SQLite (`calls.db`) 存放目录 | `./data` |
| `META_DIR` / `--meta-dir` | `--meta-dir` | 解压后的元数据根目录（含 `canonical/`） | 自动查找或解压 |
| `META_ARCHIVE` | `--meta-archive` | `meta.tar.zst` 元数据压缩包路径 | 自动查找 `/app/meta.tar.zst` |
| `ADMIN_TOKEN` | `--admin-token` | 管理后台 Token（设置后优先于配置文件） | 空（本机可不设） |
| `MCP_AUTH_TOKEN` | `--mcp-auth-token` | MCP HTTP 请求 Bearer Token | 空（本机可不设） |
| `ALIBABA_CLOUD_ACCESS_KEY_ID` / `SECRET` / `SECURITY_TOKEN` | — | 默认环境变量凭证 | — |
| `ALIBABA_CLOUD_REGION` | — | 默认地域 | 自动 |

## 5. 安全提示

- **生产环境务必开启 Token**：监听 `0.0.0.0` 时若不设 `ADMIN_TOKEN` 和 `MCP_AUTH_TOKEN`，网络上任何人都能读取/修改你的云配置并调用云 API。
- **MCP 会话与配置热更新**：修改配置档白名单只会刷新工具注册表，不会销毁底层 MCP session；只有删除整个配置档才会终止该配置档的传输服务。
- **数据卷权限**：容器内以非 root 用户 `app` (uid 10001) 运行，`/data` 目录已预置属主权限，使用 Docker 命名卷挂载时会自动继承。
## 6. 高级能力：自定义元数据热加载、元工具检索与第三方 OpenAPI 接入

### 6.1 自定义元数据热加载与目录自动扫描（免重启）

- **手工往 `canonical/<产品目录>/<版本>/` 里放 `<Action>.json` 即可被识别**：
  - 产品目录自动扫描：`canonical/` 下即使未登记在 `metadatas/products.json` 中的目录，也会出现在网页「选择产品」列表里。
  - API 文件自动补全：即使手工新增的 `<Action>.json` 没有同步写进 `version.json` 的 `apis` map，服务也会扫描目录文件自动补全识别。
- **改完磁盘 JSON 后免重启生效**：点击「配置档与工具」右上角的「**刷新元数据**」按钮（对应接口 `POST /api/meta/reload`），后端会清空内存中的 `version.json`、`<Api>.json` 和搜索索引缓存并重建工具表，**无需重启服务进程**。当前已连接的白名单 MCP 工具集自动热生效。

### 6.2 工具接口多时的查找：三种工具暴露模式（`expose_mode`）

在「配置档与工具」编辑页底部可选择当前配置档暴露给模型的方式：

| 模式 | 对模型 `tools/list` 暴露的工具 | 适用场景 |
|---|---|---|
| **平铺 `flat`（默认）** | 白名单内全部接口（每个接口一个独立 tool） | 几十到一百个精选接口，模型直接挑用，一次调用到位 |
| **检索网关 `meta`** | **仅 3 个元工具**：`search_tools`、`get_tool_schema`、`call_tool` | 数百到上万个接口，模型先搜再调，绝不撑爆上下文 |
| **混合 `hybrid`** | 重要度（`importance_score`）最高的前 N 个接口平铺 + 3 个检索元工具 | 常用接口一步到位，长尾接口通过搜索覆盖（可配平铺数量上限 `hybrid_flat_count`） |

**元工具使用流程（模型自动执行）**：
1. `search_tools({ query: "交换机", product?: "vpc", limit?: 10 })` → 返回匹配接口的 `tool_key`、`action`、中文说明、必填参数列表（严格受配置档白名单与只读规则约束）。
2. `get_tool_schema({ tool_name: "vpc_describe_vswitches" })` → 按需获取完整 `input_schema` 参数说明。
3. `call_tool({ tool_name: "vpc_describe_vswitches", params: {...}, region?: "cn-hangzhou" })` → 走统一的 `meta-core` 序列化、签名、只读安全闸与凭证调用，调用结果照常计入观测日志。

**中文搜索召回策略**（复用实战验证策略）：自动过滤「查询/列表/详情/信息」等停用词、去空白匹配（「ECI 实例」命中「ECI实例」）、内置中英文运维同义词词典（实例↔instance、交换机↔vswitch、安全组↔securitygroup、云盘↔disk 等），AND 严格匹配为 0 时自动降级宽松打分；结合官方 `importance_score` 与「同分时短接口名优先」排序，让主列表接口排在子资源接口前。

### 6.3 控制台跨产品全局工具搜索

点击「配置档与工具 → 产品与 API 白名单规则 → **全局搜索接口**」（接口 `GET /api/catalog/global-search?q=...`）：
- 一次性跨全部 366+ 个产品目录搜索接口（首次构建内存索引，之后毫秒级响应）。
- 按关键词命中度与 `importance_score` 排序，显示只读/写预估标签与重要度。
- 每条结果支持「**加入白名单**」（自动合并到当前配置档草稿中对应产品的 `apis` 列表并去重排除项，点「保存并热生效」生效）与「**试调**」（直接弹出在线调试窗口输入参数发起真实调用）。

### 6.4 接入通用第三方 OpenAPI 3.0 接口

在「配置档与工具」点击「**导入 OpenAPI**」（接口 `POST /api/openapi/import`）：
1. **粘贴或上传 OpenAPI 3.0 JSON / YAML 文档**（支持 `$ref` 解析、`servers` URL 读取、`requestBody` JSON 字段展开为 body 参数、`schema` 嵌套 properties/items 展开）。
2. 系统自动写入本地 canonical 目录：`canonical/<产品标识>/<版本>/<Action>.json` 并生成/更新 `version.json`，**同时配置该产品规则的 `base_url`**。
3. **配置鉴权方式（`auth`）**：支持 `none`（无鉴权）、`bearer`（Bearer Token）、`api_key`（自定义 Header 或 Query 参数名）、`basic`（Basic Auth）。
4. **安全机制**：
   - `base_url` 与鉴权密钥由管理员在配置档中固定配置，**模型调用工具时只能传业务参数，不能修改目标服务器地址**（防 SSRF 内网探测）。
   - 非阿里云接口的请求**绝不附带阿里云 V1/V3 签名 header**，只走通用 HTTP + 指定鉴权头；第三方接口自动不注入公共 `region` 参数。
   - 返回给前端的配置列表中，`token`/`api_key`/`password` 自动显示为 `******`；再次保存配置时后端自动识别掩码并保留服务端真实密钥。
   - 第三方接口的调用同样实时记录在「调用观测」页（含 HTTP 状态码、错误响应和脱敏参数），可直接重放调试。

### 6.5 阿里云调用引擎的安全与兼容加固

- **region 防 SSRF 注入**：严格校验 `region` 只能包含字母、数字和连字符 `-`，阻止 `region` 携带 `@`、`/`、`:` 等字符拼接出非预期域名。
- **阿里云域名白名单**：默认解析出的非本机回环 endpoint 必须以 `.aliyuncs.com` 结尾，防止篡改元数据把带签名的请求发往外部服务器（本机 `127.0.0.1` Mock 调试和管理员显式 `--endpoint` 除外）。
- **HTTP 方法兼容**：自动处理 `GET|POST` 写法；当标 `GET` 的接口被服务端以 `UnsupportedHTTPMethod` 拒绝时自动改用 `POST` 重试一次（重试会按 POST 重新签名）。