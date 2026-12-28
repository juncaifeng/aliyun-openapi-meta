import { useEffect, useState } from 'react';
import { Activity, Boxes, Clock, Server, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api } from '../api';
import type { Bootstrap, CallRecord, StatsData } from '../types';
import { Badge, CopyButton, LoadingBlock } from '../components/ui';
import { formatTime, prettyJsonMaybe } from '../utils';

export function getMcpBaseUrl(bootstrap: Bootstrap): string {
  const loc = window.location;
  // Vite dev 模式 (5173) 下，后端 MCP 实际端口在 bootstrap.server.port
  if (loc.port === '5173') {
    return `${loc.protocol}//${loc.hostname}:${bootstrap.server.port}`;
  }
  return loc.origin;
}

export function buildMcpConfigJson(name: string, fullUrl: string, token?: string | null): string {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return JSON.stringify(
    {
      mcpServers: {
        [name]: {
          type: 'http',
          url: fullUrl,
          ...(Object.keys(headers).length ? { headers } : {}),
        },
      },
    },
    null,
    2
  );
}

export function Dashboard({ bootstrap }: { bootstrap: Bootstrap; onNavigate: (t: string) => void }) {
  const [stats, setStats] = useState<StatsData | null>(null);
  const [recent, setRecent] = useState<CallRecord[]>([]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [s, c] = await Promise.all([api.stats(), api.queryCalls({ limit: 6 })]);
        if (active) {
          setStats(s);
          setRecent(c.items);
        }
      } catch {
        // ignore transient
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, []);

  const mcpBase = getMcpBaseUrl(bootstrap);
  const maxHourly = Math.max(1, ...(stats?.hourly.map((h) => h.success + h.error) || [1]));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>已暴露 MCP 工具总数</span>
            <Boxes className="w-4 h-4 text-blue-500" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900">{stats?.tool_total ?? '-'}</div>
          <div className="mt-1 text-xs text-slate-400">{stats?.enabled_profiles ?? 0} 个启用的配置档</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>累计工具调用</span>
            <Activity className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900">{stats?.total_calls ?? '-'}</div>
          <div className="mt-1 text-xs text-slate-500">
            成功率 <span className="font-semibold text-emerald-600">{stats?.success_rate ?? 100}%</span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>平均耗时</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900">{stats?.avg_duration_ms ?? 0}<span className="text-sm font-normal text-slate-400 ml-1">ms</span></div>
          <div className="mt-1 text-xs text-slate-400">正在执行: {stats?.active_calls ?? 0}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>凭证状态</span>
            <Server className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-base font-semibold text-slate-900">
            {bootstrap.env.has_ak_env || bootstrap.credentials.some((c) => c.has_secret) ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700"><CheckCircle2 className="w-4 h-4" /> 已配置凭证</span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-amber-600"><AlertTriangle className="w-4 h-4" /> 未检测到凭证</span>
            )}
          </div>
          <div className="mt-1 text-xs text-slate-400 truncate">默认地域: {bootstrap.env.region || '未指定 (自动)'}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-slate-800">最近 24 小时调用趋势</h3>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-blue-500 inline-block" />成功</span>
              <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-xs bg-rose-500 inline-block" />失败</span>
            </div>
          </div>
          <div className="h-40 flex items-end gap-1.5">
            {(stats?.hourly || []).map((h, i) => {
              const total = h.success + h.error;
              const hPct = Math.round((total / maxHourly) * 100);
              const errPct = total > 0 ? (h.error / total) * 100 : 0;
              return (
                <div key={i} className="flex-1 flex flex-col items-center group h-full justify-end" title={`${h.label}: 成功 ${h.success}, 失败 ${h.error}`}>
                  <div className="w-full flex flex-col justify-end rounded-t-sm overflow-hidden" style={{ height: `${total === 0 ? 2 : Math.max(6, hPct)}%` }}>
                    <div className="bg-rose-500 w-full" style={{ height: `${errPct}%` }} />
                    <div className="bg-blue-500 group-hover:bg-blue-600 w-full flex-1" />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[10px] text-slate-400 mt-2 px-1">
            {stats?.hourly.filter((_, i) => i % 4 === 0).map((h) => <span key={h.label}>{h.label}</span>)}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-800 mb-3">最近调用记录</h3>
          {recent.length === 0 ? (
            <div className="text-xs text-slate-400 py-12 text-center">暂无调用记录<br />在「调用观测」页可在线试调工具</div>
          ) : (
            <div className="space-y-2.5">
              {recent.map((r) => (
                <div key={r.id} className="flex items-center justify-between text-xs border-b border-slate-50 pb-2 last:border-0">
                  <div className="min-w-0">
                    <div className="font-mono font-medium text-slate-800 truncate max-w-[150px]">{r.tool_name}</div>
                    <div className="text-slate-400 text-[10px]">{formatTime(r.timestamp_ms)} · {r.duration_ms}ms</div>
                  </div>
                  <Badge tone={r.success ? 'green' : 'red'}>{r.success ? '成功' : (r.error_code || '失败')}</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
        <h3 className="text-sm font-semibold text-slate-800 mb-1">MCP 客户端接入配置</h3>
        <p className="text-xs text-slate-500 mb-4">将以下配置添加到支持 Streamable HTTP 的 MCP 客户端（Claude Code、Cursor、OpenCode 等）。配置档在网页修改后即时生效，无需重启。</p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {bootstrap.profiles.map((p) => {
            const fullUrl = `${mcpBase}${p.id === 'default' ? '/mcp' : `/mcp/${p.id}`}`;
            const snippet = buildMcpConfigJson(p.id, fullUrl, bootstrap.auth.mcp_auth_token);
            return (
              <div key={p.id} className={`rounded-lg border p-4 ${p.enabled ? 'border-slate-200 bg-slate-50/50' : 'border-slate-200 bg-slate-100 opacity-60'}`}>
                <div className="flex items-center justify-between mb-2">
                  <div className="font-medium text-sm text-slate-800">{p.name} <span className="font-mono text-xs text-slate-500 ml-1">({p.id})</span></div>
                  <Badge tone={p.readonly ? 'green' : 'amber'}>{p.readonly ? '只读' : '可读写'}</Badge>
                </div>
                <div className="flex items-center gap-2 bg-white rounded-md border border-slate-200 px-2.5 py-1.5 mb-2.5">
                  <span className="font-mono text-xs text-slate-600 truncate flex-1">{fullUrl}</span>
                  <CopyButton text={fullUrl} label="复制 URL" small />
                </div>
                <pre className="json-block !text-[11px] !py-2.5 !px-3">{snippet}</pre>
                <div className="mt-2 flex justify-end">
                  <CopyButton text={snippet} label="复制 MCP JSON 配置" small />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export { prettyJsonMaybe };