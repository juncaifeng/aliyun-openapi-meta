import { useEffect, useRef, useState } from 'react';
import { Activity, Pause, Play, RefreshCw, Search, Terminal, PlayCircle } from 'lucide-react';
import { api, streamCallEvents } from '../api';
import type { Bootstrap, CallRecord } from '../types';
import { Badge, Drawer, Toggle } from '../components/ui';
import { formatFullTime, formatTime, prettyJsonMaybe, toast } from '../utils';

export function ObservabilityPage({ bootstrap }: { bootstrap: Bootstrap }) {
  const [items, setItems] = useState<CallRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [profile, setProfile] = useState('__all__');
  const [tool, setTool] = useState('');
  const [success, setSuccess] = useState('__all__');
  const [live, setLive] = useState(true);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<CallRecord | null>(null);
  const [loading, setLoading] = useState(false);

  const limit = 30;

  const load = async () => {
    setLoading(true);
    try {
      const r = await api.queryCalls({ limit, offset, profile, tool, success });
      setItems(r.items);
      setTotal(r.total);
    } catch (e: any) {
      toast(e.message || '加载日志失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [offset, profile, success]);

  useEffect(() => {
    if (!live) return;
    const ctrl = new AbortController();
    setLiveStatus('connecting');
    const onRecord = (rec: CallRecord) => {
      setFreshIds((prev) => new Set(prev).add(rec.id));
      setTotal((t) => t + 1);
      if (offset === 0) {
        setItems((prev) => {
          const filtered =
            (profile === '__all__' || rec.profile === profile || profile === 'debug-console') &&
            (!tool || rec.tool_name.toLowerCase().includes(tool.toLowerCase())) &&
            (success === '__all__' || String(rec.success) === success);
          if (!filtered) return prev;
          return [rec, ...prev].slice(0, limit);
        });
      }
    };
    const onStatus = (connected: boolean, err?: string) => {
      setLiveStatus(connected ? 'connected' : err ? 'error' : 'connecting');
    };
    let cancelled = false;
    const runLoop = async () => {
      while (!ctrl.signal.aborted && !cancelled) {
        await streamCallEvents(onRecord, onStatus, ctrl.signal);
        if (ctrl.signal.aborted || cancelled) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
    };
    runLoop();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [live, offset, profile, tool, success]);

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-52">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={tool}
                onChange={(e) => setTool(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (setOffset(0), load())}
                placeholder="按工具名过滤，回车搜索"
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
          </div>
          <select value={profile} onChange={(e) => { setOffset(0); setProfile(e.target.value); }} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            <option value="__all__">全部配置档</option>
            {bootstrap.profiles.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
            <option value="debug-console">在线调试 (debug-console)</option>
          </select>
          <select value={success} onChange={(e) => { setOffset(0); setSuccess(e.target.value); }} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
            <option value="__all__">全部状态</option>
            <option value="true">仅成功</option>
            <option value="false">仅失败</option>
          </select>
          <button onClick={() => { setOffset(0); load(); }} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className={`inline-flex items-center gap-1.5 text-xs ${liveStatus === 'connected' ? 'text-emerald-600' : liveStatus === 'error' ? 'text-rose-600' : 'text-slate-400'}`}>
            <span className={`w-2 h-2 rounded-full ${liveStatus === 'connected' ? 'bg-emerald-500 animate-pulse' : liveStatus === 'error' ? 'bg-rose-500' : 'bg-slate-300'}`} />
            {liveStatus === 'connected' ? '实时流已连接' : liveStatus === 'error' ? '实时流断开' : '连接中...'}
          </span>
          <button
            onClick={() => setLive(!live)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${live ? 'bg-blue-50 text-blue-700 border border-blue-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}
          >
            {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {live ? '暂停实时' : '开启实时'}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 font-medium">时间</th>
                <th className="px-4 py-3 font-medium">工具 / Action</th>
                <th className="px-4 py-3 font-medium">配置档</th>
                <th className="px-3 py-3 font-medium hidden xl:table-cell">地域</th>
                <th className="px-4 py-3 font-medium">耗时</th>
                <th className="px-4 py-3 font-medium">结果</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-14 text-center text-slate-400">
                    <Activity className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                    暂无调用记录。当 MCP 客户端调用工具时，这里会实时滚动显示。
                  </td>
                </tr>
              ) : (
                items.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className={`cursor-pointer hover:bg-blue-50/50 transition ${freshIds.has(r.id) ? 'row-new' : ''}`}
                  >
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">{formatTime(r.timestamp_ms)}</td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-medium text-slate-800">{r.tool_name}</div>
                      <div className="text-[11px] text-slate-400">{r.action}</div>
                    </td>
                    <td className="px-3 py-3 text-slate-600 max-w-[90px] truncate" title={r.profile}>{r.profile}</td>
                    <td className="px-3 py-3 font-mono text-slate-600 whitespace-nowrap hidden xl:table-cell">{r.region || '-'}</td>
                    <td className="px-4 py-3">
                      <span className={`font-mono whitespace-nowrap ${r.duration_ms > 2000 ? 'text-amber-600 font-semibold' : 'text-slate-700'}`}>{r.duration_ms}ms</span>
                    </td>
                    <td className="px-4 py-3">
                      {r.success ? (
                        <Badge tone="green">成功 {r.http_status || ''}</Badge>
                      ) : (
                        <Badge tone="red" className="max-w-[130px] overflow-hidden" ><span className="truncate block">{r.error_code || '失败'}</span></Badge>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500">
          <span>共 {total} 条记录</span>
          <div className="flex items-center gap-2">
            <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))} className="rounded border border-slate-200 px-2.5 py-1 disabled:opacity-40 hover:bg-slate-50">上一页</button>
            <span>第 {Math.floor(offset / limit) + 1} 页</span>
            <button disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)} className="rounded border border-slate-200 px-2.5 py-1 disabled:opacity-40 hover:bg-slate-50">下一页</button>
          </div>
        </div>
      </div>

      <CallDetailDrawer record={selected} onClose={() => setSelected(null)} bootstrap={bootstrap} onNewCall={load} />
    </div>
  );
}

function CallDetailDrawer({
  record,
  onClose,
  bootstrap,
  onNewCall,
}: {
  record: CallRecord | null;
  onClose: () => void;
  bootstrap: Bootstrap;
  onNewCall: () => void;
}) {
  const [argsText, setArgsText] = useState('{}');
  const [region, setRegion] = useState('');
  const [product, setProduct] = useState('');
  const [apiName, setApiName] = useState('');
  const [running, setRunning] = useState(false);
  const [debugResult, setDebugResult] = useState<string | null>(null);
  const [debugOk, setDebugOk] = useState<boolean | null>(null);

  useEffect(() => {
    if (record) {
      setArgsText(JSON.stringify(record.arguments || {}, null, 2));
      setRegion(record.region || '');
      setProduct(record.product || '');
      setApiName(record.action || '');
      setDebugResult(null);
      setDebugOk(null);
    }
  }, [record]);

  const runDebug = async () => {
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(argsText || '{}');
    } catch (e: any) {
      toast('参数 JSON 格式错误: ' + e.message, 'error');
      return;
    }
    setRunning(true);
    setDebugResult(null);
    try {
      const r = await api.debugInvoke({
        product: product || record?.product || '',
        api: apiName || record?.action || '',
        params,
        region: region || undefined,
      });
      setDebugOk(r.ok);
      setDebugResult(r.ok ? prettyJsonMaybe(r.result) : (r.message || '调用失败'));
      onNewCall();
    } catch (e: any) {
      setDebugOk(false);
      setDebugResult(e.message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Drawer open={!!record} title={record ? `调用详情 · ${record.tool_name}` : ''} onClose={onClose}>
      {record && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs bg-slate-50 rounded-lg p-3.5 border border-slate-100">
            <div><div className="text-slate-400">时间</div><div className="font-medium text-slate-800 mt-0.5">{formatFullTime(record.timestamp_ms)}</div></div>
            <div><div className="text-slate-400">耗时</div><div className="font-mono font-semibold text-slate-800 mt-0.5">{record.duration_ms} ms</div></div>
            <div><div className="text-slate-400">状态</div><div className="mt-0.5"><Badge tone={record.success ? 'green' : 'red'}>{record.success ? `成功 (${record.http_status})` : record.error_code || '失败'}</Badge></div></div>
            <div><div className="text-slate-400">产品与版本</div><div className="font-mono text-slate-700 mt-0.5">{record.product} @ {record.version}</div></div>
            <div><div className="text-slate-400">Action</div><div className="font-mono text-slate-700 mt-0.5">{record.action}</div></div>
            <div><div className="text-slate-400">RequestId</div><div className="font-mono text-[10px] text-slate-600 mt-0.5 break-all">{record.request_id || '-'}</div></div>
          </div>

          <div>
            <div className="text-xs font-semibold text-slate-700 mb-1.5">调用参数（已自动脱敏）</div>
            <pre className="json-block">{JSON.stringify(record.arguments, null, 2)}</pre>
          </div>

          <div>
            <div className="text-xs font-semibold text-slate-700 mb-1.5">{record.success ? '返回结果预览' : '错误详情'}</div>
            <pre className="json-block max-h-[420px]">{prettyJsonMaybe(record.response_preview)}</pre>
          </div>

          <div className="border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Terminal className="w-3.5 h-3.5 text-blue-600" /> 参数重放 / 在线调试
              </div>
              <Badge tone="amber">调试调用同样计入观测日志</Badge>
            </div>
            <div className="grid grid-cols-3 gap-2 mb-2">
              <input value={product} onChange={(e) => setProduct(e.target.value)} placeholder="产品 code (如 ecs)" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
              <input value={apiName} onChange={(e) => setApiName(e.target.value)} placeholder="API 名 (如 DescribeInstances)" className="col-span-2 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
            </div>
            <div className="mb-2 flex items-center gap-2">
              <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="地域（可选，如 cn-hangzhou）" className="w-1/2 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
              <button
                onClick={runDebug}
                disabled={running}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white"
              >
                <PlayCircle className="w-3.5 h-3.5" /> {running ? '调用中...' : '执行调用'}
              </button>
            </div>
            <textarea
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              rows={6}
              className="w-full rounded-lg border border-slate-300 p-2.5 font-mono text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500/30"
            />
            {debugResult && (
              <div className="mt-2">
                <div className={`text-xs font-medium mb-1 ${debugOk ? 'text-emerald-600' : 'text-rose-600'}`}>{debugOk ? '✓ 调用成功' : '✕ 调用失败'}</div>
                <pre className="json-block max-h-60">{debugResult}</pre>
              </div>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}