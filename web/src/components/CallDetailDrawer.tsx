import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import { OdDialog, CopyBtn } from './Primitives';
import { Icon } from './Icon';
import { diffJsonFields, formatFullTime, prettyJsonMaybe, redactObj, redactTextSecrets, toast } from '../utils';

export function CallDetailDrawer() {
  const { callDrawer, setCallDrawer, setTab, bumpCallsRevision, bootstrap } = useConsole();
  const open = !!callDrawer && callDrawer.list.length > 0 && callDrawer.index >= 0 && callDrawer.index < callDrawer.list.length;
  const rec = open ? callDrawer!.list[callDrawer!.index] : null;

  const [paramsText, setParamsText] = useState('{}');
  const [region, setRegion] = useState('');
  const [running, setRunning] = useState(false);
  const [replay, setReplay] = useState<{ ok: boolean; statusText: string; resultText: string } | null>(null);

  useEffect(() => {
    if (rec) {
      setParamsText(JSON.stringify(redactObj(rec.arguments || {}), null, 2));
      setRegion(rec.region || '');
      setReplay(null);
    }
  }, [rec?.id]);

  const goPrev = () => {
    if (callDrawer && callDrawer.index > 0) setCallDrawer({ ...callDrawer, index: callDrawer.index - 1 });
  };
  const goNext = () => {
    if (callDrawer && callDrawer.index < callDrawer.list.length - 1) setCallDrawer({ ...callDrawer, index: callDrawer.index + 1 });
  };

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      const openDlgs = document.querySelectorAll('dialog[open]');
      if (openDlgs.length > 1) return; // 抽屉非最顶层弹窗时不响应快捷键
      if (e.key === 'j' || e.key === 'J') { e.preventDefault(); goNext(); }
      if (e.key === 'k' || e.key === 'K') { e.preventDefault(); goPrev(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, callDrawer]);

  const runReplay = async () => {
    if (!rec) return;
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(paramsText || '{}');
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('参数必须是 JSON 对象');
    } catch (e: any) {
      toast('参数 JSON 格式错误: ' + e.message, 'error');
      return;
    }
    setRunning(true);
    try {
      const r = await api.debugInvoke({
        product: rec.product,
        api: rec.action || rec.tool_name,
        version: rec.version !== '-' ? rec.version : undefined,
        params,
        region: region || rec.region || undefined,
        profile_id: bootstrap?.profiles.some((p) => p.id === rec.profile) ? rec.profile : undefined,
      });
      const statusText = r.ok ? `HTTP ${r.http_status ?? 200}` : `失败 ${r.http_status ? 'HTTP ' + r.http_status + ' ' : ''}${r.error_code ? '[' + r.error_code + ']' : (r.message || '调用失败').slice(0, 50)}`;
      setReplay({ ok: r.ok, statusText, resultText: redactTextSecrets(r.ok ? (r.result || '') : (r.message || '')) });
      bumpCallsRevision();
    } catch (e: any) {
      setReplay({ ok: false, statusText: e.message, resultText: e.message });
    } finally {
      setRunning(false);
    }
  };

  const t = rec?.timing;
  const segList = t ? [
    { label: '参数与白名单前置处理', ms: t.precheck_ms, color: '#64748b' },
    { label: '参数序列化', ms: t.serialize_ms, color: '#3b82f6' },
    { label: '签名与报文构造', ms: t.sign_ms, color: '#8b5cf6' },
    { label: t.network_executed ? '云端 API 网络响应' : '云端 API（未执行 · 已拦截）', ms: t.network_executed ? t.network_ms : 0, color: t.network_executed ? '#0ea5e9' : '#cbd5e1' },
  ] : [];
  const segSum = segList.reduce((a, s) => a + s.ms, 0);

  const diffRows = replay ? diffJsonFields(rec?.response_preview, replay.resultText) : [];

  return (
    <OdDialog
      open={!!callDrawer && !!rec}
      onClose={() => setCallDrawer(null)}
      kind="drawer"
      title={rec?.tool_name || ''}
      subtitle={rec ? `${rec.profile} · ${formatFullTime(rec.timestamp_ms)}` : ''}
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={() => setCallDrawer(null)}>关闭抽屉</button>
          <button type="button" className="btn btn-soft" onClick={() => { setCallDrawer(null); setTab('observability'); }}>前往调用观测查看全部</button>
        </>
      }
    >
      {rec && (
        <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
          <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
            <button type="button" className="btn btn-sm btn-outline" disabled={!callDrawer || callDrawer.index <= 0} onClick={goPrev}>← 上一条</button>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>第 {(callDrawer?.index || 0) + 1} / {callDrawer?.list.length || 0} 条 · 快捷键 J / K</span>
            <button type="button" className="btn btn-sm btn-outline" disabled={!callDrawer || callDrawer.index >= callDrawer.list.length - 1} onClick={goNext}>下一条 →</button>
          </div>

          <div className="info-box" style={{
            background: rec.success ? 'var(--green-bg)' : 'var(--red-bg)',
            borderColor: rec.success ? 'var(--green-border)' : 'var(--red-border)',
            color: rec.success ? 'var(--green-text)' : 'var(--red-text)',
          }}>
            <div className="od-cluster" style={{ '--od-gap': '10px' } as any}>
              <span className={`badge ${rec.success ? 'badge-green' : 'badge-red'}`}>{rec.success ? '调用成功' : '调用失败'}</span>
              <span className="mono">HTTP {rec.http_status ?? '-'}</span>
              <span className="mono">{rec.duration_ms} ms</span>
              {rec.error_code && <span className="mono" style={{ fontSize: 12 }}>[{rec.error_code}]</span>}
            </div>
          </div>

          <section>
            <h3 style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>阶段耗时分解 <span style={{ fontWeight: 400, fontSize: 11.5, color: 'var(--text-3)' }}>(后端真实计时)</span></h3>
            {t ? (
              <>
                <div style={{ display: 'flex', height: 8, borderRadius: 6, overflow: 'hidden', background: 'var(--surface-muted)' }}>
                  {segList.map((s, i) => (
                    <div key={i} style={{ width: segSum > 0 ? `${Math.max(s.ms > 0 ? 1 : 0, (s.ms / segSum) * 100)}%` : '25%', background: s.color }} />
                  ))}
                </div>
                <div className="od-stack" style={{ '--od-gap': '4px', marginTop: 8 } as any}>
                  {segList.map((s, i) => (
                    <div key={i} className="od-row" style={{ justifyContent: 'space-between', fontSize: 12 } as any}>
                      <span className="od-row" style={{ '--od-gap': '6px' } as any}><span className="dot" style={{ background: s.color }} />{s.label}</span>
                      <span className="mono">{s.ms} ms</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="info-box" style={{ fontSize: 12 }}>本次请求在本地校验/拦截阶段返回，未执行完整的网络调用分段计时；总耗时 {rec.duration_ms} ms。</div>
            )}
          </section>

          <div className="form-grid-3">
            <div className="panel" style={{ padding: '8px 12px' }}><div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>配置档</div><div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{rec.profile}</div></div>
            <div className="panel" style={{ padding: '8px 12px' }}><div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>地域 Region</div><div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{rec.region || '-'}</div></div>
            <div className="panel" style={{ padding: '8px 12px' }}><div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>产品 / Action</div><div className="mono" style={{ fontSize: 12, fontWeight: 600, wordBreak: 'break-all' }}>{rec.product} · {rec.action}</div></div>
          </div>

          <div className="od-row" style={{ justifyContent: 'space-between', fontSize: 12 } as any}>
            <span style={{ color: 'var(--text-3)' }}>RequestId: <code className="mono">{rec.request_id || '-'}</code></span>
            {rec.request_id && <CopyBtn text={rec.request_id} label="复制 RequestId" />}
          </div>

          <section>
            <h3 style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>请求参数（敏感字段已自动脱敏）</h3>
            <pre className="code-block mono" style={{ maxHeight: 220, overflow: 'auto' }}>{JSON.stringify(redactObj(rec.arguments || {}), null, 2)}</pre>
          </section>

          <section>
            <h3 style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>{rec.success ? '返回结果预览' : '错误详情'}</h3>
            <pre className="code-block mono" style={{ maxHeight: 260, overflow: 'auto' }}>{redactTextSecrets(prettyJsonMaybe(rec.response_preview))}</pre>
          </section>

          <section className="panel" style={{ background: 'var(--surface-subtle)' }}>
            <div className="panel-head" style={{ padding: '10px 14px' }}><span className="panel-title" style={{ fontSize: 13 }}>参数重放（真实调用并生成新观测记录）</span></div>
            <div className="panel-body od-stack" style={{ '--od-gap': '10px' } as any}>
              <div className="od-row" style={{ '--od-gap': '8px' } as any}>
                <input className="input mono" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="地域（可选）" />
                <button type="button" className="btn btn-primary btn-sm" disabled={running} onClick={runReplay}>
                  <Icon name="play" size={12} /> {running ? '重放中...' : '重放调用'}
                </button>
              </div>
              <textarea className="input mono" rows={5} value={paramsText} onChange={(e) => setParamsText(e.target.value)} style={{ width: '100%' }} />
              {replay && (
                <div className="od-stack" style={{ '--od-gap': '8px' } as any} aria-live="polite">
                  <div className="info-box" style={{
                    background: replay.ok ? 'var(--green-bg)' : 'var(--red-bg)',
                    borderColor: replay.ok ? 'var(--green-border)' : 'var(--red-border)',
                    color: replay.ok ? 'var(--green-text)' : 'var(--red-text)',
                  }}>
                    {rec.success === false && replay.ok
                      ? `✓ 故障已恢复：原调用失败 (${rec.error_code || rec.http_status}) → 重放成功 HTTP 200（已记录到观测页 debug-console）`
                      : `重放结果：原 ${rec.success ? `HTTP ${rec.http_status}` : `失败 ${rec.error_code || ''}`} → 新 ${replay.statusText}（已记录到 debug-console）`}
                  </div>
                  {diffRows.length > 0 ? (
                    <div className="table-wrap" style={{ maxHeight: 200, overflowY: 'auto' }}>
                      <table className="tbl">
                        <thead><tr><th style={{ width: 40 }}>差异</th><th>字段路径</th><th>原值 → 新值</th></tr></thead>
                        <tbody>
                          {diffRows.slice(0, 30).map((d, i) => (
                            <tr key={i}>
                              <td><span className={`badge ${d.kind === '+' ? 'badge-green' : d.kind === '-' ? 'badge-red' : 'badge-amber'}`}>{d.kind === '+' ? '+ 新增' : d.kind === '-' ? '- 移除' : '~ 变更'}</span></td>
                              <td className="mono" style={{ fontSize: 11.5 }}>{d.path}</td>
                              <td className="mono" style={{ fontSize: 11 }}>{d.before !== undefined && <span style={{ textDecoration: 'line-through', opacity: 0.7, marginRight: 6 }}>{d.before.slice(0, 40)}</span>}{d.after !== undefined && <span>{d.after.slice(0, 40)}</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>字段级对比：返回内容与原记录无差异（已忽略 RequestId 等动态字段）。</div>
                  )}
                  <details>
                    <summary style={{ fontSize: 12, cursor: 'pointer', color: 'var(--text-3)' }}>查看本次重放完整返回 JSON</summary>
                    <pre className="code-block mono" style={{ marginTop: 6, maxHeight: 200, overflow: 'auto' }}>{prettyJsonMaybe(replay.resultText)}</pre>
                  </details>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </OdDialog>
  );
}