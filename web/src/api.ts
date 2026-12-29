import type {
  GenericAuth, GlobalSearchItem, ProductRule,
  ApiItem, Bootstrap, CallRecord, CredentialInput, CredentialView, Profile,
  ProductItem, StatsData,
} from './types';

export function getAdminToken(): string {
  try {
    return localStorage.getItem('admin_token') || '';
  } catch {
    return '';
  }
}

export function setAdminToken(token: string) {
  try {
    if (token) localStorage.setItem('admin_token', token);
    else localStorage.removeItem('admin_token');
  } catch {
    // ignore
  }
}

async function request<T = any>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const tok = getAdminToken();
  if (tok) headers.set('Authorization', `Bearer ${tok}`);

  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('auth-required'));
    throw new Error('需要有效的管理 Token');
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const msg = data?.error || data?.message || `请求失败 (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  bootstrap: () => request<Bootstrap>('/api/bootstrap'),
  stats: () => request<StatsData>('/api/stats'),
  listProducts: (q = '', limit = 100) =>
    request<{ items: ProductItem[] }>(`/api/catalog/products?q=${encodeURIComponent(q)}&limit=${limit}`),
  listApis: (dir: string, version?: string) =>
    request<{ dir: string; version: string; versions: string[]; items: ApiItem[] }>(
      `/api/catalog/products/${encodeURIComponent(dir)}/apis${version ? `?version=${encodeURIComponent(version)}` : ''}`
    ),
  listProfiles: () => request<{ items: { profile: Profile; tool_count: number; warnings: string[]; path: string }[] }>('/api/profiles'),
  previewProfile: (p: Profile) =>
    request<{ tool_count: number; tools: { name: string; description: string }[]; warnings: string[] }>('/api/profiles/preview', {
      method: 'POST',
      body: JSON.stringify(p),
    }),
  createProfile: (p: Profile) =>
    request('/api/profiles', { method: 'POST', body: JSON.stringify(p) }),
  updateProfile: (id: string, p: Profile) =>
    request(`/api/profiles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(p) }),
  deleteProfile: (id: string) =>
    request(`/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createCredential: (c: CredentialInput) =>
    request<{ item: CredentialView }>('/api/credentials', { method: 'POST', body: JSON.stringify(c) }),
  updateCredential: (id: string, c: CredentialInput) =>
    request<{ item: CredentialView }>(`/api/credentials/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(c) }),
  deleteCredential: (id: string) =>
    request(`/api/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testCredential: (payload: { credential_id?: string; credential?: CredentialInput }) =>
    request<{ ok: boolean; message: string; result?: string }>('/api/credentials/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSettings: (s: Record<string, unknown>) =>
    request<{ ok: boolean; admin_auth_enabled: boolean; mcp_auth_enabled: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(s),
    }),

  queryCalls: (params: { limit?: number; offset?: number; profile?: string; tool?: string; success?: string }) => {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '' && v !== '__all__') q.set(k, String(v));
    });
    return request<{ items: CallRecord[]; total: number }>(`/api/calls?${q.toString()}`);
  },

  globalSearch: (q: string, product?: string, limit = 30) =>
    request<{ items: GlobalSearchItem[]; total: number }>(
      `/api/catalog/global-search?q=${encodeURIComponent(q)}&limit=${limit}${product ? `&product=${encodeURIComponent(product)}` : ''}`
    ),
  reloadMeta: () =>
    request<{ ok: boolean; product_count: number; message: string }>('/api/meta/reload', { method: 'POST' }),
  importOpenApi: (payload: { document: string; product_key: string; version?: string; base_url?: string; auth?: GenericAuth | null }) =>
    request<{ ok: boolean; imported_count: number; warnings: string[]; rule: ProductRule }>('/api/openapi/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  debugInvoke: (payload: { product: string; api: string; version?: string; params: Record<string, unknown>; region?: string; credential_id?: string }) =>
    request<{ ok: boolean; duration_ms?: number; result?: string; message?: string; request_id?: string }>('/api/debug/invoke', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

/** 通过 fetch 流式消费 SSE（支持自定义 Authorization header，兼容配置了管理 Token 的场景） */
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
      // SSE 事件以空行 (\n\n 或 \r\n\r\n) 分隔
      let sepIdx: number;
      while ((sepIdx = buf.search(/\r?\n\r?\n/)) !== -1) {
        const chunk = buf.slice(0, sepIdx);
        buf = buf.slice(sepIdx).replace(/^\r?\n\r?\n/, '');
        const dataLines = chunk
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''));
        if (dataLines.length > 0) {
          try {
            const rec = JSON.parse(dataLines.join('\n')) as CallRecord;
            if (rec && rec.id) onRecord(rec);
          } catch {
            // 忽略心跳或非 JSON 数据
          }
        }
      }
    }
    onStatus(false);
  } catch (e: any) {
    if (signal.aborted) return;
    onStatus(false, e?.message || String(e));
  }
}