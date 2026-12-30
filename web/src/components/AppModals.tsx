import React, { useEffect, useState } from 'react';
import { api, getAdminToken, setAdminToken } from '../api';
import { useConsole } from '../context/ConsoleContext';
import { OdDialog } from './Primitives';
import { Icon } from './Icon';
import { NAV_ITEMS } from '../navigation';
import type { GlobalSearchItem } from '../types';
import { prettyJsonMaybe, redactTextSecrets, toast } from '../utils';

export function RiskAndConfirmModals() {
  const { riskConfirm, setRiskConfirm, confirmBox, setConfirmBox } = useConsole();
  const [acked, setAcked] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAcked(false);
    setBusy(false);
  }, [riskConfirm]);

  return (
    <>
      <OdDialog
        open={!!riskConfirm}
        onClose={() => setRiskConfirm(null)}
        title="发布前风险确认"
        subtitle="当前可写配置档包含高危不可逆接口（删除 / 释放 / 销毁类）"
        footer={
          <>
            <span className="od-fill" style={{ fontSize: 12, color: 'var(--text-3)' }}>确认仅针对当前高危接口清单签名有效，后续新增其他高危接口需重新确认。</span>
            <button type="button" className="btn btn-outline" onClick={() => setRiskConfirm(null)}>取消</button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!acked || busy}
              onClick={async () => {
                if (!riskConfirm) return;
                setBusy(true);
                try {
                  await riskConfirm.execute();
                  setRiskConfirm(null);
                } catch (e: any) {
                  toast(e.message || '保存失败', 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? '正在生效...' : '确认风险并热生效'}
            </button>
          </>
        }
      >
        {riskConfirm && (
          <div className="od-stack" style={{ '--od-gap': '12px' } as any}>
            <div className="info-box" style={{ background: 'var(--red-bg)', borderColor: 'var(--red-border)', color: 'var(--red-text)' }}>
              一旦模型调用以下接口，将直接对真实云资源执行删除/释放操作，不可恢复。请确认已充分了解风险。
            </div>
            <div className="od-stack" style={{ '--od-gap': '6px', maxHeight: 260, overflowY: 'auto' } as any}>
              {riskConfirm.highItems.map((h) => (
                <div key={h.pid + h.tool_key} className="od-row" style={{ justifyContent: 'space-between', padding: '6px 10px', border: '1px solid var(--red-border)', borderRadius: 6 }}>
                  <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{h.tool_key}</span>
                  <span className="badge badge-red">高危不可逆</span>
                </div>
              ))}
            </div>
            <label className="od-row" style={{ '--od-gap': '8px', cursor: 'pointer', fontSize: 13 } as any}>
              <input type="checkbox" checked={acked} onChange={(e) => setAcked(e.target.checked)} />
              <span>我已了解上述接口的风险，确认允许模型调用并立即热生效。</span>
            </label>
          </div>
        )}
      </OdDialog>

      <OdDialog
        open={!!confirmBox}
        onClose={() => setConfirmBox(null)}
        title={confirmBox?.title || '确认操作'}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setConfirmBox(null)}>取消</button>
            <button
              type="button"
              className={`btn ${confirmBox?.danger ? 'btn-danger' : 'btn-primary'}`}
              onClick={() => {
                const cb = confirmBox?.onOk;
                setConfirmBox(null);
                cb?.();
              }}
            >
              {confirmBox?.okText || '确认'}
            </button>
          </>
        }
      >
        <p style={{ fontSize: 13.5, color: 'var(--text-2)', lineHeight: 1.65 }}>{confirmBox?.body}</p>
      </OdDialog>
    </>
  );
}

