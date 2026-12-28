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