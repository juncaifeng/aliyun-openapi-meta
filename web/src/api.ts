import type {
  Bootstrap, CallRecord, CredentialInput, CredentialView, GenericAuth, GlobalSearchItem,
  HistoryItem, OpenApiPreviewResp, PreviewResult, ProductItem, Profile, ProfileSummary,
  SessionItem, StatsData,
} from './types';

export function getAdminToken(): string {
  try { return localStorage.getItem('admin_token') || ''; } catch { return ''; }
}
export function setAdminToken(token: string) {
  try {
    if (token) localStorage.setItem('admin_token', token);
    else localStorage.removeItem('admin_token');
  } catch { /* ignore */ }
}

async function request<T = any>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const tok = getAdminToken();
  if (tok) headers.set('Authorization', `Bearer ${tok}`);

  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('auth-required'));
    throw new Error('需要有效的管理 Token（401）');
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `请求失败 (HTTP ${res.status})`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => request<Bootstrap>('/api/bootstrap'),
  stats: () => request<StatsData>('/api/stats'),

  listProducts: (q = '', limit = 120) =>
    request<{ items: ProductItem[] }>(`/api/catalog/products?q=${encodeURIComponent(q)}&limit=${limit}`),
  listApis: (dir: string, version?: string) =>
    request<{ dir: string; version: string; versions: string[]; items: import('./types').ApiItem[] }>(
      `/api/catalog/products/${encodeURIComponent(dir)}/apis${version ? `?version=${encodeURIComponent(version)}` : ''}`
    ),
  getApiSchema: (product: string, api: string, version?: string) =>
    request<{ dir: string; version: string; name: string; cmd_name: string; tool_key: string; description: string; input_schema: Record<string, any> }>(
      `/api/catalog/api-schema?product=${encodeURIComponent(product)}&api=${encodeURIComponent(api)}${version ? `&version=${encodeURIComponent(version)}` : ''}`
    ),

  listProfiles: () => request<{ items: ProfileSummary[] }>('/api/profiles'),
  previewProfile: (p: Profile) => request<PreviewResult>('/api/profiles/preview', { method: 'POST', body: JSON.stringify(p) }),
  createProfile: (p: Profile) =>
    request<ProfileSummary>('/api/profiles', { method: 'POST', body: JSON.stringify(p) }),
  updateProfile: (id: string, p: Profile) =>
    request<ProfileSummary>(`/api/profiles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(p) }),
  deleteProfile: (id: string) =>
    request<{ ok: boolean; config_version: number }>(`/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createCredential: (c: CredentialInput) =>
    request<{ item: CredentialView }>('/api/credentials', { method: 'POST', body: JSON.stringify(c) }),
  updateCredential: (id: string, c: CredentialInput) =>
    request<{ item: CredentialView }>(`/api/credentials/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(c) }),
  deleteCredential: (id: string) =>
    request<{ ok: boolean }>(`/api/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testCredential: (payload: { credential_id?: string; credential?: CredentialInput }) =>
    request<{ ok: boolean; message: string; result?: string; error_code?: string | null; http_status?: number | null; verified_at_ms?: number }>('/api/credentials/test', { method: 'POST', body: JSON.stringify(payload) }),

  updateSettings: (s: Record<string, unknown>) =>
    request<{ ok: boolean; config_version?: number; admin_auth_enabled: boolean; mcp_auth_enabled: boolean }>('/api/settings', { method: 'PUT', body: JSON.stringify(s) }),

  queryCalls: (params: { limit?: number; offset?: number; profile?: string; tool?: string; success?: string; error_code?: string }) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '' && v !== '__all__') q.set(k, String(v));
    });
    return request<{ items: CallRecord[]; total: number; error_codes: { code: string; count: number }[] }>(`/api/calls?${q.toString()}`);
  },
  debugInvoke: (payload: { product: string; api: string; version?: string; params: Record<string, unknown>; region?: string; credential_id?: string; profile_id?: string; base_url?: string; auth?: import('./types').GenericAuth | null }) =>
    request<{ ok: boolean; duration_ms?: number; result?: string; message?: string; request_id?: string; error_code?: string | null; http_status?: number | null }>('/api/debug/invoke', { method: 'POST', body: JSON.stringify(payload) }),

  globalSearch: (q: string, product?: string, limit = 30) =>
    request<{ items: GlobalSearchItem[]; total: number }>(
      `/api/catalog/global-search?q=${encodeURIComponent(q)}&limit=${limit}${product ? `&product=${encodeURIComponent(product)}` : ''}`
    ),
  reloadMeta: () =>
    request<{ ok: boolean; product_count: number; message: string }>('/api/meta/reload', { method: 'POST' }),

  previewOpenApi: (payload: { document: string; product_key?: string; version?: string; base_url?: string }) =>
    request<OpenApiPreviewResp>('/api/openapi/preview', { method: 'POST', body: JSON.stringify(payload) }),
  importOpenApi: (payload: {
    document: string; product_key: string; version?: string; base_url?: string;
    auth?: GenericAuth | null; selected?: { key: string; name: string }[];
  }) =>
    request<{ ok: boolean; imported_count: number; warnings: string[]; rule: import('./types').ProductRule }>('/api/openapi/import', {
      method: 'POST', body: JSON.stringify(payload),
    }),

  sessions: () => request<{ config_version: number; sessions: SessionItem[] }>('/api/sessions'),
  configHistory: () => request<{ items: HistoryItem[]; current_config_version: number }>('/api/config/history'),
  rollbackConfig: (history_id: string, profile_id: string) =>
    request<{ ok: boolean; config_version: number }>('/api/config/rollback', { method: 'POST', body: JSON.stringify({ history_id, profile_id }) }),
};

export async function streamCallEvents(
  onRecord: (rec: CallRecord) => void,
  onStatus: (connected: boolean, errMsg?: string) => void,
  signal: AbortSignal
): Promise<void> {
  try {
    const headers = new Headers({ Accept: 'text/event-stream' });
    const tok = getAdminToken();
    if (tok) headers.set('Authorization', `Bearer ${tok}`);
    const res = await fetch('/api/calls/stream', { headers, signal });
    if (res.status === 401) {
      window.dispatchEvent(new CustomEvent('auth-required'));
      throw new Error('需要管理 Token');
    }
    if (!res.ok || !res.body) throw new Error(`SSE 连接失败 (HTTP ${res.status})`);
    onStatus(true);
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sepIdx: number;
      while ((sepIdx = buf.search(/\r?\n\r?\n/)) !== -1) {
        const chunk = buf.slice(0, sepIdx);
        buf = buf.slice(sepIdx).replace(/^\r?\n\r?\n/, '');
        const dataLines = chunk.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, ''));
        if (dataLines.length > 0) {
          try {
            const rec = JSON.parse(dataLines.join('\n')) as CallRecord;
            if (rec && rec.id) onRecord(rec);
          } catch { /* 心跳忽略 */ }
        }
      }
    }
    onStatus(false);
  } catch (e: any) {
    if (signal.aborted) return;
    onStatus(false, e?.message || String(e));
  }
}