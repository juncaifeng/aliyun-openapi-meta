import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, streamCallEvents } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { CallRecord } from '../types';
import { Icon } from '../components/Icon';
import { formatTime } from '../utils';

interface FilterShape {
  profile: string;
  success: string;
  tool: string;
  errorCode: string;
}

interface BookmarkItem {
  id: string;
  name: string;
  f: FilterShape;
  builtin?: boolean;
}

const BUILTIN_BOOKMARKS: BookmarkItem[] = [
  { id: 'bm-fail', name: '仅看失败', builtin: true, f: { profile: '__all__', success: 'false', tool: '', errorCode: '' } },
  { id: 'bm-debug', name: '在线调试记录', builtin: true, f: { profile: 'debug-console', success: '__all__', tool: '', errorCode: '' } },
  { id: 'bm-instance', name: '实例相关工具', builtin: true, f: { profile: '__all__', success: '__all__', tool: 'instance', errorCode: '' } },
];

const BM_STORAGE_KEY = 'amcp-obs-bookmarks-v1';
const PAGE_SIZE = 20;

function loadCustomBookmarks(): BookmarkItem[] {
  try {
    const raw = localStorage.getItem(BM_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && x.f);
  } catch { return []; }
}

function saveCustomBookmarks(items: BookmarkItem[]) {
  try {
    localStorage.setItem(BM_STORAGE_KEY, JSON.stringify(items.map(({ id, name, f }) => ({ id, name, f }))));
  } catch { /* ignore */ }
}

function sameFilter(a: FilterShape, b: FilterShape): boolean {
  return a.profile === b.profile && a.success === b.success && a.tool.trim() === b.tool.trim() && a.errorCode === b.errorCode;
}

