#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d "web/node_modules" ]; then
  echo "首次运行，安装前端依赖..."
  (cd web && npm install --no-audit --no-fund)
fi

if [ "${1:-}" = "--single" ] || [ "${1:-}" = "-Single" ]; then
  echo "构建前端生产资源..."
  (cd web && npm run build)
  echo "启动 aliyun-server 单端口模式 (http://localhost:8080)..."
  exec cargo run --release -p aliyun-server -- --meta-dir . --port 8080
fi

echo "启动后端 (127.0.0.1:8080) 与前端 Vite 热更新 (http://localhost:5173)..."
cargo run -p aliyun-server -- --meta-dir . --port 8080 &
BACKEND_PID=$!
(cd web && npm run dev) &
FRONTEND_PID=$!

cleanup() {
  echo "停止开发服务..."
  kill $BACKEND_PID $FRONTEND_PID 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "开发环境已启动："
echo "  前端热更新页面: http://localhost:5173"
echo "  后端 API / MCP: http://localhost:8080"
wait