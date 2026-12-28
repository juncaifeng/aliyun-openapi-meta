import { useState } from 'react';
import { ShieldCheck, RefreshCw, Save, KeyRound } from 'lucide-react';
import { api, setAdminToken, getAdminToken } from '../api';
import type { Bootstrap, ObservabilityConfig } from '../types';
import { CopyButton, Toggle } from '../components/ui';
import { toast } from '../utils';

function randomToken(): string {
  const arr = new Uint8Array(24);
  crypto.getRandomValues(arr);
  return 'sk-' + Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function SettingsPage({
  bootstrap,
  onRefresh,
}: {
  bootstrap: Bootstrap;
  onRefresh: () => Promise<void>;
}) {
  const [newAdminToken, setNewAdminToken] = useState('');
  const [mcpTokenInput, setMcpTokenInput] = useState(bootstrap.auth.mcp_auth_token || '');
  const [allowedHosts, setAllowedHosts] = useState(bootstrap.allowed_hosts.join(', '));
  const [obs, setObs] = useState<ObservabilityConfig>(bootstrap.observability);
  const [saving, setSaving] = useState(false);

  const saveTokens = async (payload: Record<string, unknown>, nextLocalAdminToken?: string) => {
    setSaving(true);
    try {
      const r = await api.updateSettings(payload);
      if (nextLocalAdminToken !== undefined) {
        setAdminToken(nextLocalAdminToken);
      }
      toast('安全设置已保存并立即生效');
      await onRefresh();
    } catch (e: any) {
      toast(e.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* 安全状态提示 */}
      <div className={`rounded-xl border p-4 flex items-start gap-3 ${!bootstrap.server.loopback && (!bootstrap.auth.admin_auth_enabled || !bootstrap.auth.mcp_auth_enabled) ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}`}>
        <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0" />
        <div className="text-xs leading-relaxed">
          <div className="font-semibold text-sm mb-1">安全状态概览</div>
          <ul className="list-disc pl-4 space-y-1">
            <li>监听地址：<code className="font-mono">{bootstrap.server.host}:{bootstrap.server.port}</code> {bootstrap.server.loopback ? '（仅本机可访问）' : '（非本机监听，外部网络可访问）'}</li>
            <li>管理后台鉴权：{bootstrap.auth.admin_auth_enabled ? <span className="font-semibold">已开启</span> : <span className="font-semibold text-rose-600">未开启（任何访问者都能改配置）</span>}</li>
            <li>MCP HTTP 接口鉴权：{bootstrap.auth.mcp_auth_enabled ? <span className="font-semibold">已开启 Bearer Token</span> : <span className="font-semibold text-amber-700">未开启</span>}</li>
          </ul>
          {!bootstrap.server.loopback && <p className="mt-2 font-medium">当前为非本机监听（如 Docker / 服务器部署），强烈建议同时开启「管理后台 Token」和「MCP 访问 Token」。</p>}
        </div>
      </div>

      {/* 管理后台 Token */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-slate-800 text-sm"><KeyRound className="w-4 h-4 text-blue-600" /> 管理后台访问 Token</div>
          <span className="text-xs text-slate-500">{bootstrap.auth.admin_auth_enabled ? '当前已启用' : '当前未启用'}</span>
        </div>
        <p className="text-xs text-slate-500">开启后，浏览器访问本控制台需要输入该 Token，所有 <code className="font-mono">/api/*</code> 请求均需携带 Authorization: Bearer 头。当前浏览器已保存 Token {getAdminToken() ? '已存在' : '为空'}。</p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newAdminToken}
            onChange={(e) => setNewAdminToken(e.target.value)}
            placeholder="输入新的管理 Token（建议 24 位以上随机串）"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
          <button onClick={() => setNewAdminToken(randomToken())} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
            <RefreshCw className="w-3.5 h-3.5" /> 随机生成
          </button>
        </div>
        {newAdminToken && (
          <div className="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 border border-slate-200 text-xs">
            <span className="font-mono break-all">新 Token 预览: {newAdminToken}</span>
            <CopyButton text={newAdminToken} small label="复制保存" />
          </div>
        )}
        <div className="flex items-center gap-2 pt-1">
          <button
            disabled={saving || !newAdminToken.trim()}
            onClick={() => saveTokens({ admin_token: newAdminToken.trim() }, newAdminToken.trim()).then(() => setNewAdminToken(''))}
            className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 px-3.5 py-2 text-xs font-medium text-white"
          >
            保存管理 Token（保存后自动在本浏览器登录）
          </button>
          {bootstrap.auth.admin_auth_enabled && (
            <button
              disabled={saving}
              onClick={() => saveTokens({ clear_admin_token: true }, '')}
              className="rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 px-3 py-2 text-xs font-medium"
            >
              关闭管理 Token 鉴权
            </button>
          )}
        </div>
      </section>

      {/* MCP 访问 Token */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="font-semibold text-slate-800 text-sm">MCP HTTP 接入 Bearer Token</div>
          <span className="text-xs text-slate-500">{bootstrap.auth.mcp_auth_enabled ? '当前已启用' : '当前未启用'}</span>
        </div>
        <p className="text-xs text-slate-500">客户端连接 <code className="font-mono">/mcp</code> 或 <code className="font-mono">/mcp/&#123;配置档&#125;</code> 时需要携带此 Token。修改后下一次请求立即生效，无需重启服务。</p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={mcpTokenInput}
            onChange={(e) => setMcpTokenInput(e.target.value)}
            placeholder="MCP Bearer Token"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
          <CopyButton text={mcpTokenInput} label="复制 Token" />
          <button onClick={() => setMcpTokenInput(randomToken())} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
            <RefreshCw className="w-3.5 h-3.5" /> 随机生成
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={saving || !mcpTokenInput.trim()}
            onClick={() => saveTokens({ mcp_auth_token: mcpTokenInput.trim() })}
            className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 px-3.5 py-2 text-xs font-medium text-white"
          >
            保存 MCP Token
          </button>
          {bootstrap.auth.mcp_auth_enabled && (
            <button
              disabled={saving}
              onClick={() => { setMcpTokenInput(''); saveTokens({ clear_mcp_auth_token: true }); }}
              className="rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 px-3 py-2 text-xs font-medium"
            >
              关闭 MCP 鉴权
            </button>
          )}
        </div>
      </section>

      {/* 其他设置 */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="font-semibold text-slate-800 text-sm">Host 白名单与观测参数</div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">MCP 允许的 Host 头（逗号分隔，防 DNS Rebinding；留空则由监听地址自动处理）</label>
          <input value={allowedHosts} onChange={(e) => setAllowedHosts(e.target.value)} placeholder="如 localhost, 192.168.1.10, mcp.example.com" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">最大保留调用日志条数</label>
            <input type="number" min={100} value={obs.max_records} onChange={(e) => setObs({ ...obs, max_records: Number(e.target.value) || 50000 })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">单次响应预览保存上限 (KB)</label>
            <input type="number" min={1} value={obs.response_preview_kb} onChange={(e) => setObs({ ...obs, response_preview_kb: Number(e.target.value) || 8 })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
        </div>
        <Toggle label="在观测日志中记录工具返回内容" description="关闭后只记录耗时、状态码和参数（参数中的敏感字段始终会脱敏）" checked={obs.record_response} onChange={(v) => setObs({ ...obs, record_response: v })} />
        <div className="flex justify-end pt-2">
          <button
            onClick={() => saveTokens({ allowed_hosts: allowedHosts.split(',').map((s) => s.trim()).filter(Boolean), observability: obs })}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white"
          >
            <Save className="w-3.5 h-3.5" /> 保存全部设置
          </button>
        </div>
      </section>
    </div>
  );
}