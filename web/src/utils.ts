import type { CallRecord, Profile, ProfileSummary } from './types';

export function toast(message: string, kind: 'success' | 'error' | 'info' = 'success') {
  window.dispatchEvent(new CustomEvent('console-toast', { detail: { message, kind } }));
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatFullTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${formatTime(ms)}`;
}

export function timeAgo(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return '刚刚';
  return durationHuman(ms) + '前';
}

export function durationHuman(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `刚刚`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
  const h = Math.floor(sec / 3600);
  if (h < 24) return `${h} 小时 ${Math.floor((sec % 3600) / 60)} 分`;
  return `${Math.floor(h / 24)} 天`;
}

/** 脱敏文本中残留的云签名/密钥查询参数（保护历史日志与网络报错展示） */
export function redactTextSecrets(text?: string | null): string {
  if (!text) return '';
  return text
    .replace(/([?&](?:Signature|AccessKeyId|SecurityToken|SignatureNonce)=)[^&\s)"']+/gi, '$1***')
    .replace(/(Authorization:\s*Bearer\s+)[A-Za-z0-9._-]+/gi, '$1******');
}

export function prettyJsonMaybe(text?: string | null): string {
  if (!text) return '';
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

export function wildcardMatch(pattern: string, text: string): boolean {
  if (pattern === '*') return true;
  const p = pattern, t = text;
  let i = 0, j = 0, starIdx = -1, matchIdx = 0;
  while (j < t.length) {
    if (i < p.length && (p[i] === '?' || p[i] === t[j])) { i++; j++; }
    else if (i < p.length && p[i] === '*') { starIdx = i; matchIdx = j; i++; }
    else if (starIdx !== -1) { i = starIdx + 1; matchIdx++; j = matchIdx; }
    else return false;
  }
  while (i < p.length && p[i] === '*') i++;
  return i === p.length;
}

export function toKebab(s: string): string {
  return s.replace(/_/g, '-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

export function redactObj(val: any): any {
  if (Array.isArray(val)) return val.map(redactObj);
  if (val && typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      const lk = k.toLowerCase();
      if (lk.includes('secret') || lk.includes('token') || lk.includes('password') || lk.includes('api_key') || lk.includes('authorization') || lk.includes('accesskey')) {
        out[k] = v === null || v === undefined ? v : '******';
      } else {
        out[k] = redactObj(v);
      }
    }
    return out;
  }
  return val;
}

export function summarizeDraftDiff(online: Profile | undefined, draft: Profile): string[] {
  if (!online) return [`新建配置档草稿「${draft.name || draft.id}」（尚未写入服务端）`];
  const out: string[] = [];
  if (online.readonly !== draft.readonly) out.push(`只读安全闸：${online.readonly ? '开启' : '关闭'} → ${draft.readonly ? '开启' : '关闭'}`);
  if (online.expose_mode !== draft.expose_mode) out.push(`工具暴露模式：${online.expose_mode} → ${draft.expose_mode}`);
  if (online.hybrid_flat_count !== draft.hybrid_flat_count) out.push(`hybrid 平铺数：${online.hybrid_flat_count} → ${draft.hybrid_flat_count}`);
  if ((online.default_region || '') !== (draft.default_region || '')) out.push(`默认地域：${online.default_region || '自动'} → ${draft.default_region || '自动'}`);
  if ((online.credential_id || '') !== (draft.credential_id || '')) out.push('绑定凭证已调整');
  if (online.max_output_kb !== draft.max_output_kb) out.push(`单次返回上限：${online.max_output_kb} KB → ${draft.max_output_kb} KB`);
  if (online.enabled !== draft.enabled) out.push(`启用状态：${online.enabled ? '启用' : '停用'} → ${draft.enabled ? '启用' : '停用'}`);
  if (JSON.stringify(online.products) !== JSON.stringify(draft.products)) {
    const removed = online.products.filter((op) => !draft.products.some((np) => np.product === op.product)).map((x) => x.product);
    const added = draft.products.filter((np) => !online.products.some((op) => np.product === op.product)).map((x) => x.product);
    if (removed.length) out.push(`移除产品规则：${removed.join(', ')}`);
    if (added.length) out.push(`新增产品规则：${added.join(', ')}`);
    if (!removed.length && !added.length) out.push('调整了白名单接口匹配/排除规则或第三方参数');
  }
  if (online.description !== draft.description) out.push('用途说明已修改');
  return out.length ? out : ['配置参数微调'];
}

/** JSON 字段级对比（忽略每次都变的 RequestId），返回变更摘要行 */
export function diffJsonFields(oldText?: string | null, newText?: string | null): { kind: '+' | '-' | '~'; path: string; before?: string; after?: string }[] {
  const IGNORE = new Set(['RequestId', 'requestId', 'request_id', 'SignatureNonce', 'Timestamp']);
  const parse = (t?: string | null): any => {
    if (!t) return undefined;
    try { return JSON.parse(t); } catch { return t; }
  };
  const flatten = (obj: any, prefix = '', depth = 0, out: Record<string, string> = {}): Record<string, string> => {
    if (obj === null || typeof obj !== 'object' || depth > 4) {
      out[prefix || '$'] = typeof obj === 'string' ? obj : JSON.stringify(obj);
      return out;
    }
    const keys = Array.isArray(obj) ? obj.map((_, i) => String(i)) : Object.keys(obj);
    for (const k of keys) {
      if (IGNORE.has(k)) continue;
      const path = prefix ? (Array.isArray(obj) ? `${prefix}[${k}]` : `${prefix}.${k}`) : k;
      flatten(obj[k], path, depth + 1, out);
    }
    return out;
  };
  const a = flatten(parse(oldText));
  const b = flatten(parse(newText));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const rows: { kind: '+' | '-' | '~'; path: string; before?: string; after?: string }[] = [];
  for (const k of Array.from(keys).sort()) {
    if (!(k in a)) rows.push({ kind: '+', path: k, after: b[k] });
    else if (!(k in b)) rows.push({ kind: '-', path: k, before: a[k] });
    else if (a[k] !== b[k]) rows.push({ kind: '~', path: k, before: a[k], after: b[k] });
  }
  return rows;
}

export function mcpBaseUrl(port: number): string {
  const loc = window.location;
  if (loc.port === '5173') return `${loc.protocol}//${loc.hostname}:${port}`;
  return loc.origin;
}