export function ObservabilityPage() {
  const { bootstrap, setCallDrawer, callsRevision } = useConsole();

  const [toolInput, setToolInput] = useState('');
  const [debouncedTool, setDebouncedTool] = useState('');
  const [profile, setProfile] = useState('__all__');
  const [success, setSuccess] = useState('__all__');
  const [errorCode, setErrorCode] = useState('');
  const [page, setPage] = useState(1);

  const [records, setRecords] = useState<CallRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [errorCodes, setErrorCodes] = useState<{ code: string; count: number }[]>([]);
  const [loading, setLoading] = useState(false);

  const [livePaused, setLivePaused] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [sseNote, setSseNote] = useState<string>('正在连接实时流...');
  const [newIds, setNewIds] = useState<Record<string, boolean>>({});

  const [customBms, setCustomBms] = useState<BookmarkItem[]>(loadCustomBookmarks);
  const [bmFormOpen, setBmFormOpen] = useState(false);
  const [bmName, setBmName] = useState('');

  // 防抖服务端工具过滤 + 本地即时过滤双保险
  useEffect(() => {
    const t = setTimeout(() => setDebouncedTool(toolInput), 180);
    return () => clearTimeout(t);
  }, [toolInput]);

  const latestQueryRef = useRef(0);
  const fetchList = useCallback(async () => {
    const qid = ++latestQueryRef.current;
    setLoading(true);
    try {
      const r = await api.queryCalls({
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
        profile: profile === '__all__' ? undefined : profile,
        success: success === '__all__' ? undefined : success,
        tool: debouncedTool.trim() || undefined,
        error_code: errorCode || undefined,
      });
      if (qid === latestQueryRef.current) {
        setRecords(r.items);
        setTotal(r.total);
        setErrorCodes(r.error_codes || []);
      }
    } catch { /* 401 等由全局处理 */ } finally {
      if (qid === latestQueryRef.current) setLoading(false);
    }
  }, [page, profile, success, debouncedTool, errorCode]);

  useEffect(() => {
    fetchList();
  }, [fetchList, callsRevision]);

  // Dashboard「查看失败记录」等外部预设筛选事件
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      if (d.success !== undefined) setSuccess(d.success || '__all__');
      if (d.profile !== undefined) setProfile(d.profile || '__all__');
      if (d.tool !== undefined) setToolInput(d.tool || '');
      if (d.errorCode !== undefined) setErrorCode(d.errorCode || '');
      setPage(1);
    };
    window.addEventListener('obs-preset-filter', h);
    return () => window.removeEventListener('obs-preset-filter', h);
  }, []);

  // SSE 实时流（自动重连，暂停时断开，最新过滤条件通过 ref 读取）
  const filterRef = useRef({ page, profile, success, toolInput, errorCode });
  filterRef.current = { page, profile, success, toolInput, errorCode };

  useEffect(() => {
    if (livePaused) {
      setSseConnected(false);
      setSseNote('实时流已暂停');
      return;
    }
    let active = true;
    const ctrl = new AbortController();
    let reconnectTimer: number | null = null;
    let retryDelay = 1500;

    const connect = async () => {
      if (!active || ctrl.signal.aborted) return;
      await streamCallEvents(
        (rec) => {
          if (!active) return;
          retryDelay = 1500;
          const f = filterRef.current;
          setTotal((t) => t + 1);
          if (!rec.success && rec.error_code) {
            setErrorCodes((prev) => {
              const found = prev.find((e) => e.code === rec.error_code);
              if (found) return prev.map((e) => (e.code === rec.error_code ? { ...e, count: e.count + 1 } : e));
              return [{ code: rec.error_code!, count: 1 }, ...prev].slice(0, 8);
            });
          }
          if (f.page !== 1) return;
          // 按当前筛选条件决定是否插入当前页
          if (f.profile !== '__all__' && rec.profile !== f.profile) return;
          if (f.success !== '__all__' && String(rec.success) !== f.success) return;
          if (f.errorCode && rec.error_code !== f.errorCode) return;
          if (f.toolInput.trim() && !`${rec.tool_name} ${rec.action} ${rec.product}`.toLowerCase().includes(f.toolInput.trim().toLowerCase())) return;

          setRecords((prev) => {
            if (prev.some((r) => r.id === rec.id)) return prev;
            return [rec, ...prev].slice(0, PAGE_SIZE);
          });
          setNewIds((prev) => ({ ...prev, [rec.id]: true }));
          setTimeout(() => {
            setNewIds((prev) => {
              const n = { ...prev };
              delete n[rec.id];
              return n;
            });
          }, 1900);
        },
        (connected, errMsg) => {
          if (!active) return;
          setSseConnected(connected);
          if (connected) setSseNote('实时流已连接（SSE）');
          else setSseNote(errMsg ? `实时流断开（${errMsg}），${Math.round(retryDelay / 1000)}s 后自动重连...` : `实时流连接中断，${Math.round(retryDelay / 1000)}s 后自动重连...`);
        },
        ctrl.signal
      );
      if (active && !ctrl.signal.aborted) {
        reconnectTimer = window.setTimeout(() => {
          retryDelay = Math.min(retryDelay * 1.5, 10000);
          connect();
        }, retryDelay);
      }
    };
    connect();

    return () => {
      active = false;
      ctrl.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [livePaused]);

  const currentFilter: FilterShape = { profile, success, tool: toolInput, errorCode };
  const allBookmarks = [...BUILTIN_BOOKMARKS, ...customBms];

  const applyBookmark = (bm: BookmarkItem) => {
    setProfile(bm.f.profile);
    setSuccess(bm.f.success);
    setToolInput(bm.f.tool);
    setDebouncedTool(bm.f.tool);
    setErrorCode(bm.f.errorCode);
    setPage(1);
  };

  const resetFilters = () => {
    setToolInput(''); setDebouncedTool('');
    setProfile('__all__'); setSuccess('__all__'); setErrorCode('');
    setPage(1);
  };

  const saveBookmark = () => {
    const name = bmName.trim();
    if (!name) return;
    const item: BookmarkItem = { id: `bm-${Date.now().toString(36)}`, name: name.slice(0, 24), f: currentFilter };
    const next = [...customBms, item];
    setCustomBms(next);
    saveCustomBookmarks(next);
    setBmName('');
    setBmFormOpen(false);
  };

  const removeBookmark = (id: string) => {
    const next = customBms.filter((b) => b.id !== id);
    setCustomBms(next);
    saveCustomBookmarks(next);
  };

  // 当前页即时工具名二次过滤（在服务端返回基础上做到按键即时响应）
  const visibleRecords = useMemo(() => {
    const q = toolInput.trim().toLowerCase();
    if (!q) return records;
    return records.filter((r) => `${r.tool_name} ${r.action} ${r.product}`.toLowerCase().includes(q));
  }, [records, toolInput]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filteredSuccessCount = visibleRecords.filter((r) => r.success).length;
  const rateText = visibleRecords.length > 0 ? `${Math.round((filteredSuccessCount / visibleRecords.length) * 100)}%` : '—';
  const maxDur = Math.max(1, ...visibleRecords.map((r) => r.duration_ms));

  const profileOptions = [
    ...(bootstrap?.profiles || []).map((p) => ({ id: p.id, label: `${p.name} (${p.id})` })),
    { id: 'debug-console', label: '在线调试 (debug-console)' },
  ];

  const activeTags: { key: string; label: string; clear: () => void }[] = [];
  if (profile !== '__all__') activeTags.push({ key: 'pf', label: `配置档：${profile}`, clear: () => { setProfile('__all__'); setPage(1); } });
  if (success !== '__all__') activeTags.push({ key: 'sc', label: `状态：${success === 'true' ? '仅成功' : '仅失败'}`, clear: () => { setSuccess('__all__'); setPage(1); } });
  if (errorCode) activeTags.push({ key: 'ec', label: `错误码：${errorCode}`, clear: () => { setErrorCode(''); setPage(1); } });
  if (toolInput.trim()) activeTags.push({ key: 'tl', label: `工具关键词：${toolInput.trim()}`, clear: () => { setToolInput(''); setPage(1); } });

  const durColor = (r: CallRecord) => (!r.success ? 'var(--chart-red)' : r.duration_ms > 800 ? 'var(--amber-text)' : 'var(--chart-blue)');

  return (
    <div className="page-stack" style={{ gap: 12 } as any}>
      <div className="filter-bar">
        <div className="filter-group">
          <div className="search-box">
            <Icon name="search" size={14} />
            <input
              type="search"
              className="input"
              style={{ paddingLeft: 30, minWidth: 210 }}
              placeholder="按工具名过滤（即时匹配）"
              value={toolInput}
              onChange={(e) => { setToolInput(e.target.value); setPage(1); }}
              aria-label="按工具名过滤"
            />
          </div>
          <select className="select" aria-label="按配置档筛选" value={profile} onChange={(e) => { setProfile(e.target.value); setPage(1); }}>
            <option value="__all__">全部配置档</option>
            {profileOptions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <select className="select" aria-label="按调用状态筛选" value={success} onChange={(e) => { setSuccess(e.target.value); setPage(1); }}>
            <option value="__all__">全部状态</option>
            <option value="true">仅成功</option>
            <option value="false">仅失败</option>
          </select>
          <button type="button" className="btn btn-outline btn-sm" onClick={resetFilters}>清空筛选</button>
        </div>

        <div className="od-cluster" style={{ '--od-gap': '10px' } as any}>
          <span className="od-row" style={{ '--od-gap': '6px', fontSize: 12.5, color: livePaused ? 'var(--text-3)' : sseConnected ? 'var(--green-text)' : 'var(--amber-text)' } as any} role="status">
            <span className={`live-dot ${livePaused || !sseConnected ? 'paused' : ''}`} style={!sseConnected && !livePaused ? { background: 'var(--amber-text)' } : undefined} />
            {livePaused ? '实时已暂停' : sseNote}
          </span>
          <button
            type="button"
            className={`btn btn-sm ${livePaused ? 'btn-primary' : 'btn-soft'}`}
            aria-pressed={!livePaused}
            onClick={() => setLivePaused(!livePaused)}
          >
            <Icon name={livePaused ? 'play' : 'pause'} size={12} /> {livePaused ? '恢复实时' : '暂停实时'}
          </button>
        </div>
      </div>

      <div className="bookmark-bar" style={{ padding: '0 2px' }}>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>筛选书签：</span>
        {allBookmarks.map((bm) => {
          const active = sameFilter(currentFilter, bm.f);
          return (
            <span key={bm.id} className="bm-chip" aria-pressed={active}>
              <button type="button" className="bm-apply" aria-pressed={active} onClick={() => applyBookmark(bm)}>{bm.name}</button>
              {!bm.builtin && (
                <button type="button" className="bm-remove" onClick={() => removeBookmark(bm.id)} aria-label={`删除书签 ${bm.name}`} title="删除该书签">×</button>
              )}
            </span>
          );
        })}
        {!bmFormOpen ? (
          <button type="button" className="btn btn-sm btn-outline" style={{ height: 26, fontSize: 11.5 }} onClick={() => setBmFormOpen(true)}>+ 保存当前筛选</button>
        ) : (
          <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
            <input
              type="text"
              className="input"
              style={{ height: 28, minHeight: 28, fontSize: 12, width: 160 }}
              placeholder="给这个筛选起名"
              value={bmName}
              autoFocus
              onChange={(e) => setBmName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') saveBookmark(); }}
              aria-label="书签名称"
            />
            <button type="button" className="btn btn-sm btn-primary" style={{ height: 28 }} disabled={!bmName.trim()} onClick={saveBookmark}>保存</button>
            <button type="button" className="btn btn-sm btn-ghost" style={{ height: 28 }} onClick={() => { setBmFormOpen(false); setBmName(''); }}>取消</button>
          </div>
        )}
      </div>

      <div className="od-stack" style={{ '--od-gap': '8px' } as any}>
        <div className="od-cluster" style={{ '--od-gap': '8px', padding: '0 2px', flexWrap: 'wrap' } as any}>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>错误码聚合（点击筛选）：</span>
          {errorCodes.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>暂无错误记录</span>
          ) : (
            errorCodes.map((ec) => (
              <button
                key={ec.code}
                type="button"
                className="err-pill"
                aria-pressed={errorCode === ec.code}
                title={`筛选错误码 ${ec.code}`}
                onClick={() => { setErrorCode(errorCode === ec.code ? '' : ec.code); setPage(1); }}
              >
                {ec.code} <span>×{ec.count}</span>
              </button>
            ))
          )}
        </div>

        {activeTags.length > 0 && (
          <div className="obs-active-tags" aria-label="当前生效筛选">
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>生效筛选：</span>
            {activeTags.map((t) => (
              <span key={t.key} className="chip" style={{ background: 'var(--brand-soft)', borderColor: 'var(--brand-border)', color: 'var(--brand-hover)', fontSize: 12 }}>
                {t.label}
                <button type="button" className="chip-remove" onClick={t.clear} aria-label={`移除筛选 ${t.label}`}>×</button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div id="obs-table-region" style={{ opacity: loading ? 0.75 : 1, transition: 'opacity 120ms' }}>
        {visibleRecords.length === 0 ? (
          <div className="panel">
            <div className="panel-body" style={{ textAlign: 'center', padding: '36px 16px' }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 6 }}>没有匹配的调用记录</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-3)', marginBottom: 14 }}>调整筛选条件，或前往「配置档与工具」进行在线试调以产生真实调用。</div>
              <button type="button" className="btn btn-sm btn-outline" onClick={resetFilters}>清空全部筛选</button>
            </div>
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="tbl" aria-label="工具调用记录">
                <thead>
                  <tr>
                    <th>时间</th><th>配置档</th><th>工具名称</th><th>调用状态</th><th>HTTP</th><th>耗时</th><th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRecords.map((r, idx) => (
                    <tr
                      key={r.id}
                      className={`row-clickable ${newIds[r.id] ? 'row-new' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setCallDrawer({ list: visibleRecords, index: idx })}
                    >
                      <td className="mono" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatTime(r.timestamp_ms)}</td>
                      <td><code className="mono" style={{ fontSize: 12, color: 'var(--text-2)' }}>{r.profile}</code></td>
                      <td><code className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)' }}>{r.tool_name}</code></td>
                      <td>
                        {r.success ? (
                          <span className="badge badge-green">成功</span>
                        ) : (
                          <span className="badge badge-red" title={r.error_code || '调用失败'}>{r.error_code || '失败'}</span>
                        )}
                      </td>
                      <td className="mono" style={{ fontSize: 12, color: 'var(--text-2)' }}>{r.http_status ?? '—'}</td>
                      <td>
                        <span className="od-row" style={{ '--od-gap': '8px', flexWrap: 'nowrap' } as any}>
                          <span className="dur-track">
                            <span className="dur-fill" style={{ width: `${Math.max(4, Math.round((r.duration_ms / maxDur) * 100))}%`, background: durColor(r) }} />
                          </span>
                          <span className="mono od-nowrap" style={{ fontSize: 12 }}>{r.duration_ms}ms</span>
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={(e) => { e.stopPropagation(); setCallDrawer({ list: visibleRecords, index: idx }); }}>
                          详情 / 重放
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="obs-card-stream" style={{ marginTop: 4 }}>
              {visibleRecords.map((r, idx) => (
                <button key={r.id} type="button" className={`obs-m-card ${newIds[r.id] ? 'row-new' : ''}`} onClick={() => setCallDrawer({ list: visibleRecords, index: idx })}>
                  <div className="od-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' } as any}>
                    <code className="mono" style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', wordBreak: 'break-all', textAlign: 'left' }}>{r.tool_name}</code>
                    {r.success ? <span className="badge badge-green">成功</span> : <span className="badge badge-red">{r.error_code || '失败'}</span>}
                  </div>
                  <div className="od-cluster" style={{ '--od-gap': '8px', marginTop: 8, fontSize: 12, color: 'var(--text-3)' } as any}>
                    <span>配置档：<span className="mono">{r.profile}</span></span>
                    <span>· HTTP <span className="mono">{r.http_status ?? '—'}</span></span>
                    <span>· <span className="mono">{r.duration_ms}ms</span></span>
                    <span>· <span className="mono">{formatTime(r.timestamp_ms)}</span></span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--brand-soft-text)', marginTop: 8, fontWeight: 600 }}>查看详情与重放 →</div>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="pagination">
          <span>
            共匹配 <strong className="mono">{total}</strong> 条记录{toolInput.trim() && toolInput.trim() !== debouncedTool.trim() ? '（筛选更新中）' : ''} · 当前页成功率 <strong className="mono">{rateText}</strong> · 点击行可用 J/K 巡检
          </span>
          <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
            <button type="button" className="btn btn-sm btn-outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
            <span className="mono" style={{ padding: '0 8px', color: 'var(--text-2)' }}>第 {page} / {totalPages} 页</span>
            <button type="button" className="btn btn-sm btn-outline" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>下一页</button>
          </div>
        </div>
      </div>
    </div>
  );
}