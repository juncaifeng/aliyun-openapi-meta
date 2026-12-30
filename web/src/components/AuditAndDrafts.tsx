import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { HistoryItem } from '../types';
import { OdDialog } from './Primitives';
import { formatFullTime, toast } from '../utils';

function SnapshotActions({ item, busy, onRollback }: { item: HistoryItem; busy: boolean; onRollback: (it: HistoryItem, pid: string) => void }) {
  const [chosenPid, setChosenPid] = useState<string>(item.profile_id || item.profiles_snapshot[0]?.id || '');
  const snapProfiles = item.profiles_snapshot;

  if (!item.has_profile_snapshot || snapProfiles.length === 0) return null;

  if (item.profile_id && snapProfiles.some((p) => p.id === item.profile_id)) {
    return (
      <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={() => onRollback(item, item.profile_id!)}>
        {busy ? '回滚中...' : '回滚到此快照'}
      </button>
    );
  }

  // 基线 / 系统设置等包含多个配置档的快照：选择具体配置档回滚
  const effectivePid = snapProfiles.some((p) => p.id === chosenPid) ? chosenPid : snapProfiles[0].id;
  return (
    <div className="od-cluster" style={{ '--od-gap': 6 } as any}>
      <select
        className="select"
        style={{ width: 'auto', minWidth: 120, height: 30, fontSize: 12 }}
        value={effectivePid}
        onChange={(e) => setChosenPid(e.target.value)}
        aria-label="选择要回滚的配置档"
      >
        {snapProfiles.map((p) => <option key={p.id} value={p.id}>配置档：{p.name}</option>)}
      </select>
      <button type="button" className="btn btn-sm btn-outline" disabled={busy || !effectivePid} onClick={() => onRollback(item, effectivePid)}>
        {busy ? '回滚中...' : '回滚此档到此快照'}
      </button>
    </div>
  );
}