export function TokenRecoveryModal() {
  const { tokenAuthRequired, setTokenAuthRequired, bootstrap, draftCount, refreshBootstrap } = useConsole();
  const [tok, setTok] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (tokenAuthRequired) {
      setTok('');
      setErr(null);
      setBusy(false);
    }
  }, [tokenAuthRequired]);

  const submit = async () => {
    if (!tok.trim()) {
      setErr('请输入管理 Token');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const prevTok = getAdminToken();
      setAdminToken(tok.trim());
      try {
        await api.bootstrap();
        await refreshBootstrap();
        setTokenAuthRequired(false);
        toast(`Token 验证通过，已保留 ${draftCount} 份未保存草稿`, 'success');
      } catch {
        setAdminToken(prevTok);
        setErr('Token 验证失败：服务端返回 401 Unauthorized，请检查输入是否正确。');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <OdDialog
      open={tokenAuthRequired}
      onClose={() => { if (bootstrap) setTokenAuthRequired(false); }}
      title="会话验证已过期"
      subtitle="管理后台需要重新验证身份（401 Unauthorized）"
      footer={
        <>
          {bootstrap && <button type="button" className="btn btn-outline" onClick={() => setTokenAuthRequired(false)}>暂不处理</button>}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>
            {busy ? '验证中...' : '验证并原地恢复'}
          </button>
        </>
      }
    >
      <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
        <div className="info-box" style={{ background: 'var(--green-bg)', borderColor: 'var(--green-border)', color: 'var(--green-text)' }}>
          内存中现有 <strong>{draftCount}</strong> 份未保存配置草稿已安全保留，本窗口不会刷新页面。验证通过后仅重新同步服务端基准配置，本地草稿继续保留。
        </div>
        <div className="field">
          <label className="field-label">管理 Token</label>
          <input
            type="password"
            className="input mono"
            autoFocus
            value={tok}
            onChange={(e) => { setTok(e.target.value); setErr(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="输入 ADMIN_TOKEN"
          />
          {err && <div style={{ color: 'var(--red-text)', fontSize: 12, marginTop: 4 }}>{err}</div>}
        </div>
      </div>
    </OdDialog>
  );
}

export function DebugModal() {
  const { debugTarget, setDebugTarget, bumpCallsRevision } = useConsole();
  const [region, setRegion] = useState('');
  const [paramsText, setParamsText] = useState('{}');
  const [schema, setSchema] = useState<Record<string, any> | null>(null);
  const [paramErr, setParamErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: string; duration?: number } | null>(null);

  useEffect(() => {
    if (!debugTarget) return;
    setRegion(debugTarget.region || '');
    setParamsText('{}');
    setOut(null);
    setParamErr(null);
    setSchema(null);
    api.getApiSchema(debugTarget.product, debugTarget.api, debugTarget.version || undefined)
      .then((r) => setSchema(r.input_schema))
      .catch(() => setSchema(null));
  }, [debugTarget]);

  const propsObj = (schema?.properties || {}) as Record<string, any>;
  const reqList: string[] = Array.isArray(schema?.required) ? schema!.required : [];
  const sugList = Array.from(new Set([...reqList, ...Object.keys(propsObj).filter((k) => !['region'].includes(k)).slice(0, 3)])).slice(0, 6);

  const insertParam = (k: string) => {
    let obj: Record<string, any>;
    try {
      obj = JSON.parse(paramsText || '{}');
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('参数根节点必须是 JSON 对象');
    } catch (e: any) {
      setParamErr(`JSON 格式有误，已保留原内容不覆盖。请先修正格式再插入（${e.message}）`);
      return;
    }
    setParamErr(null);
    const p = propsObj[k] || {};
    let sample: any = Array.isArray(p.examples) && p.examples.length ? p.examples[0] : undefined;
    if (sample === undefined || sample === null) {
      if (p.enum && p.enum.length) sample = p.enum[0];
      else if (p.type === 'integer' || p.type === 'number') sample = 10;
      else if (p.type === 'boolean') sample = true;
      else if (p.type === 'array') sample = ['example-1'];
      else if (p.type === 'object') sample = {};
      else sample = p.description?.includes('地域') ? 'cn-hangzhou' : `示例_${k}`;
    }
    obj[k] = sample;
    setParamsText(JSON.stringify(obj, null, 2));
  };

  const run = async () => {
    if (!debugTarget) return;
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(paramsText || '{}');
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('必须是 JSON 对象');
    } catch (e: any) {
      setParamErr('参数 JSON 解析失败: ' + e.message);
      return;
    }
    setParamErr(null);
    setRunning(true);
    try {
      const r = await api.debugInvoke({ product: debugTarget.product, api: debugTarget.api, version: debugTarget.version || undefined, params, region: region || undefined, profile_id: debugTarget.profileId, credential_id: debugTarget.credentialId, base_url: debugTarget.baseUrl || undefined, auth: debugTarget.auth || undefined });
      setOut({ ok: r.ok, text: r.ok ? redactTextSecrets(prettyJsonMaybe(r.result)) : redactTextSecrets(r.message || '调用失败'), duration: r.duration_ms });
      bumpCallsRevision();
    } catch (e: any) {
      setOut({ ok: false, text: e.message });
    } finally {
      setRunning(false);
    }
  };

  return (
    <OdDialog
      open={!!debugTarget}
      onClose={() => setDebugTarget(null)}
      kind="modal-lg"
      title={`在线试调 · ${debugTarget?.toolLabel || debugTarget?.api || ''}`}
      subtitle={debugTarget ? `产品 ${debugTarget.product} · API ${debugTarget.api}（调试记录以 debug-console 身份写入观测库）` : ''}
      footer={
        <>
          <span className="od-fill" style={{ fontSize: 12, color: 'var(--text-3)' }}>调试结果实时回流到「调用观测」列表与趋势图</span>
          <button type="button" className="btn btn-outline" onClick={() => setDebugTarget(null)}>关闭</button>
          <button type="button" className="btn btn-primary" disabled={running} onClick={run}>
            <Icon name={running ? 'refresh' : 'play'} size={14} /> {running ? '执行中...' : '执行调用'}
          </button>
        </>
      }
    >
      <div className="od-stack" style={{ '--od-gap': '12px' } as any}>
        {sugList.length > 0 && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>参数速填（点击插入示例值，格式有误时保留原文）：</div>
            <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
              {sugList.map((k) => (
                <button key={k} type="button" className="btn btn-sm btn-soft" onClick={() => insertParam(k)}>
                  + {k}{reqList.includes(k) ? '*' : ''}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="form-grid-2">
          <div className="field">
            <label className="field-label">产品标识</label>
            <input className="input mono" readOnly value={debugTarget?.product || ''} />
          </div>
          <div className="field">
            <label className="field-label">地域 Region（阿里云接口可选）</label>
            <input className="input mono" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如 cn-hangzhou" />
          </div>
        </div>
        <div className="field">
          <label className="field-label">请求参数 JSON</label>
          <textarea className="input mono" rows={7} value={paramsText} onChange={(e) => { setParamsText(e.target.value); setParamErr(null); }} style={{ width: '100%' }} />
          {paramErr && <div style={{ color: 'var(--red-text)', fontSize: 12, marginTop: 4 }}>{paramErr}</div>}
        </div>
        {schema && (
          <details>
            <summary style={{ fontSize: 12, cursor: 'pointer', color: 'var(--text-2)' }}>查看参数 Schema 说明（{Object.keys(propsObj).length} 个参数）</summary>
            <div className="table-wrap" style={{ marginTop: 8, maxHeight: 200, overflowY: 'auto' }}>
              <table className="tbl">
                <thead><tr><th>字段</th><th>类型</th><th>必填</th><th>说明</th></tr></thead>
                <tbody>
                  {Object.entries(propsObj).map(([k, v]: [string, any]) => (
                    <tr key={k}><td className="mono" style={{ fontSize: 12 }}>{k}</td><td>{v.type}</td><td>{reqList.includes(k) ? '是' : '否'}</td><td style={{ fontSize: 12 }}>{v.description || '-'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
        {out && (
          <div className="od-stack" style={{ '--od-gap': '4px' } as any} aria-live="polite">
            <div className="od-row" style={{ '--od-gap': '8px' } as any}>
              <span className={`badge ${out.ok ? 'badge-green' : 'badge-red'}`}>{out.ok ? '调用成功' : '调用失败'}</span>
              {out.duration !== undefined && <span className="mono" style={{ fontSize: 12 }}>{out.duration} ms</span>}
            </div>
            <pre className="code-block mono" style={{ maxHeight: 280, overflow: 'auto' }}>{out.text}</pre>
          </div>
        )}
      </div>
    </OdDialog>
  );
}

export function QuickSearchModal() {
  const { quickSearchOpen, setQuickSearchOpen, setTab, setDebugTarget } = useConsole();
  const [q, setQ] = useState('');
  const [tools, setTools] = useState<GlobalSearchItem[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [index, setIndex] = useState(0);
  const input = React.useRef<HTMLInputElement>(null);
  const keyword = q.trim();
  const pages = NAV_ITEMS.filter(n => n.label.includes(keyword));
  const count = pages.length + tools.length;

  useEffect(() => {
    if (quickSearchOpen) input.current?.focus();
    else {
      setQ('');
      setTools([]);
      setIndex(0);
      setStatus('idle');
    }
  }, [quickSearchOpen]);

  useEffect(() => {
    if (!quickSearchOpen || !keyword) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const r = await api.globalSearch(keyword, undefined, 10);
        if (active) {
          setTools(r.items);
          setStatus('idle');
        }
      } catch {
        if (active) setStatus('error');
      }
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [keyword, quickSearchOpen]);

  useEffect(() => {
    if (quickSearchOpen) document.getElementById(`quick-option-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [quickSearchOpen, index, count]);

  const choose = (i: number) => {
    const page = pages[i];
    const tool = tools[i - pages.length];
    if (!page && !tool) return;
    setQuickSearchOpen(false);
    if (page) setTab(page.key);
    else setDebugTarget({ product: tool.product, api: tool.action, version: tool.version, toolLabel: tool.tool_key });
  };

  const option = (i: number) => ({
    id: `quick-option-${i}`, role: 'option', 'aria-selected': i === index,
    tabIndex: -1, className: 'command-option', onClick: () => choose(i),
  });

  return (
    <OdDialog open={quickSearchOpen} onClose={() => setQuickSearchOpen(false)} title="快速搜索">
      <div className="command-search">
        <input
          className="input" type="search" ref={input} value={q} role="combobox"
          aria-controls="quick-results" aria-label="搜索页面或工具接口" aria-expanded={quickSearchOpen}
          aria-activedescendant={count ? `quick-option-${index}` : undefined}
          autoComplete="off" placeholder="输入页面名、云产品或接口名"
          onChange={e => {
            const value = e.target.value;
            setQ(value);
            if (value.trim() === keyword) return;
            setTools([]);
            setIndex(0);
            setStatus(value.trim() ? 'loading' : 'idle');
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              setQuickSearchOpen(false);
            }
            if (!count) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + count) % count);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(index);
            }
          }}
        />
        <div id="quick-results" role="listbox" aria-label="搜索结果">
          {pages.map((page, i) => (
            <button type="button" key={page.key} {...option(i)}>
              <Icon name={page.icon} size={17} />
              <strong>{page.label}</strong>
              <small>前往页面</small>
            </button>
          ))}
          {tools.map((tool, i) => (
            <button type="button" key={`${tool.tool_key}-${tool.version}`} {...option(i + pages.length)}>
              <Icon name="terminal" size={17} />
              <span>
                <strong className="mono">{tool.tool_key}</strong>
                <small>{tool.description_zh || tool.action}</small>
              </span>
              <small>打开试调</small>
            </button>
          ))}
        </div>
        <p role="status" className="panel-sub">
          {status === 'error' ? '接口搜索失败，请修改关键词重试。' : status === 'loading' ? '正在搜索接口…'
            : !count ? '没有匹配的页面或接口，试试产品名或更短的关键词。'
            : '↑ ↓ 选择　Enter 打开　Esc 关闭'}
        </p>
      </div>
    </OdDialog>
  );
}

export function DocsModal() {
  const { docsOpen, setDocsOpen, bootstrap } = useConsole();
  const base = window.location.port === '5173' ? `http://${window.location.hostname}:${bootstrap?.server.port || 8080}` : window.location.origin;
  return (
    <OdDialog open={docsOpen} onClose={() => setDocsOpen(false)} kind="modal-lg" title="接入指南与协议说明"
      footer={<button type="button" className="btn btn-primary" onClick={() => setDocsOpen(false)}>知道了</button>}>
      <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
        <section className="panel">
          <div className="panel-head"><span className="panel-title">MCP 端点与协议</span></div>
          <div className="panel-body od-stack" style={{ '--od-gap': '8px', fontSize: 13 } as any}>
            <div>默认配置档端点：<code className="mono">{base}/mcp</code></div>
            <div>其它配置档端点：<code className="mono">{base}/mcp/&#123;配置档 ID&#125;</code></div>
            <div>协议：MCP Streamable HTTP（支持 POST JSON-RPC 与 SSE 流式响应、Mcp-Session-Id 会话头）。</div>
            <div>热更新：在网页修改白名单或切换模式保存后，服务端推送 <code className="mono">notifications/tools/list_changed</code>，客户端下一次 <code className="mono">tools/list</code> 立即拿到新工具列表，会话不中断。</div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><span className="panel-title">凭证与鉴权</span></div>
          <div className="panel-body od-stack" style={{ '--od-gap': '6px', fontSize: 12.5 } as any}>
            <div>• 云接口凭证通过环境变量 <code className="mono">ALIBABA_CLOUD_ACCESS_KEY_ID</code> / <code className="mono">ALIBABA_CLOUD_ACCESS_KEY_SECRET</code> 或「凭证管理」页面配置。</div>
            <div>• 管理后台 Token 保护 <code className="mono">/api/*</code> 与网页访问；MCP Token 保护 <code className="mono">/mcp</code> 请求头 <code className="mono">Authorization: Bearer &lt;token&gt;</code>。</div>
            <div>• 观测日志对键名包含 secret / token / password / accesskey 的参数统一脱敏为 <code className="mono">******</code>。</div>
          </div>
        </section>
      </div>
    </OdDialog>
  );
}
