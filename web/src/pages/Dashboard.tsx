import { useEffect, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { CallRecord, StatsData } from '../types';
import { Icon } from '../components/Icon';
import { formatTime, formatFullTime } from '../utils';
import { CallTrend } from './CallTrend';
import { ClientAccess, Sessions } from './ClientAccess';
import '../styles/dashboard.css';

export function Dashboard() {
  const { bootstrap, setTab, setCallDrawer, callsRevision } = useConsole();
  const [stats, setStats] = useState<StatsData | null>(null);
  const [recent, setRecent] = useState<CallRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const [riskUnavailable, setRiskUnavailable] = useState(false);
  const [writableInfo, setWritableInfo] = useState<{ unguarded: { id: string; name: string; highCount: number }[]; safeWritableCount: number }>({ unguarded: [], safeWritableCount: 0 });

  useEffect(() => {
    let active = true;
    let timer: number;
    const load = async () => {
      try {
        const [summary, calls] = await Promise.all([api.stats(), api.queryCalls({ limit: 5 })]);
        if (!active) return;
        setStats(summary);
        setRecent(calls.items);
        setUpdated(Date.now());
        setFailed(false);
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) timer = window.setTimeout(load, 4000);
      }
    };
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [retry, callsRevision]);

  // 计算「需要关注」中的可写配置档 Delete* 风险（用后端 preview 的真实命中高危数）
  useEffect(() => {
    if (!bootstrap) return;
    let alive = true;
    const check = async () => {
      const writable = bootstrap.profiles.filter((p) => p.enabled && !p.readonly);
      const unguarded: { id: string; name: string; highCount: number }[] = [];
      let safe = 0;
      let incomplete = false;
      await Promise.all(writable.map(async (p) => {
        try {
          const pv = await api.previewProfile(p);
          const highCount = (pv.matched_details || []).filter((m) => m.risk === 'high').length;
          if (highCount > 0) unguarded.push({ id: p.id, name: p.name, highCount });
          else safe++;
        } catch { incomplete = true; }
      }));
      if (alive) setRiskUnavailable(incomplete);
      if (alive) setWritableInfo({ unguarded, safeWritableCount: safe });
    };
    check();
    const t = setInterval(check, 8000);
    return () => { alive = false; clearInterval(t); };
  }, [bootstrap?.profiles]);

  if (!bootstrap) return null;

  const enabledProfiles = bootstrap.profiles.filter(p => p.enabled);
  // 需要关注规则（全部基于真实状态计算）
  const alerts: { tone: 'warn' | 'info'; text: string; actionLabel: string; onClick: () => void }[] = [];
  if (stats && stats.error_calls > 0) {
    const topErr = (stats.error_codes || []).slice(0, 2).map((e) => `${e.code} ×${e.count}`).join('、');
    alerts.push({
      tone: 'warn',
      text: `累计调用失败 ${stats.error_calls} 次${topErr ? ` · ${topErr}` : ''}`,
      actionLabel: '查看失败记录',
      onClick: () => setTab('observability', { failuresOnly: true }),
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
  if (!riskUnavailable && writableInfo.safeWritableCount > 0 && writableInfo.unguarded.length === 0) {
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

  if (riskUnavailable) alerts.push({
    tone: 'warn', text: '部分可写配置档暂时无法检查高危接口', actionLabel: '查看配置档', onClick: () => setTab('profiles'),
  });

  return (
    <div className="dashboard">
      <section className="panel metrics" aria-label="运行指标">
        <button type="button" onClick={() => setTab('profiles')}>
          <span><Icon name="boxes" />MCP 工具</span>
          <b>{stats?.tool_total.toLocaleString() ?? '—'}</b>
          <small>已启用 {enabledProfiles.length} / {bootstrap.profiles.length} 个配置档</small>
        </button>
        <button type="button" onClick={() => setTab('observability')}>
          <span><Icon name="activity" />累计调用</span>
          <b>{stats?.total_calls.toLocaleString() ?? '—'}</b>
          <small>执行中 {stats?.active_calls ?? '—'} 次</small>
        </button>
        <button type="button" onClick={() => setTab('observability')}>
          <span><Icon name="check-circle" />调用成功率</span>
          <b>{stats?.total_calls ? <>{stats.success_rate}<em>%</em></> : '—'}</b>
          <small>成功 {stats?.success_calls.toLocaleString() ?? '—'} · 失败 {stats?.error_calls.toLocaleString() ?? '—'}</small>
        </button>
        <button type="button" onClick={() => setTab('observability')}>
          <span><Icon name="clock" />平均耗时</span>
          <b>{stats?.total_calls ? <>{stats.avg_duration_ms.toLocaleString()}<em>ms</em></> : '—'}</b>
          <small>{updated ? `${formatTime(updated)} 更新` : failed ? '更新失败' : '正在加载…'}</small>
        </button>
      </section>

      {failed && <div role="status" className="dash-alert health-warn">
        <Icon name="alert" /><span>统计数据更新失败，正在重试{updated && '，当前为上次结果'}。</span>
        <button type="button" onClick={() => setRetry(n => n + 1)}>立即重试</button>
      </div>}
      {alerts.length > 0 && <section className="dash-alerts" aria-label="需要关注">
        {alerts.map((a, i) => (
          <div key={i} className={`dash-alert health-${a.tone}`}>
            <Icon name={a.tone === 'warn' ? 'alert' : 'info'} />
            <span>{a.text}</span>
            <button type="button" onClick={a.onClick}>{a.actionLabel}<Icon name="chevron-right" size={14} /></button>
          </div>
        ))}
      </section>}

      <div className="dash-grid">
        <CallTrend stats={stats} />
        <section className="panel latest">
          <div className="panel-head">
            <h2 className="panel-title">最近调用</h2>
            <button type="button" className="dash-link" onClick={() => setTab('observability')}>查看全部 <Icon name="chevron-right" size={14} /></button>
          </div>
          {recent.length === 0 ? <div className="dash-empty">
            {stats ? '暂无调用记录' : '暂无数据'}
            <button type="button" className="dash-link" onClick={() => setTab('profiles')}>查看可用工具</button>
          </div> : <div className="latest-list">
            {recent.map((r, index) => (
              <button key={r.id} type="button" className="latest-row" onClick={() => setCallDrawer({ list: recent, index })}>
                <span className={r.success ? 'result-ok' : 'result-fail'}>
                  <Icon name={r.success ? 'check-circle' : 'alert'} size={16} />
                  <span className="sr-only">{r.success ? '成功' : '失败'}</span>
                </span>
                <span>
                  <strong className="mono" title={r.tool_name}>{r.tool_name}</strong>
                  <small title={r.error_code || r.profile}>{r.profile}{!r.success && <span className="result-fail"> · {r.error_code || '失败'}</span>}</small>
                </span>
                <span className="num">{r.duration_ms} ms<small title={formatFullTime(r.timestamp_ms)}>{formatTime(r.timestamp_ms)}</small></span>
              </button>
            ))}
          </div>}
        </section>
      </div>
      <div className="dash-grid access-grid">
        <ClientAccess bootstrap={bootstrap} />
        <Sessions bootstrap={bootstrap} />
      </div>
    </div>
  );
}
