# 本地一键开发脚本（Windows PowerShell）
# 默认：前后端分离 dev 模式（后端 8080 + Vite 前端 5173 热更新，5173 自动代理 /api 和 /mcp）
# 用法：
#   .\dev.ps1            # 前后端分离 dev 热更新模式（新开两个窗口）
#   .\dev.ps1 -Single    # 单端口生产预览模式（先构建前端再启动单个 8080 服务）
param(
  [switch]$Single
)

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if (-not (Test-Path "web\node_modules")) {
  Write-Host "首次运行，安装前端依赖..." -ForegroundColor Cyan
  Push-Location web
  npm install --no-audit --no-fund
  Pop-Location
}

if ($Single) {
  Write-Host "构建前端生产资源..." -ForegroundColor Cyan
  Push-Location web
  npm run build
  Pop-Location
  Write-Host "启动 aliyun-server (内嵌前端 + MCP HTTP + 管理 API)，端口 8080..." -ForegroundColor Green
  cargo run --release -p aliyun-server -- --meta-dir . --port 8080
} else {
  Write-Host "启动后端服务 (127.0.0.1:8080)..." -ForegroundColor Green
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root'; cargo run -p aliyun-server -- --meta-dir . --port 8080"
  Write-Host "启动前端 Vite 热更新服务 (http://localhost:5173)..." -ForegroundColor Green
  Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root\web'; npm run dev"
  Write-Host ""
  Write-Host "开发环境已启动：" -ForegroundColor Cyan
  Write-Host "  前端热更新页面: http://localhost:5173  (推荐开发时访问此地址，修改 React 立即生效)"
  Write-Host "  后端 API / MCP: http://localhost:8080  (HTTP MCP 端点 /mcp，/api/*)"
}