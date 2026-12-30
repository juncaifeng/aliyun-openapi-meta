import { useState } from 'react';
import type { StatsData } from '../types';

function describeHour(h: StatsData['hourly'][number]) {
  return `${h.label} 成功 ${h.success} 次，失败 ${h.error} 次`;
}

export function CallTrend({ stats }: { stats: StatsData | null }) {
  const [hours, setHours] = useState(24);
  const [cursor, setCursor] = useState<number | null>(null);
  const hourly = stats?.hourly.slice(-hours) ?? [];
  const success = hourly.reduce((sum, h) => sum + h.success, 0);
  const error = hourly.reduce((sum, h) => sum + h.error, 0);
  const peak = Math.max(1, ...hourly.map(h => h.success + h.error));
  const steps = Math.min(peak, 4);
  const ceiling = Math.ceil(peak / steps) * steps;
  const selected = cursor === null ? null : hourly[cursor];

  const inspect = (e: React.PointerEvent<HTMLDivElement>) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - left) / width * hourly.length);
    setCursor(Math.max(0, Math.min(hourly.length - 1, i)));
  };

  return (
    <section className="panel trend" aria-label="调用趋势">
      <div className="panel-head">
        <h2 className="panel-title">调用趋势</h2>
        <div className="seg-tabs" role="group" aria-label="查看最近几小时">
          {[6, 12, 24].map(n => (
            <button key={n} type="button" aria-pressed={hours === n} className="seg-tab"
              onClick={() => { setHours(n); setCursor(null); }}>{n} 小时</button>
          ))}
        </div>
      </div>
      {!stats || success + error === 0 ? (
        <p className="dash-empty">{stats ? `最近 ${hours} 小时没有调用` : '暂无趋势数据'}</p>
      ) : (
        <>
          <div className="trend-totals">
            <span>共 <b>{(success + error).toLocaleString()}</b> 次</span>
            <span><i className="dot ok-bar" />成功 <b>{success.toLocaleString()}</b></span>
            <span><i className="dot err-bar" />失败 <b>{error.toLocaleString()}</b></span>
          </div>
          <div className="trend-plot">
            {Array.from({ length: steps + 1 }, (_, i) => (
              <div className="trend-line" key={i} style={{ bottom: (100 * i / steps) + '%' }}>
                <span>{(ceiling * i / steps).toLocaleString('zh-CN', { notation: 'compact' })}</span>
              </div>
            ))}
            <div className="trend-columns" role="slider" tabIndex={0}
              aria-label="每小时调用次数" aria-valuemin={0} aria-valuemax={hourly.length - 1}
              aria-valuenow={cursor ?? hourly.length - 1}
              aria-valuetext={describeHour(selected ?? hourly[hourly.length - 1])}
              onPointerMove={inspect} onPointerDown={inspect}
              onPointerLeave={e => { if (e.pointerType === 'mouse') setCursor(null); }}
              onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setCursor(hourly.length - 1); }}
              onBlur={() => setCursor(null)}
              onKeyDown={e => {
                const current = cursor ?? hourly.length - 1;
                const targets: Record<string, number> = {
                  ArrowRight: current + 1, ArrowUp: current + 1, ArrowLeft: current - 1,
                  ArrowDown: current - 1, Home: 0, End: hourly.length - 1,
                };
                if (e.key === 'Escape') setCursor(null);
                if (!Object.hasOwn(targets, e.key)) return;
                e.preventDefault();
                setCursor(Math.max(0, Math.min(hourly.length - 1, targets[e.key])));
              }}>
              {hourly.map((h, i) => (
                <div key={i} className={cursor === i ? 'trend-column inspected' : 'trend-column'}>
                  {h.error > 0 && <span className="err-bar" style={{ height: (100 * h.error / ceiling) + '%' }} />}
                  <span className="ok-bar" style={{ height: (100 * h.success / ceiling) + '%' }} />
                </div>
              ))}
              {selected && cursor !== null && (
                <div className="trend-tip" aria-hidden="true" style={{ left: `clamp(72px, ${100 * (cursor + 0.5) / hourly.length}%, 100% - 72px)` }}>
                  <b>{selected.label}</b> · {selected.success + selected.error} 次<br />
                  成功 {selected.success}　失败 {selected.error}
                </div>
              )}
            </div>
            <div className="trend-labels" aria-hidden="true">
              {hourly.map((h, i) => (
                <span key={i}>{i % (hours / 6) === 0 ? h.label : ''}</span>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
