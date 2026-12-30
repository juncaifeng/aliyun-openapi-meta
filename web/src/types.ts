export interface GenericAuth {
  kind: string;
  token?: string | null;
  header_name?: string | null;
  query_name?: string | null;
  api_key?: string | null;
  username?: string | null;
  password?: string | null;
}

export interface ProductRule {
  product: string;
  version?: string | null;
  apis: string[];
  exclude: string[];
  base_url?: string | null;
  auth?: GenericAuth | null;
  locked?: boolean;
  unlocked_apis?: string[] | null;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  readonly: boolean;
  include_region_param: boolean;
  max_output_kb: number;
  default_region?: string | null;
  credential_id?: string | null;
  products: ProductRule[];
  expose_mode: string;
  hybrid_flat_count: number;
}

export interface ProfileSummary {
  profile: Profile;
  tool_count: number;
  warnings: string[];
  path: string;
  config_version?: number;
}

export interface CredentialView {
  id: string;
  name: string;
  kind: 'env' | 'ak_sk' | 'profile';
  masked_ak?: string | null;
  has_secret: boolean;
  profile_name?: string | null;
  has_security_token: boolean;
  last_verified_at_ms?: number | null;
}

export interface CredentialInput {
  id: string;
  name: string;
  kind: 'env' | 'ak_sk' | 'profile';
  access_key_id?: string | null;
  access_key_secret?: string | null;
  security_token?: string | null;
  profile_name?: string | null;
}

export interface ObservabilityConfig {
  max_records: number;
  record_response: boolean;
  response_preview_kb: number;
}

export interface Bootstrap {
  version: string;
  config_version?: number;
  server: {
    host: string;
    port: number;
    loopback: boolean;
    meta_dir: string;
    data_dir: string;
  };
  auth: {
    admin_auth_enabled: boolean;
    mcp_auth_enabled: boolean;
    mcp_auth_token?: string | null;
  };
  env: {
    has_ak_env: boolean;
    region?: string | null;
  };
  allowed_hosts: string[];
  observability: ObservabilityConfig;
  profiles: Profile[];
  credentials: CredentialView[];
}

export interface ProductItem {
  dir: string;
  code: string;
  name_zh?: string | null;
  name_en?: string | null;
  api_style: string;
  default_version?: string | null;
  versions: string[];
}

export interface ApiItem {
  name: string;
  cmd_name: string;
  description: string;
  deprecated: boolean;
  kind_hint: 'read' | 'write';
}

export interface CallTiming {
  precheck_ms: number;
  serialize_ms: number;
  sign_ms: number;
  network_ms: number;
  network_executed: boolean;
}

export interface CallRecord {
  id: string;
  timestamp_ms: number;
  profile: string;
  tool_name: string;
  product: string;
  version: string;
  action: string;
  region?: string | null;
  arguments: Record<string, unknown>;
  duration_ms: number;
  success: boolean;
  http_status?: number | null;
  error_code?: string | null;
  request_id?: string | null;
  truncated: boolean;
  response_preview?: string | null;
  timing?: CallTiming | null;
}

export interface ErrorCodeCount {
  code: string;
  count: number;
}

export interface StatsData {
  total_calls: number;
  success_calls: number;
  error_calls: number;
  success_rate: number;
  avg_duration_ms: number;
  hourly: { label: string; success: number; error: number }[];
  enabled_profiles: number;
  tool_total: number;
  active_calls: number;
  error_codes?: ErrorCodeCount[];
}

export interface MatchedDetail {
  product: string;
  action: string;
  tool_key: string;
  risk: 'read' | 'write' | 'high';
  readonly: boolean;
  description: string;
  importance_score: number;
  param_count: number;
}

export interface PreviewResult {
  tool_count: number;
  total_whitelist_apis?: number;
  pool_total?: number;
  readonly_skipped_count?: number;
  matched_details?: MatchedDetail[];
  whitelist_matches?: Record<string, string[]>;
  tools: { name: string; description: string }[];
  warnings: string[];
}

export interface SessionItem {
  session_key: string;
  session_id_masked: string;
  profile_id: string;
  client_name: string;
  client_version: string;
  connected_at_ms: number;
  last_seen_ms: number;
  synced_version: number;
  online: boolean;
  status: 'synced' | 'syncing' | string;
}

export interface HistoryItem {
  id: string;
  version: number;
  timestamp_ms: number;
  action: string;
  profile_id?: string | null;
  profile_name?: string | null;
  diff_summary: string[];
  profiles_snapshot: Profile[];
  has_profile_snapshot: boolean;
  matches_current: boolean;
}

export interface GlobalSearchItem {
  tool_key: string;
  product: string;
  version: string;
  action: string;
  readonly: boolean;
  description_zh: string;
  importance_score: number;
  required_params: string[];
}

export interface OpenApiPreviewOp {
  key: string;
  method: string;
  path: string;
  action: string;
  description: string;
  param_count: number;
  is_read_only: boolean;
  exists_on_disk: boolean;
}

export interface OpenApiPreviewResp {
  title: string;
  version: string;
  base_url: string;
  product_key: string;
  operations: OpenApiPreviewOp[];
}