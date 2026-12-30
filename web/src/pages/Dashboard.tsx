import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { CallRecord, StatsData } from '../types';
import { Icon } from '../components/Icon';
import { CopyBtn } from '../components/Primitives';
import { durationHuman, formatTime, timeAgo, toast } from '../utils';

export function mcpBaseUrl(port: number): string {
  const loc = window.location;
  if (loc.port === '5173') return `${loc.protocol}//${loc.hostname}:${port}`;
  return loc.origin;
}

function clientInitials(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export function Dashboard() {
  const { bootstrap, setTab, sessions, configVersion, setDebugTarget, setCallDrawer, setAuditOpen, openConfirm } = useConsole();
  const [stats, setStats] = useState<StatsData | null>(null);
  const [recent, setRecent] = useState<CallRecord[]>([]);
  const [snippetTab, setSnippetTab] = useState<'json' | 'cli'>('json');
  const [hideToken, setHideToken] = useState(false);
  const [writableInfo, setWritableInfo] = useState<{ unguarded: { id: string; name: string; highCount: number }[]; safeWritableCount: number }>({ unguarded: [], safeWritableCount: 0 });

  const loadStats = async () => {
    try {
      const [s, r] = await Promise.all([api.stats(), api.queryCalls({ limit: 8 })]);
      setStats(s);
      setRecent(r.items);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    loadStats();
    const t = setInterval(loadStats, 4000);
    return () => clearInterval(t);
  }, []);

  // 计算「需要关注」中的可写配置档 Delete* 风险（用后端 preview 的真实命中高危数）
  useEffect(() => {
    if (!bootstrap) return;
    let alive = true;
    const check = async () => {
      const writable = bootstrap.profiles.filter((p) => p.enabled && !p.readonly);
      const unguarded: { id: string; name: string; highCount: number }[] = [];
      let safe = 0;
      await Promise.all(writable.map(async (p) => {
        try {
          const pv = await api.previewProfile(p);
          const highCount = (pv.matched_details || []).filter((m) => m.risk === 'high').length;
          if (highCount > 0) unguarded.push({ id: p.id, name: p.name, highCount });
          else safe++;
        } catch { /* ignore */ }
      }));
      if (alive) setWritableInfo({ unguarded, safeWritableCount: safe });
    };
    check();
    const t = setInterval(check, 8000);
    return () => { alive = false; clearInterval(t); };
  }, [bootstrap?.profiles]);

  if (!bootstrap) return null;

  const credReady = bootstrap.env.has_ak_env || bootstrap.credentials.some((c) => c.has_secret);
  const enabledProfiles = bootstrap.profiles.filter((p) => p.enabled);
  const maxHourly = Math.max(1, ...(stats?.hourly.map((h) => h.success + h.error) || [1]));

  // 需要关注规则（全部基于真实状态计算）
  const alerts: { tone: 'warn' | 'info'; text: string; actionLabel: string; onClick: () => void }[] = [];
  if (stats && stats.error_calls > 0) {
    const topErr = (stats.error_codes || []).slice(0, 2).map((e) => `${e.code} ×${e.count}`).join('、');
    alerts.push({
      tone: 'warn',
      text: `累计失败调用共 ${stats.error_calls} 次${topErr ? `（近期主要错误码 ${topErr}）` : ''}`,
      actionLabel: '查看失败记录',
      onClick: () => {
        setTab('observability');
        setTimeout(() => window.dispatchEvent(new CustomEvent('obs-preset-filter', { detail: { success: 'false' } })), 50);
      },
    });
  }
  for (const u of writableInfo.unguarded) {
    alerts.push({
      tone: 'warn',
      text: `配置档「${u.name}」为可写模式，且包含 ${u.highCount} 个未屏蔽的 Delete/释放类高危接口`,
      actionLabel: '立即检查',
      onClick: () => setTab('profiles', { profileKey: u.id }),
    });
  }
  if (writableInfo.safeWritableCount > 0 && writableInfo.unguarded.length === 0) {
    alerts.push({
      tone: 'info',
      text: `${writableInfo.safeWritableCount} 个配置档为可写模式（均已屏蔽或未包含 Delete/释放类高危接口），请确认授权范围符合预期`,
      actionLabel: '查看配置档',
      onClick: () => setTab('profiles'),
    });
  }
  for (const p of enabledProfiles) {
    if (p.max_output_kb < 16) {
      alerts.push({
        tone: 'info',
        text: `配置档「${p.name}」单次返回上限仅 ${p.max_output_kb} KB，列表接口返回可能被截断`,
        actionLabel: '去调整',
        onClick: () => setTab('profiles', { profileKey: p.id }),
      });
    }
  }

  const syncedOnlineCount = sessions.filter((s) => s.online && s.status === 'synced').length;

  return (
    <div className="page-stack">
      <div className="onboard-strip" aria-label="快速上手流程">
        <div className={`step-item ${credReady ? 'step-done' : ''}`}>
          <span className="step-num">{credReady ? <Icon name="check" size={14} /> : '1'}</span>
          <div className="od-field"><span className="step-title">配置云凭证</span><span className="step-sub">{credReady ? `已就绪 · ${bootstrap.credentials.length} 套凭证可用` : '未检测到凭证，去添加 AK'}</span></div>
        </div>
        <div className={`step-item ${enabledProfiles.length > 0 ? 'step-done' : ''}`}>
          <span className="step-num">{enabledProfiles.length > 0 ? <Icon name="check" size={14} /> : '2'}</span>
          <div className="od-field"><span className="step-title">圈定产品白名单</span><span className="step-sub">{enabledProfiles.length} 个配置档正在提供服务</span></div>
        </div>
        <div className="step-item">
          <span className="step-num">3</span>
          <div className="od-field"><span className="step-title">接入 MCP 客户端</span><span className="step-sub">复制 URL 或 JSON 到 Claude Code / Cursor</span></div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => document.getElementById('mcp-access-section')?.scrollIntoView({ behavior: 'smooth' })}>
          查看接入配置 <Icon name="arrow-right" size={14} />
        </button>
      </div>

      <section className="panel" aria-label="需要关注的事项">
        <div className="panel-head" style={{ padding: '12px 20px' }}>
          <div className="od-row" style={{ '--od-gap': '8px' } as any}>
            <span className="panel-title">需要关注</span>
            <span className={`badge ${alerts.length > 0 ? 'badge-amber' : 'badge-green'}`}>{alerts.length > 0 ? `${alerts.length} 条规则提醒` : '无异常'}</span>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>基于调用记录与安全规则实时计算</span>
        </div>
        <div className="panel-body" style={{ paddingTop: 12, paddingBottom: 12 }}>
          {alerts.length === 0 ? (
            <div className="info-box" style={{ background: 'var(--green-bg)', borderColor: 'var(--green-border)', color: 'var(--green-text)' }}>
              ✓ 当前未发现需要立即处理的事项（检测项：近期失败调用聚合、可写配置档 Delete* 高危暴露、过小的返回截断上限）。
            </div>
          ) : (
            <div className="od-stack" style={{ '--od-gap': '8px' } as any}>
              {alerts.map((a, i) => (
                <div key={i} className={`health-item ${a.tone === 'warn' ? 'health-warn' : 'health-info'}`} style={{ marginTop: 0, padding: '10px 12px' }}>
                  <span className="od-row" style={{ '--od-gap': '8px' } as any}><Icon name={a.tone === 'warn' ? 'alert' : 'info'} size={15} /><span style={{ fontSize: 12.5 }}>{a.text}</span></span>
                  <button type="button" className="btn btn-sm btn-outline" style={{ height: 28, fontSize: 12, background: 'var(--surface)' }} onClick={a.onClick}>{a.actionLabel}</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <div className="kpi-grid">
        <div className="panel kpi-card">
          <div className="kpi-label"><span>已暴露 MCP 工具总数</span><Icon name="boxes" size={17} /></div>
          <div className="kpi-value">{stats?.tool_total ?? '-'}<small>个工具</small></div>
          <div className="kpi-meta">{stats?.enabled_profiles ?? 0} 个启用配置档 · 共 {bootstrap.profiles.length} 个</div>
        </div>
        <div className="panel kpi-card">
          <div className="kpi-label"><span>累计工具调用</span><Icon name="activity" size={17} /></div>
          <div className="kpi-value">{(stats?.total_calls ?? 0).toLocaleString()}</div>
          <div className="kpi-meta">成功率 <span className="mono" style={{ color: 'var(--green-text)', fontWeight: 600 }}>{stats?.success_rate ?? 100}%</span> · 失败 {stats?.error_calls ?? 0} 次</div>
        </div>
        <div className="panel kpi-card">
          <div className="kpi-label"><span>平均调用耗时</span><Icon name="clock" size={17} /></div>
          <div className="kpi-value"><span className="od-nowrap">{stats?.avg_duration_ms ?? 0}<small>ms</small></span></div>
          <div className="kpi-meta">正在执行: {stats?.active_calls ?? 0} · 数据来自本地观测库</div>
        </div>
        <div className="panel kpi-card">
          <div className="kpi-label"><span>凭证与默认地域</span><Icon name="server" size={17} /></div>
          <div className="kpi-value" style={{ fontFamily: 'var(--font-sans)', fontSize: 18, letterSpacing: 0 }}>
            {credReady ? <span style={{ color: 'var(--green-text)' }}>凭证已配置</span> : <span style={{ color: 'var(--amber-text)' }}>未配置凭证</span>}
          </div>
          <div className="kpi-meta">默认地域 <span className="mono">{bootstrap.env.region || '未指定'}</span></div>
        </div>
      </div>

      <section className="panel" id="online-sessions-panel" aria-label="在线 MCP 会话">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">在线 MCP 会话</h2>
            <p className="panel-sub">已连接的远程客户端 · 当前配置版本 <code className="mono">v{configVersion}</code> · 保存热生效时自动推送 tools/list_changed</p>
          </div>
          <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
            <span className={`badge ${sessions.length > 0 && syncedOnlineCount === sessions.filter((s) => s.online).length ? 'badge-green' : 'badge-slate'}`}>
              {sessions.filter((s) => s.online).length === 0 ? '当前无在线会话' : `${syncedOnlineCount}/${sessions.filter((s) => s.online).length} 个在线客户端已同步`}
            </span>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAuditOpen(true)}>变更记录与回滚</button>
          </div>
        </div>
        <div className="panel-body" style={{ paddingTop: 8, paddingBottom: 10 }}>
          {sessions.length === 0 ? (
            <div style={{ padding: '14px 4px', fontSize: 12.5, color: 'var(--text-3)' }}>
              当前没有已初始化的 MCP 会话。远程客户端接入并完成 <code className="mono">initialize</code> 握手后会实时显示在这里；保存配置后只有客户端实际拉取了新版本工具列表才显示「已同步」。
            </div>
          ) : (
            sessions.map((s) => {
              const pName = bootstrap.profiles.find((p) => p.id === s.profile_id)?.name || s.profile_id;
              return (
                <div className="session-row" key={s.session_key}>
                  <div className="od-row" style={{ '--od-gap': '10px', minWidth: 0 } as any}>
                    <span className="client-badge" aria-hidden="true">{clientInitials(s.client_name)}</span>
                    <div className="od-field" style={{ gap: 1 } as any}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                        {s.client_name} <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>{s.client_version} · {s.session_id_masked}</span>
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>接入配置档：{pName} · 已连接 {durationHuman(Date.now() - s.connected_at_ms)} · 最后活跃 {timeAgo(Date.now() - s.last_seen_ms)}</span>
                    </div>
                  </div>
                  <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
                    {!s.online ? (
                      <span className="badge badge-slate">最近不活跃</span>
                    ) : s.status === 'synced' ? (
                      <span className="badge badge-green">已同步 v{s.synced_version}</span>
                    ) : (
                      <span className="badge badge-blue">正在同步…</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <div className="dash-mid">
        <section className="panel chart-wrap">
          <div className="panel-head">
            <div><h2 className="panel-title">最近 24 小时调用趋势</h2><p className="panel-sub">悬停或 Tab 聚焦柱形查看每小时成功与失败次数</p></div>
            <div className="legend">
              <span className="legend-item"><span className="dot" style={{ background: 'var(--chart-blue)' }} />成功</span>
              <span className="legend-item"><span className="dot" style={{ background: 'var(--chart-red)' }} />失败</span>
            </div>
          </div>
          <div className="panel-body">
            <svg viewBox="0 0 560 190" style={{ width: '100%', height: 'auto', overflow: 'visible' }} role="img" aria-label="24小时调用趋势图">
              {[0, 0.5, 1].map((r, i) => {
                const y = 160 - r * 140;
                const val = Math.round(maxHourly * r);
                return (
                  <g key={i}>
                    <line x1={36} y1={y} x2={545} y2={y} stroke="var(--border)" strokeDasharray={i === 0 ? '' : '3 3'} />
                    <text x={30} y={y + 4} textAnchor="end" fontSize={10} fill="var(--text-3)">{val}</text>
                  </g>
                );
              })}
              {(stats?.hourly || []).map((h, i) => {
                const bw = 18;
                const x = 40 + i * 21;
                const hSum = h.success + h.error;
                const hOk = (h.success / maxHourly) * 140;
                const hEr = (h.error / maxHourly) * 140;
                return (
                  <g key={i}>
                    <rect x={x} y={160 - hOk} width={bw} height={Math.max(0, hOk)} fill="var(--chart-blue)" rx={1}>
                      <title>{h.label}：成功 {h.success} 次，失败 {h.error} 次</title>
                    </rect>
                    <rect x={x} y={160 - hOk - hEr} width={bw} height={Math.max(0, hEr)} fill="var(--chart-red)" rx={1}>
                      <title>{h.label}：成功 {h.success} 次，失败 {h.error} 次</title>
                    </rect>
                    <rect x={x - 1} y={15} width={bw + 2} height={146} fill="transparent" tabIndex={0}>
                      <title>{h.label}：共 {hSum} 次（成功 {h.success} / 失败 {h.error}）</title>
                    </rect>
                    {i % 4 === 0 && <text x={x + bw / 2} y={178} textAnchor="middle" fontSize={9.5} fill="var(--text-3)">{h.label}</text>}
                  </g>
                );
              })}
            </svg>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div><h2 className="panel-title">最新调用动态</h2><p className="panel-sub">点击记录查看详情与参数重放</p></div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('observability')}>全部</button>
          </div>
          <div className="panel-body" style={{ paddingTop: 8 }}>
            {recent.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', fontSize: 12.5, color: 'var(--text-3)' }}>暂无调用记录，可在「调用观测」或工具预览中试调。</div>
            ) : (
              <div className="od-stack" style={{ '--od-gap': '4px' } as any}>
                {recent.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="od-row"
                    onClick={() => setCallDrawer({ list: recent, index: recent.findIndex((x) => x.id === r.id) })}
                    style={{ justifyContent: 'space-between', width: '100%', textAlign: 'left', padding: '7px 6px', borderRadius: 6, background: 'transparent', border: 'none' } as any}
                  >
                    <div className="od-field" style={{ minWidth: 0 } as any}>
                      <span className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)' }}>{r.tool_name}</span>
                      <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{formatTime(r.timestamp_ms)} · {r.duration_ms}ms · {r.profile}</span>
                    </div>
                    <span className={`badge ${r.success ? 'badge-green' : 'badge-red'}`}>{r.success ? '成功' : (r.error_code || '失败')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="panel" id="mcp-access-section">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">MCP 客户端接入配置</h2>
            <p className="panel-sub">支持 Streamable HTTP 规范；网页修改配置保存后即时热生效，无需重启客户端</p>
          </div>
          <div className="od-cluster" style={{ '--od-gap': '10px' } as any}>
            <div className="seg-tabs">
              <button type="button" className={`seg-tab ${snippetTab === 'json' ? 'active' : ''}`} aria-selected={snippetTab === 'json'} onClick={() => setSnippetTab('json')}>JSON 配置</button>
              <button type="button" className={`seg-tab ${snippetTab === 'cli' ? 'active' : ''}`} aria-selected={snippetTab === 'cli'} onClick={() => setSnippetTab('cli')}>Claude Code CLI</button>
            </div>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '16px' } as any}>
          <label className="od-row" style={{ '--od-gap': '8px', fontSize: 12.5, cursor: 'pointer' } as any}>
            <input type="checkbox" checked={hideToken} onChange={(e) => setHideToken(e.target.checked)} />
            <span><strong>隐藏 Token</strong>（安全分享：开启后，下方预览与复制内容中的 Bearer Token 会替换为占位符，避免截图泄露密钥）</span>
          </label>
          {bootstrap.profiles.map((p) => {
            const url = `${mcpBaseUrl(bootstrap.server.port)}${p.id === 'default' ? '/mcp' : `/mcp/${p.id}`}`;
            const realToken = bootstrap.auth.mcp_auth_token || '';
            const tokenInSnippet = hideToken ? '<你的 MCP Token>' : realToken;
            const snippet = snippetTab === 'json'
              ? JSON.stringify({
                  mcpServers: {
                    [p.id]: {
                      type: 'http',
                      url,
                      ...(tokenInSnippet ? { headers: { Authorization: `Bearer ${tokenInSnippet}` } } : {}),
                    },
                  },
                }, null, 2)
              : `claude mcp add --transport http ${p.id} ${url}${tokenInSnippet ? ` --header "Authorization: Bearer ${tokenInSnippet}"` : ''}`;
            return (
              <div key={p.id} className="panel" style={{ background: 'var(--surface-subtle)' }}>
                <div className="panel-body od-stack" style={{ '--od-gap': '10px' } as any}>
                  <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
                    <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
                      <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>({p.id})</span>
                      <span className={`badge ${p.readonly ? 'badge-green' : 'badge-amber'}`}>{p.readonly ? '只读' : '可写'}</span>
                      <span className="badge badge-slate">{p.expose_mode === 'meta' ? '检索网关' : p.expose_mode === 'hybrid' ? '混合模式' : '平铺模式'}</span>
                    </div>
                    <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('profiles', { profileKey: p.id })}>编辑配置</button>
                      <CopyBtn text={snippet} label={snippetTab === 'json' ? '复制 JSON 配置' : '复制 CLI 命令'} />
                    </div>
                  </div>
                  <div className="url-bar">
                    <span className="mono od-fill" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>{url}</span>
                    <CopyBtn text={url} label="复制 URL" />
                  </div>
                  <pre className="code-block mono" style={{ margin: 0 }}>{snippet}</pre>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}