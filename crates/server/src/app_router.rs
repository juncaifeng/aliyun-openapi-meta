use crate::{api, state::AppState};
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post, put};
use axum::Router;
use rust_embed::RustEmbed;
use std::sync::Arc;

#[derive(RustEmbed)]
#[folder = "../../web/dist"]
struct WebAssets;

async fn mcp_root(
    State(state): State<Arc<AppState>>,
    req: axum::extract::Request,
) -> Response {
    api::mcp_dispatch(state, req, "default").await
}

async fn mcp_profile(
    State(state): State<Arc<AppState>>,
    Path(pid): Path<String>,
    req: axum::extract::Request,
) -> Response {
    api::mcp_dispatch(state, req, &pid).await
}

fn static_response(path: &str) -> Response {
    match WebAssets::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream().to_string();
            let cache = if path.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            ([
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, cache.to_string()),
            ], file.data.into_owned()).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn serve_frontend(uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.is_empty() {
        return static_response("index.html");
    }
    if WebAssets::get(path).is_some() {
        return static_response(path);
    }
    if !path.contains('.') {
        return static_response("index.html");
    }
    StatusCode::NOT_FOUND.into_response()
}

pub fn build_app(state: Arc<AppState>) -> Router {
    let api_routes = Router::new()
        .route("/api/health", get(api::health))
        .route("/api/bootstrap", get(api::bootstrap))
        .route("/api/stats", get(api::stats))
        .route("/api/catalog/products", get(api::list_products))
        .route("/api/catalog/api-schema", get(api::api_schema_detail))
        .route("/api/catalog/global-search", get(api::global_search_apis))
        .route("/api/meta/reload", post(api::reload_meta_cache))
        .route("/api/openapi/import", post(api::import_openapi))
        .route("/api/openapi/preview", post(api::openapi_preview))
        .route("/api/sessions", get(api::sessions_list))
        .route("/api/config/history", get(api::config_history))
        .route("/api/config/rollback", post(api::config_rollback))
        .route("/api/catalog/products/{dir}/apis", get(api::list_apis))
        .route("/api/profiles", get(api::list_profiles).post(api::create_profile))
        .route("/api/profiles/preview", post(api::preview_profile))
        .route(
            "/api/profiles/{id}",
            put(api::update_profile).delete(api::delete_profile),
        )
        .route("/api/credentials", get(api::list_credentials).post(api::create_credential))
        .route("/api/credentials/test", post(api::test_credential))
        .route(
            "/api/credentials/{id}",
            put(api::update_credential).delete(api::delete_credential),
        )
        .route("/api/settings", put(api::update_settings))
        .route("/api/calls", get(api::query_calls))
        .route("/api/calls/stream", get(api::stream_calls))
        .route("/api/debug/invoke", post(api::debug_invoke))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            api::admin_auth_mw,
        ));

    Router::new()
        .merge(api_routes)
        .route("/mcp", any(mcp_root))
        .route("/mcp/", any(mcp_root))
        .route("/mcp/{profile_id}", any(mcp_profile))
        .route("/mcp/{profile_id}/", any(mcp_profile))
        .fallback(get(serve_frontend))
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(state)
}