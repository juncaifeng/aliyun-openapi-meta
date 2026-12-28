# 按 build.yaml 自动生成阿里云 CLI 与 MCP（Rust）

本仓库在保留官方 `canonical/` 与 `metadatas/` 元数据目录的基础上，新增了一套纯 Rust 的 **元数据驱动打包工具链**。
你只需要维护根目录的 `build.yaml`，GitHub Actions 会自动把指定的元数据打包成**单文件、无需附带 JSON 文件夹**的 CLI 或 MCP 可执行文件，并发布到 GitHub Release。

## 1. 工作原理

- **共享内核 `meta-core`**：负责解析元数据、参数序列化（query / form / JSON body / repeatList / path / header）、阿里云签名（POP V1 `HMAC-SHA1`、POP V3 `ACS3-HMAC-SHA256`、ROA 经典签名）以及 HTTP/SSE 请求。
- **通用运行时 `runtime-bin`**：同一个程序同时具备两种前端：
  - **CLI 前端**：动态生成 `<产品> <api-kebab-name> --flag` 命令树（基于 `clap`）。
  - **MCP 前端**：将白名单 API 平铺成独立的 MCP 工具（基于官方 `rmcp` SDK，stdio 协议）。
- **尾部注入打包 `packager`**：CI 在 3 个平台（`linux-amd64`、`windows-amd64`、`macos-arm64`）**各只编译一次** `runtime-bin`，`packager` 再按 `build.yaml` 把每个 target 白名单内的元数据用 `zstd` 压缩并写入二进制末尾（footer 携带 `cli`/`mcp` 类型标识）。
  - 因此往 `build.yaml` 里加更多 target **不会增加 Rust 编译时间**，打包 50 个产物也只需要几秒钟。
  - 用户下载到的压缩包里只有一个可执行文件，拷贝即用。

## 2. 本地开发调试

环境要求：Rust 1.88+（建议 stable 最新版）。

```bash
# 运行单元测试
cargo test --workspace

# 用仓库目录的元数据直接跑裸 CLI（未内嵌包时通过 --meta-dir 指定仓库根目录）
cargo run -p runtime-bin -- --meta-dir . sts get-caller-identity --region cn-hangzhou
cargo run -p runtime-bin -- --meta-dir . ecs describe-instances --help

# 用裸二进制跑白名单 MCP（--products 指定产品白名单，或先用 packager 打出正式包）
cargo run -p runtime-bin -- --mcp --meta-dir . --products sts,ecs

# 本地打包测试（只编出当前平台的 runtime 时，加 --allow-missing-platforms 跳过其他平台）
mkdir -p runtimes/windows-amd64   # Linux 下为 runtimes/linux-amd64
cp target/debug/runtime-bin.exe runtimes/windows-amd64/   # 按实际平台调整路径
cargo run -p packager -- build --meta-root . --runtimes ./runtimes --out ./dist --allow-missing-platforms
```

## 3. `build.yaml` 配置说明

```yaml
version: 1
defaults:
  language: zh          # zh / en，帮助文本与工具描述语言
  mcp_readonly: false   # 全局默认是否强制 MCP 只读

targets:
  - name: my-cli        # 产物名前缀
    type: cli           # cli 或 mcp
    platforms: [linux-amd64, windows-amd64, macos-arm64]
    products:
      sts: {}           # 默认版本 + 全部非废弃 API
      ecs:
        version: "2014-05-26"   # 可选，不填用官方 plugin_default_version
        apis: ["Describe*", "CreateInstance"]  # 支持 * 与 ? 通配符
        exclude: ["*Deprecated*"]              # 排除规则
      vpc:
        apis: [DescribeVpcs, DescribeVSwitches] # 精确点名

  - name: my-mcp
    type: mcp
    mcp:
      readonly: true                # 开启后自动剔除写操作接口
      include_region_param: true    # 是否给每个工具注入可选参数 region
      max_output_kb: 64             # 单次工具返回字节上限（防上下文溢出）
      language: zh
    products:
      ecs:
        apis: [DescribeInstances, DescribeSecurityGroups]
```

