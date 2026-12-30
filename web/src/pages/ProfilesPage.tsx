import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { ProductItem, ProfileSummary } from '../types';
import { Icon } from '../components/Icon';
import { ProfileEditor } from './profiles/ProfileEditor';
import { PreviewPanel } from './profiles/PreviewPanel';

export function ProfilesPage() {
  const {
    bootstrap, drafts, selectedKey, selectKey, getEffectiveProfile, previews, setPreview,
    setWizardOpen, metaRevision, draftCount, setDraftsCenterOpen,
  } = useConsole();

  const [catalog, setCatalog] = useState<ProductItem[]>([]);
  const [summaries, setSummaries] = useState<ProfileSummary[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const reqSeq = useRef(0);

  useEffect(() => {
    api.listProducts('', 600).then((r) => setCatalog(r.items)).catch(() => {});
  }, [metaRevision]);

  useEffect(() => {
    api.listProfiles().then((r) => setSummaries(r.items)).catch(() => {});
  }, [bootstrap, metaRevision]);

  const catalogNames = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of catalog) {
      m[c.dir.toLowerCase()] = c.name_zh || c.code;
      if (c.code) m[c.code.toLowerCase()] = c.name_zh || c.code;
    }
    return m;
  }, [catalog]);

  const catalogDirs = useMemo(() => {
    const s = new Set<string>();
    for (const c of catalog) {
      s.add(c.dir.toLowerCase());
      if (c.code) s.add(c.code.toLowerCase());
    }
    return s;
  }, [catalog]);

  const summariesMap = useMemo(() => {
    const m: Record<string, ProfileSummary> = {};
    for (const s of summaries) m[s.profile.id] = s;
    return m;
  }, [summaries]);

  // 左栏列表：新建草稿在前，线上配置档在后
  const listItems = useMemo(() => {
    const newItems = Object.entries(drafts)
      .filter(([, e]) => e.isNew)
      .map(([k, e]) => ({ key: k, prof: e.draft, isNew: true, hasDraft: true }));
    const onlineItems = (bootstrap?.profiles || []).map((p) => ({
      key: p.id,
      prof: getEffectiveProfile(p.id) || p,
      isNew: false,
      hasDraft: !!drafts[p.id],
    }));
    return [...newItems, ...onlineItems];
  }, [drafts, bootstrap, getEffectiveProfile]);

  const activeItem = listItems.find((x) => x.key === selectedKey) || listItems[0];
  const effective = activeItem?.prof;
  const effectiveKey = activeItem?.key || selectedKey;
  const effectiveJson = effective ? JSON.stringify(effective) : '';

  // 草稿变化时防抖请求服务端真实预览（防竞态序号保护）
  useEffect(() => {
    if (!effective) return;
    const mySeq = ++reqSeq.current;
    setPreviewLoading(true);
    const t = setTimeout(async () => {
      try {
        const pv = await api.previewProfile(JSON.parse(effectiveJson));
        if (mySeq === reqSeq.current) setPreview(effectiveKey, pv);
      } catch { /* 静默忽略瞬时预览失败 */ } finally {
        if (mySeq === reqSeq.current) setPreviewLoading(false);
      }
    }, 240);
    return () => clearTimeout(t);
  }, [effectiveJson, effectiveKey, setPreview]);

  const modeLabel = (m: string) => (m === 'meta' ? '检索网关' : m === 'hybrid' ? '混合模式' : '平铺模式');

  if (!bootstrap) return null;

  return (
    <div className="page-stack">
      <div className="mobile-profile-bar">
        <select className="select" aria-label="选择配置档" value={effectiveKey} onChange={(e) => selectKey(e.target.value)}>
          {listItems.map((it) => <option key={it.key} value={it.key}>{it.prof.name} ({it.prof.id}){it.hasDraft ? ' [草稿]' : ''}</option>)}
        </select>
        <button type="button" className="btn btn-outline" onClick={() => setWizardOpen(true)}>新建</button>
      </div>

      <div className="profiles-layout">
        <div className="profiles-col-list sticky-col">
          <div className="od-row" style={{ justifyContent: 'space-between', marginBottom: 10, padding: '0 2px' } as any}>
            <span style={{ fontSize: 13, fontWeight: 650, color: 'var(--text-2)' }}>配置档列表 ({listItems.length})</span>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setWizardOpen(true)}>
              <Icon name="plus" size={12} /> 新建
            </button>
          </div>
          <div className="od-stack" style={{ '--od-gap': '8px' } as any}>
            {listItems.map((it) => {
              const p = it.prof;
              const tc = previews[it.key]?.tool_count ?? (!it.hasDraft ? summariesMap[p.id]?.tool_count : undefined);
              const isSel = it.key === effectiveKey;
              return (
                <button
                  key={it.key}
                  type="button"
                  className="profile-item"
                  aria-current={isSel ? 'true' : 'false'}
                  onClick={() => selectKey(it.key)}
                >
                  <span className="profile-item-name">
                    <span className="od-truncate" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 } as any}>
                      {it.hasDraft && <span className="color-dot-draft" title="有未保存草稿" />}
                      {p.name || '(未命名)'}
                    </span>
                  </span>
                  <span className="profile-item-id">{p.id}{it.isNew ? ' · 未保存' : ''}</span>
                  <span className="od-cluster" style={{ '--od-gap': '5px', flexWrap: 'wrap' } as any}>
                    {it.isNew ? (
                      <span className="badge badge-amber">草稿</span>
                    ) : p.readonly ? (
                      <span className="badge badge-green">只读</span>
                    ) : (
                      <span className="badge badge-amber">读写</span>
                    )}
                    <span className="badge badge-slate">{modeLabel(p.expose_mode)}</span>
                    {!p.enabled && <span className="badge badge-slate">停用</span>}
                    <span style={{ fontSize: 11, color: 'var(--text-3)', marginLeft: 'auto' }} className="mono">{tc !== undefined ? `${tc} 工具` : ''}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {draftCount > 0 && (
            <button type="button" className="btn btn-sm btn-soft" style={{ width: '100%', marginTop: 10 }} onClick={() => setDraftsCenterOpen(true)}>
              多草稿中心 ({draftCount} 份未保存)
            </button>
          )}

          <div className="info-box" style={{ marginTop: 12, fontSize: 12 }}>
            <strong>热更新提示</strong><br />
            修改白名单或只读开关后点击「保存并热生效」，已连接的 MCP 会话不断开，下一次 <code className="mono">tools/list</code> 立即生效。切换配置档不会丢失各档未保存草稿。
          </div>
        </div>

        <div id="profile-editor-col" tabIndex={-1}>
          {effective ? (
            <ProfileEditor
              key={effectiveKey}
              profile={effective}
              selectedKey={effectiveKey}
              pv={previews[effectiveKey]}
              catalogNames={catalogNames}
              catalogDirs={catalogDirs}
              summariesMap={summariesMap}
              onOpenWizard={() => setWizardOpen(true)}
            />
          ) : (
            <section className="panel">
              <div className="panel-body" style={{ textAlign: 'center', padding: 40 }}>
                <p style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 12 }}>暂无配置档</p>
                <button type="button" className="btn btn-primary" onClick={() => setWizardOpen(true)}>新建配置档</button>
              </div>
            </section>
          )}
        </div>

        <div className="preview-col sticky-col" id="profile-preview-col" tabIndex={-1}>
          {effective && <PreviewPanel profile={effective} pv={previews[effectiveKey]} loading={previewLoading} />}
        </div>
      </div>
    </div>
  );
}
