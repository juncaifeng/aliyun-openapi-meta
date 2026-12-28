use aliyun_server::{config::ServerConfig, state::{AppState, ensure_meta_dir}, build_app};
use anyhow::{Context, Result};
use clap::Parser;
use meta_core::provider::MetaStore;
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(name = "aliyun-server", about = "阿里云 OpenAPI HTTP MCP 服务与配置可观测控制台")]
struct Args {
    #[arg(long, default_value_t = default_host())]
    host: String,
    #[arg(long, default_value_t = default_port())]
    port: u16,
    #[arg(long)]
    meta_dir: Option<PathBuf>,
    #[arg(long)]
    meta_archive: Option<PathBuf>,
    #[arg(long)]
    data_dir: Option<PathBuf>,
    #[arg(long)]
    admin_token: Option<String>,
    #[arg(long)]
    mcp_auth_token: Option<String>,
}

fn default_host() -> String {
    std::env::var("ALIYUN_MCP_HOST").unwrap_or_else(|_| "127.0.0.1".into())
}
fn default_port() -> u16 {
    std::env::var("ALIYUN_MCP_PORT")
        .or_else(|_| std::env::var("PORT"))
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8080)
}
fn default_data_dir() -> PathBuf {
    std::env::var("DATA_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("./data"))
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let args = Args::parse();
    let data_dir = args.data_dir.clone().unwrap_or_else(default_data_dir);
    std::fs::create_dir_all(&data_dir).context("创建数据目录失败")?;

    let meta_archive = args.meta_archive.clone().or_else(|| {
        std::env::var("META_ARCHIVE").ok().map(PathBuf::from)
    });
    let meta_dir = if let Some(md) = &args.meta_dir {
        ensure_meta_dir(md, meta_archive.as_deref()).map_err(|e| anyhow::anyhow!(e))?
    } else if std::path::Path::new("./canonical").is_dir() {
        std::path::PathBuf::from(".").canonicalize()?
    } else {
        ensure_meta_dir(&data_dir.join("meta"), meta_archive.as_deref()).map_err(|e| anyhow::anyhow!(e))?
    };

    let meta_store = MetaStore::from_dir(&meta_dir).map_err(|e| anyhow::anyhow!(e.to_string()))?;
    let (mut cfg, existed) = ServerConfig::load(&data_dir, Some(&meta_dir))
        .map_err(|e| anyhow::anyhow!(e.to_string()))?;
    if let Some(t) = &args.admin_token {
        if !t.trim().is_empty() {
            cfg.admin_token = Some(t.trim().to_string());
        }
    }
    if let Some(t) = &args.mcp_auth_token {
        if !t.trim().is_empty() {
            cfg.mcp_auth_token = Some(t.trim().to_string());
        }
    }
    if !existed || args.admin_token.is_some() || args.mcp_auth_token.is_some() {
        cfg.save(&data_dir).map_err(|e| anyhow::anyhow!(e.to_string()))?;
    }

    let state = AppState::new(
        cfg,
        data_dir.clone(),
        meta_dir.clone(),
        meta_store,
        args.host.clone(),
        args.port,
    )
    .map_err(|e| anyhow::anyhow!(e))?;

    let app = build_app(state.clone());

    let addr: SocketAddr = format!("{}:{}", args.host, args.port)
        .parse()
        .context("非法监听地址")?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let is_loopback = state.is_loopback();
    println!("Aliyun Meta MCP 服务已启动:");
    println!("  元数据目录: {}", meta_dir.display());
    println!("  数据目录:   {}", data_dir.display());
    println!("  Web 控制台:   http://{}:{}", args.host, args.port);
    println!("  MCP 默认端点: http://{}:{}/mcp", args.host, args.port);

    if !is_loopback {
        if state.admin_token().is_none() {
            eprintln!("[安全警告] 当前监听在非本机地址 ({})，但未设置管理 Token (ADMIN_TOKEN)！", args.host);
        }
        if state.mcp_auth_token().is_none() {
            eprintln!("[安全警告] MCP HTTP 接口未设置 Bearer Token (MCP_AUTH_TOKEN)！");
        }
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
            println!("收到退出信号，正在关闭...");
        })
        .await?;
    Ok(())
}