# syntax=docker/dockerfile:1.7

# Stage 1: 构建 React 前端静态资源
FROM node:22-slim AS web-builder
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# Stage 2: 编译 Rust 后端（内嵌前端 dist）并压缩打包全量元数据
FROM rust:1-slim-bookworm AS rust-builder
RUN apt-get update && apt-get install -y --no-install-recommends build-essential zstd && rm -rf /var/lib/apt/lists/*
WORKDIR /build

# 先拷贝依赖清单与 Rust 源码，利用 Docker 层缓存（buildkit cache mount 进一步加速重复构建）
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
COPY --from=web-builder /build/web/dist ./web/dist

RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    cargo build --release --locked -p aliyun-server && \
    cp /build/target/release/aliyun-server /usr/local/bin/aliyun-server

# 元数据单独放在编译步骤之后：元数据更新无需触发 Rust 重编译
COPY canonical ./canonical
COPY metadatas ./metadatas
COPY build.yaml ./build.yaml
RUN tar --zstd -cf /meta.tar.zst canonical metadatas build.yaml

# Stage 3: 精简运行时镜像（自带 glibc，无需 OpenSSL / zstd 系统命令）
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 app \
    && mkdir -p /data /app \
    && chown -R app:app /data /app

COPY --from=rust-builder /usr/local/bin/aliyun-server /usr/local/bin/aliyun-server
COPY --from=rust-builder /meta.tar.zst /app/meta.tar.zst

ENV ALIYUN_MCP_HOST=0.0.0.0 \
    ALIYUN_MCP_PORT=8080 \
    DATA_DIR=/data \
    META_ARCHIVE=/app/meta.tar.zst

WORKDIR /app
USER app
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD timeout 3 bash -c '</dev/tcp/127.0.0.1/8080' || exit 1

CMD ["/usr/local/bin/aliyun-server"]