export function AuditDrawer() {
  const { auditOpen, setAuditOpen, refreshBootstrap, openConfirm, drafts, discardDraft } = useConsole();
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [curVer, setCurVer] = useState(0);
  const [filter, setFilter] = useState<'all' | 'profile' | 'settings'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async () => {
    try {
      const r = await api.configHistory();
      setItems(r.items);
      setCurVer(r.current_config_version);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (auditOpen) load();
  }, [auditOpen]);

  const doRollback = (it: HistoryItem, pid: string) => {
    if (!pid) return;
    const affectedDraftKeys = Object.keys(drafts).filter((k) => k === pid || drafts[k].draft.id === pid);
    const pName = it.profiles_snapshot.find((p) => p.id === pid)?.name || pid;
    openConfirm({
      title: '确认回滚到此配置快照？',
      body: `将把配置档「${pName}」恢复到版本 v${it.version}（${formatFullTime(it.timestamp_ms)}）快照中的配置。${affectedDraftKeys.length > 0 ? '注意：该配置档当前有未保存草稿，回滚将清理这些草稿。' : ''}${it.profile_id !== pid ? '（本次仅恢复所选配置档，不影响其它配置档。）' : ''}回滚会生成新的递增版本号，不会倒退版本，并记录一条新的审计记录。`,
      danger: false,
      okText: '确认回滚',
      onOk: async () => {
        setBusyId(it.id);
        try {
          const r = await api.rollbackConfig(it.id, pid);
          affectedDraftKeys.forEach((k) => discardDraft(k));
          await refreshBootstrap();
          await load();
          toast(`已回滚配置档「${pName}」并生成新版本 v${r.config_version}`, 'success');
        } catch (e: any) {
          toast(e.message || '回滚失败', 'error');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const filtered = items.filter((it) => {
    if (filter === 'profile') return !!it.profile_id || it.action === 'baseline';
    if (filter === 'settings') return !it.profile_id && it.action !== 'baseline';
    return true;
  });

  const actionBadge = (a: string) => {
    const map: Record<string, string> = {
      baseline: '初始基线', save_profile: '保存', create_profile: '新建', clone_profile: '克隆',
      delete_profile: '删除', rollback: '回滚', settings: '安全设置',
    };
    return map[a] || a;
  };

  return (
    <OdDialog
      open={auditOpen}
      onClose={() => setAuditOpen(false)}
      kind="drawer"
      title="配置变更审计与回滚"
      subtitle={`每次写入配置均保存快照（最多保留 50 份）· 当前线上配置版本 v${curVer}`}
      footer={<button type="button" className="btn btn-outline" onClick={() => setAuditOpen(false)}>关闭</button>}
    >
      <div className="od-cluster" style={{ '--od-gap': 6, marginBottom: 12 } as any}>
        {([['all', '全部'], ['profile', '配置档变更'], ['settings', '系统设置']] as const).map(([k, l]) => (
          <button key={k} type="button" className={`btn btn-sm ${filter === k ? 'btn-soft' : 'btn-outline'}`} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>

      <div className="od-stack" style={{ '--od-gap': 10 } as any}>
        {filtered.length === 0 && <div className="info-box">当前过滤条件下暂无审计记录。保存配置档或修改系统设置后自动生成记录。</div>}
        {filtered.map((it) => (
          <div key={it.id} className="audit-card">
            <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
              <div className="od-cluster" style={{ '--od-gap': 6 } as any}>
                <span className={`badge ${it.action === 'rollback' ? 'badge-amber' : it.action === 'baseline' ? 'badge-blue' : 'badge-slate'}`}>{actionBadge(it.action)}</span>
                <strong style={{ fontSize: 13 }}>{it.profile_name || (it.profile_id ? it.profile_id : it.action === 'baseline' ? '配置基线（全部配置档）' : '系统安全设置')}</strong>
                <code className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>v{it.version}</code>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{formatFullTime(it.timestamp_ms)}</span>
            </div>
            <div className="od-stack" style={{ '--od-gap': 2, margin: '8px 0' } as any}>
              {it.diff_summary.map((d, i) => <div key={i} style={{ fontSize: 12, color: 'var(--text-2)' }}>• {d}</div>)}
            </div>
            <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } as any}>
              <span className={`badge ${it.matches_current ? 'badge-green' : 'badge-slate'}`}>
                {it.matches_current ? (it.profile_id ? '该档快照与当前线上一致' : '快照与当前线上配置一致') : (it.profile_id ? '该档快照为历史版本' : '历史版本快照')}
              </span>
              <SnapshotActions item={it} busy={busyId === it.id} onRollback={doRollback} />
            </div>
            {it.profiles_snapshot.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ fontSize: 12, cursor: 'pointer', color: 'var(--text-3)' }}>展开查看该快照 JSON（{it.profiles_snapshot.length} 个配置档）</summary>
                <pre className="code-block mono" style={{ marginTop: 6, maxHeight: 220, overflow: 'auto', fontSize: 11.5 }}>
                  {JSON.stringify(it.profile_id ? it.profiles_snapshot.find((p) => p.id === it.profile_id) : it.profiles_snapshot, null, 2)}
                </pre>
              </details>
            )}
          </div>
        ))}
      </div>
    </OdDialog>
  );
}

export function DraftsCenterDrawer() {
  const { draftsCenterOpen, setDraftsCenterOpen, drafts, bootstrap, discardDraft, discardAllDrafts, requestSaveDrafts, setTab, selectKey, previews } = useConsole();
  const [busy, setBusy] = useState(false);
  const keys = Object.keys(drafts);

  const saveOne = async (k: string) => {
    setBusy(true);
    try { await requestSaveDrafts([k]); } finally { setBusy(false); }
  };
  const saveAll = async () => {
    setBusy(true);
    try { await requestSaveDrafts(Object.keys(drafts)); } finally { setBusy(false); }
  };

  return (
    <OdDialog
      open={draftsCenterOpen}
      onClose={() => setDraftsCenterOpen(false)}
      kind="drawer"
      title={`未保存草稿中心 (${keys.length})`}
      subtitle="草稿独立暂存在浏览器内存中，切换配置档不会丢失；保存时会统一进行高危风险护栏检查"
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={() => { discardAllDrafts(); setDraftsCenterOpen(false); }}>全部放弃</button>
          <button type="button" className="btn btn-primary" disabled={keys.length === 0 || busy} onClick={saveAll}>
            {busy ? '处理中...' : `全部保存并热生效 (${keys.length})`}
          </button>
        </>
      }
    >
      {keys.length === 0 ? (
        <div className="info-box">当前没有未保存的草稿。在编辑器中修改配置后，草稿会自动出现在这里。</div>
      ) : (
        <div className="od-stack" style={{ '--od-gap': 12 } as any}>
          {keys.map((k) => {
            const entry = drafts[k];
            const online = bootstrap?.profiles.find((p) => p.id === entry.draft.id);
            const diffs = entry.isNew ? [`新建配置档「${entry.draft.name || entry.draft.id}」（尚未写入服务端）`] : summarizeLocal(online, entry.draft);
            const pv = previews[k];
            return (
              <div key={k} className="draft-row">
                <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
                  <strong style={{ fontSize: 13.5 }}>{entry.draft.name || '(未命名)'} <code className="mono" style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-3)' }}>{entry.draft.id}</code></strong>
                  <span className="badge badge-amber">{entry.isNew ? '新建草稿' : '修改草稿'}</span>
                </div>
                <div className="od-stack" style={{ '--od-gap': 3, margin: '8px 0' } as any}>
                  {diffs.map((d, i) => <div key={i} style={{ fontSize: 12, color: 'var(--text-2)' }}>• {d}</div>)}
                  {pv && <div style={{ fontSize: 12, color: 'var(--brand)' }}>模型可见工具：{pv.total_whitelist_apis ?? '-'} → {pv.tool_count} 个工具（当前草稿预览）</div>}
                </div>
                <div className="od-row" style={{ justifyContent: 'flex-end', gap: 8 } as any}>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => { selectKey(k); setTab('profiles'); setDraftsCenterOpen(false); }}>去编辑</button>
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => discardDraft(k)}>放弃此项</button>
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => saveOne(k)}>仅保存此项</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </OdDialog>
  );
}

import { summarizeDraftDiff as summarizeLocal } from '../utils';