### 参数与序列化注意事项

1. **嵌套对象与数组**：CLI 中可以直接传 JSON 字符串，也支持逗号分隔的简单数组：
   - `--security-group-ids '["sg-a","sg-b"]'` 或 `--security-group-ids sg-a,sg-b` → 自动展开为 `SecurityGroupIds.1`、`SecurityGroupIds.2`
   - `--data-disk '[{"Size":100,"Category":"cloud_essd"}]'` → 自动展开为 `DataDisk.1.Size=100` 等（支持 `param_style: repeatList` / `json` / `simple` / `flat`）。
   - 也支持 `--params-json '{"InstanceIds":["i-xxx"]}'` 和 `--extra-params '{"自定义参数": "值"}'` 兜底。
2. **MCP 参数**：工具入参为原生 JSON Schema（嵌套对象/数组直接传 JSON 值），字段名为元数据中的 `name`（snake_case）。引擎内部会自动映射回阿里云 API 的原始字段名（`raw_name`）。
3. **工具命名规则**：`{产品目录名}_{cmd_name}`，例如 `ecs_describe_instances`、`sts_get_caller_identity`。
4. **特殊签名产品**：SLS（日志服务）等使用私有签名体系的数据面接口，首版会给出明确报错而非发出错误签名的请求。元数据目录名对应产品的 `code.to_lowercase()`（而非 `location_service_code`），程序已自动处理这一映射。

## 4. GitHub Actions 与 Release 使用步骤

由于本仓库是 fork 仓库：

1. **启用 Actions**：进入 GitHub 仓库网页 → **Settings → Actions → General**：
   - 选择 *Allow all actions and reusable workflows*，点击 Save。
   - 同页面下方 **Workflow permissions**：勾选 **Read and write permissions**，点击 Save（用于推送同步的上游元数据和发布 Release）。
2. **（可选）配置冒烟测试凭证**：进入 **Settings → Secrets and variables → Actions**：
   - 新建 Secrets：`ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`（强烈建议使用**只读 RAM 子账号**的 AK，如授予 `ReadOnlyAccess` 权限）。
   - 可选新建 Variables：`ALIBABA_CLOUD_REGION`（默认 `cn-hangzhou`）。
   - CI 冒烟测试只会调用只读接口（`sts GetCallerIdentity`、`ecs DescribeRegions` 以及 MCP 下的只读工具）。
3. **触发构建**：
   - 修改 `build.yaml` 并 push 到 `master` → 自动构建并上传 Linux/Windows Artifacts（macOS 由独立的 `build-macos` 工作流单独构建，互不影响；打 `v*` 标签时两个工作流都会把产物传到同一个 GitHub Release）。
   - 每天 UTC 20:00（北京时间 04:00）定时检查官方 `aliyun/aliyun-openapi-meta` 是否有更新，有更新则自动 merge 并重新构建。
   - **Actions → build-and-release-bundles → Run workflow**：可手动勾选同步上游、填写 `release_tag`。
   - 推送 `v*` 标签（如 `git tag v0.1.0 && git push origin v0.1.0`）或在手动触发时填写 `release_tag`：自动创建/更新 GitHub Release 并上传全部压缩包与 `SHA256SUMS.txt`。

## 5. 把 MCP 接入客户端（本地 stdio）

以 OpenCode / Claude Desktop 类客户端配置为例（解压后指向实际的二进制路径）：

```json
{
  "mcpServers": {
    "aliyun-mini": {
      "command": "/path/to/aliyun-mini-mcp",
      "args": [],
      "env": {
        "ALIBABA_CLOUD_ACCESS_KEY_ID": "你的AK",
        "ALIBABA_CLOUD_ACCESS_KEY_SECRET": "你的SK",
        "ALIBABA_CLOUD_REGION": "cn-hangzhou"
      }
    }
  }
}
```