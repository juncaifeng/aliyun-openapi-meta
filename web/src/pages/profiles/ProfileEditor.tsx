import React, { useState } from 'react';
import { useConsole } from '../../context/ConsoleContext';
import type { PreviewResult, Profile, ProductRule, ProfileSummary } from '../../types';
import { Switch } from '../../components/Primitives';
import { Icon } from '../../components/Icon';
import { RuleCard } from './RuleCard';
import { toast } from '../../utils';

const REGION_OPTIONS = ['cn-hangzhou', 'cn-shanghai', 'cn-beijing', 'cn-shenzhen', 'cn-guangzhou', 'cn-chengdu', 'ap-southeast-1', 'ap-southeast-5', 'us-east-1', 'us-west-1', 'eu-central-1'];

export function ProfileEditor({
  profile,
  selectedKey,
  pv,
  catalogNames,
  catalogDirs,
  summariesMap,
  onOpenWizard,
}: {
  profile: Profile;
  selectedKey: string;
  pv?: PreviewResult;
  catalogNames: Record<string, string>;
  catalogDirs: Set<string>;
  summariesMap: Record<string, ProfileSummary>;
  onOpenWizard: () => void;
}) {
  const {
    drafts, bootstrap, updateDraft, discardDraft, startNewDraft, requestSaveDrafts, deleteProfileById,
    openConfirm, setGlobalSearchOpen, setAddProductOpen, setOpenApiImportOpen, reloadMeta,
    sessions, configVersion, lastSaveReceipt,
  } = useConsole();

  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);

  const entry = drafts[selectedKey];
  const isDirty = !!entry;
  const isNew = !!entry?.isNew;
  const onlineEntry = bootstrap?.profiles.find((p) => p.id === profile.id);

  const up = (fn: (p: Profile) => Profile) => updateDraft(selectedKey, fn);
  const patch = (partial: Partial<Profile>) => up((d) => ({ ...d, ...partial }));

  const toolCount = pv?.tool_count ?? summariesMap[profile.id]?.tool_count ?? 0;
  const poolCount = pv?.total_whitelist_apis ?? pv?.pool_total ?? 0;

  // 当前配置档候选池中的高危接口数（matched_details 在 readonly=true 时只含只读接口，因此这里以排除规则/风险统计参考）
  const highDetails = (pv?.matched_details || []).filter((m) => m.risk === 'high');

  type FixKind = 'add-product' | 'open-search' | 'clamp-hybrid' | 'raise-maxout' | 'to-meta';
  const issues: { tone: 'warn' | 'info'; text: string; fix?: FixKind; label?: string }[] = [];
  if (profile.products.length === 0) {
    issues.push({ tone: 'warn', text: '尚未添加任何产品白名单，保存后模型将无法调用任何工具。', fix: 'add-product', label: '添加产品' });
  } else if (pv && poolCount === 0) {
    issues.push({ tone: 'warn', text: `白名单规则当前未命中可用接口${profile.readonly ? '（只读模式可能过滤了全部写接口）' : ''}。`, fix: 'open-search', label: '搜索接口' });
  }
  if (profile.expose_mode === 'hybrid' && poolCount > 0 && Number(profile.hybrid_flat_count) >= poolCount) {
    const targetN = Math.max(1, Math.min(10, poolCount - 1 || 1));
    issues.push({ tone: 'info', text: `hybrid 平铺上限（${profile.hybrid_flat_count}）大于等于候选池总数（${poolCount}），当前实际等同全量平铺。`, fix: 'clamp-hybrid', label: `收敛为 ${targetN} 个` });
  }
  if (Number(profile.max_output_kb) < 16) {
    issues.push({ tone: 'warn', text: `单次返回上限仅 ${profile.max_output_kb}KB，DescribeInstances 等大列表响应容易被截断。`, fix: 'raise-maxout', label: '调到 64KB' });
  }
  if (profile.expose_mode === 'flat' && poolCount > 50) {
    issues.push({ tone: 'warn', text: `平铺模式将一次性暴露 ${poolCount} 个工具（估算约 ${(poolCount * 175 / 1000).toFixed(1)}k tokens），建议收敛。`, fix: 'to-meta', label: '切换 meta 模式' });
  }

  const applyFix = (fix: FixKind) => {
    if (fix === 'add-product') setAddProductOpen(true);
    else if (fix === 'open-search') setGlobalSearchOpen(true);
    else if (fix === 'clamp-hybrid') patch({ hybrid_flat_count: Math.max(1, Math.min(10, poolCount - 1 || 1)) });
    else if (fix === 'raise-maxout') patch({ max_output_kb: 64 });
    else if (fix === 'to-meta') patch({ expose_mode: 'meta' });
  };

  const handleClone = () => {
    const copy: Profile = JSON.parse(JSON.stringify(profile));
    copy.id = `${profile.id}-copy`;
    copy.name = `${profile.name} 副本`.slice(0, 40);
    copy.enabled = false; // 克隆默认停用，确认后再开启
    startNewDraft(copy);
    toast(`已克隆为新草稿「${copy.name}」（默认停用），确认配置后点击保存并热生效`, 'info');
  };

  const handleDelete = () => {
    if (isNew) {
      discardDraft(selectedKey);
      toast('已丢弃未保存的新建草稿', 'info');
      return;
    }
    const onlineForProfile = sessions.filter((s) => s.profile_id === profile.id && s.online).length;
    openConfirm({
      title: `确认删除配置档「${profile.name}」？`,
      body: `删除后端点 ${profile.id === 'default' ? '/mcp' : `/mcp/${profile.id}`} 将不再提供此配置档服务，进行中的调用与后续 MCP 请求会失败。${onlineForProfile > 0 ? `当前有 ${onlineForProfile} 个在线 MCP 会话接入该配置档！` : ''}此操作立即生效并写入审计记录（版本号递增）。`,
      danger: true,
      okText: '确认删除',
      onOk: () => {
        deleteProfileById(profile.id).catch((e: any) => toast(e.message || '删除失败', 'error'));
      },
    });
  };

  const handleSave = async () => {
    if (!profile.name.trim()) { toast('请填写配置档名称', 'error'); return; }
    setSaving(true);
    try {
      await requestSaveDrafts([selectedKey]);
    } finally {
      setSaving(false);
    }
  };

  const onlineForThis = sessions.filter((s) => s.profile_id === profile.id && s.online);
  const syncedForThis = onlineForThis.filter((s) => s.synced_version >= configVersion || s.status === 'synced').length;

  let receiptText = '';
  if (isDirty) {
    receiptText = onlineForThis.length > 0
      ? `有未保存更改 · 保存后 ${onlineForThis.length} 个在线客户端将立即收到 tools/list_changed 推送`
      : '有未保存更改 · 点击保存后写入服务端并热生效';
  } else if (lastSaveReceipt && lastSaveReceipt.profileId === profile.id) {
    if (onlineForThis.length === 0) {
      receiptText = `✓ 配置 v${lastSaveReceipt.version} 已热生效 · 当前无在线会话，新连接将直接使用最新配置`;
    } else if (onlineForThis.every((s) => s.status === 'synced')) {
      receiptText = `✓ 配置 v${lastSaveReceipt.version} 已热生效 · ${onlineForThis.length} 个在线会话已同步（已推送 tools/list_changed）`;
    } else {
      receiptText = `✓ 配置 v${lastSaveReceipt.version} 已热生效（已推送 tools/list_changed）· ${syncedForThis}/${onlineForThis.length} 个在线客户端已重新拉取 tools/list`;
    }
  } else {
    receiptText = `线上配置已同步 · 当前配置版本 v${configVersion}`;
  }

  const regionOpts = profile.default_region && !REGION_OPTIONS.includes(profile.default_region)
    ? [profile.default_region, ...REGION_OPTIONS]
    : REGION_OPTIONS;

  return (
    <div className="page-stack" style={{ gap: 16 } as any}>
      <section className="panel">
        <div className="panel-head">
          <div>
            <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
              <h2 className="panel-title">基本配置</h2>
              {isNew ? (
                <span className="badge badge-blue">新建草稿</span>
              ) : isDirty ? (
                <span className="badge badge-amber">未保存更改</span>
              ) : (
                <span className="badge badge-green">已同步</span>
              )}
              {!profile.enabled && <span className="badge badge-slate">已停用</span>}
            </div>
            <p className="panel-sub">端点路径：<code className="mono">{profile.id === 'default' ? '/mcp' : `/mcp/${profile.id}`}</code></p>
          </div>
          <div className="od-cluster">
            <button type="button" className="btn btn-sm btn-outline preview-jump" onClick={() => {
              const panel = document.getElementById('profile-preview-col');
              panel?.focus({ preventScroll: true });
              panel?.scrollIntoView({ block: 'start' });
            }}>工具预览</button>
            <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{profile.enabled ? '已启用' : '已停用'}</span>
            <Switch checked={profile.enabled} onChange={(v) => patch({ enabled: v })} label="启用配置档" />
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '16px' } as any}>
          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="profile-name" className="field-label">配置档名称<span className="req">*</span></label>
              <input id="profile-name" className="input" value={profile.name} maxLength={40} onChange={(e) => patch({ name: e.target.value })} />
            </div>
            <div className="field">
              <label className="field-label">用途说明</label>
              <input className="input" value={profile.description} maxLength={100} onChange={(e) => patch({ description: e.target.value })} placeholder="简要说明此配置档的使用场景" />
            </div>
          </div>

          <div className="form-grid-3">
            <div className="field">
              <label className="field-label">默认地域</label>
              <select className="select mono" value={profile.default_region || ''} onChange={(e) => patch({ default_region: e.target.value || null })}>
                <option value="">自动 / 不指定</option>
                {regionOpts.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="field-label">绑定凭证（CLI 凭证）</label>
              <select className="select" value={profile.credential_id || ''} onChange={(e) => patch({ credential_id: e.target.value || null })}>
                <option value="">默认环境变量凭证</option>
                {(bootstrap?.credentials || []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.kind === 'env' ? '环境变量' : c.kind === 'profile' ? `CLI ${c.profile_name || ''}` : c.masked_ak || 'AK/SK'})</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label">单次返回上限 (KB)</label>
              <input
                type="number"
                min={1}
                max={4096}
                className="input mono"
                value={profile.max_output_kb}
                onChange={(e) => patch({ max_output_kb: Math.max(1, Math.min(4096, Number(e.target.value) || 1)) })}
              />
            </div>
          </div>

          {isNew && (
            <div className="field">
              <label className="field-label">配置档 ID（URL 路径标识）<span className="req">*</span></label>
              <input className="input mono" value={profile.id} onChange={(e) => patch({ id: e.target.value })} placeholder="如 ecs-ops" />
              <div className="field-hint">仅允许字母、数字、短横线和下划线。ID 为 default 时使用根路径 /mcp，其它 ID 使用 /mcp/&#123;id&#125;。保存后不可改名（可克隆新建）。</div>
            </div>
          )}

          <div className="od-cluster" style={{ '--od-gap': '24px', flexWrap: 'wrap' } as any}>
            <label className="od-row" style={{ '--od-gap': '10px', cursor: 'pointer' } as any}>
              <Switch checked={profile.readonly} onChange={(v) => patch({ readonly: v })} label="只读安全模式" />
              <span className="od-field">
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>强制只读模式 (readonly)</span>
                <span className="field-hint" style={{ marginTop: 0 }}>自动过滤并拦截写操作接口（Create/Delete/Start 等）</span>
              </span>
            </label>
            <label className="od-row" style={{ '--od-gap': '10px', cursor: 'pointer' } as any}>
              <Switch checked={profile.include_region_param} onChange={(v) => patch({ include_region_param: v })} label="注入 region 参数" />
              <span className="od-field">
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>自动注入 region 参数</span>
                <span className="field-hint" style={{ marginTop: 0 }}>每个工具自动附带可选 region 参数（第三方接口除外）</span>
              </span>
            </label>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">工具暴露模式 (expose_mode)</h2>
            <p className="panel-sub">决定模型在 <code className="mono">tools/list</code> 中直接看到多少个工具定义</p>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '14px' } as any}>
          <div className="mode-grid" role="group" aria-label="工具暴露模式">
            <button type="button" className="mode-card" aria-pressed={profile.expose_mode === 'flat'} onClick={() => patch({ expose_mode: 'flat' })}>
              <span className="mode-card-title">平铺 flat {profile.expose_mode === 'flat' && <span className="badge badge-blue">当前</span>}</span>
              <span className="mode-card-desc">每个白名单接口一个独立工具，模型直接挑选调用，一步到位。</span>
              <span className="mode-flow">模型可见：{profile.expose_mode === 'flat' ? toolCount : poolCount} 个工具</span>
            </button>
            <button type="button" className="mode-card" aria-pressed={profile.expose_mode === 'meta'} onClick={() => patch({ expose_mode: 'meta' })}>
              <span className="mode-card-title">检索网关 meta {profile.expose_mode === 'meta' && <span className="badge badge-blue">当前</span>}</span>
              <span className="mode-card-desc">只暴露 3 个元工具，模型先搜再调，绝不撑爆上下文。</span>
              <span className="mode-flow">search_tools → schema → call</span>
            </button>
            <button type="button" className="mode-card" aria-pressed={profile.expose_mode === 'hybrid'} onClick={() => patch({ expose_mode: 'hybrid' })}>
              <span className="mode-card-title">混合 hybrid {profile.expose_mode === 'hybrid' && <span className="badge badge-blue">当前</span>}</span>
              <span className="mode-card-desc">重要度最高的前 N 个接口平铺，长尾接口走检索元工具。</span>
              <span className="mode-flow">Top {profile.hybrid_flat_count} 平铺 + 3 个元工具</span>
            </button>
          </div>

          {profile.expose_mode === 'hybrid' && (
            <div className="field" style={{ background: 'var(--surface-subtle)', padding: '10px 12px', borderRadius: 8 }}>
              <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
                <label className="field-label" style={{ margin: 0 }}>平铺接口数量上限 hybrid_flat_count</label>
                <span className="mono" style={{ fontSize: 13, fontWeight: 700, color: 'var(--brand)' }}>{profile.hybrid_flat_count} 个</span>
              </div>
              <input
                type="range"
                min={1}
                max={200}
                value={profile.hybrid_flat_count}
                onChange={(e) => patch({ hybrid_flat_count: Number(e.target.value) })}
                style={{ width: '100%', accentColor: 'var(--brand)' }}
                aria-label="hybrid 平铺数量"
              />
            </div>
          )}

          <div className="info-box">
            <strong>当前配置效果：</strong>白名单命中候选池 <strong className="mono">{poolCount}</strong> 个接口{profile.readonly ? `（只读模式已过滤 ${pv?.readonly_skipped_count ?? 0} 个写接口）` : ''}；模型在 tools/list 中实际看到 <strong className="mono">{toolCount}</strong> 个工具。
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head" style={{ paddingTop: 12, paddingBottom: 12 }}>
          <span className="panel-title" style={{ fontSize: 13.5 }}>配置体检</span>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{issues.length === 0 ? '规则与模式匹配良好' : `${issues.length} 条优化建议（可一键修复到草稿）`}</span>
        </div>
        <div className="panel-body" style={{ paddingTop: 4, paddingBottom: 12 }}>
          {!profile.readonly && highDetails.length > 0 && (
            <div className="health-item health-warn" style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 12.5 }}>⚠ 可写模式包含 {highDetails.length} 个高危 Delete/释放类接口，保存时模型可调用不可逆删除操作。</span>
              <button type="button" className="btn btn-sm btn-outline" style={{ height: 26, fontSize: 11.5, background: 'var(--surface)', flex: 'none' }} onClick={() => patch({ readonly: true })}>开启只读</button>
            </div>
          )}
          {issues.length === 0 ? (
            <div className="health-item health-ok" style={{ marginTop: 0 }}><span>✓ 配置体检通过：白名单与暴露模式匹配良好</span></div>
          ) : (
            issues.map((it, i) => (
              <div key={i} className={`health-item health-${it.tone}`} style={i === 0 ? { marginTop: 0 } : undefined}>
                <span style={{ fontSize: 12.5 }}>{it.text}</span>
                {it.fix && <button type="button" className="btn btn-sm btn-outline" style={{ height: 26, fontSize: 11.5, background: 'var(--surface)', flex: 'none' }} onClick={() => applyFix(it.fix!)}>{it.label}</button>}
              </div>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap', gap: 10 } as any}>
          <div>
            <h2 className="panel-title">产品与 API 白名单规则</h2>
            <p className="panel-sub">支持精确接口名与 <code className="mono">Describe*</code> 通配符；接口列表留空代表该产品全部非废弃接口</p>
          </div>
          <div className="od-cluster" style={{ '--od-gap': '6px', flexWrap: 'wrap' } as any}>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setGlobalSearchOpen(true)}>
              <Icon name="search" size={13} /> 全局搜索接口
            </button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAddProductOpen(true)}>
              <Icon name="plus" size={13} /> 添加产品
            </button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setOpenApiImportOpen(true)}>
              <Icon name="upload" size={13} /> 导入 OpenAPI
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={reloading}
              onClick={async () => {
                setReloading(true);
                try { await reloadMeta(); } catch (e: any) { toast(e.message || '刷新元数据失败', 'error'); } finally { setReloading(false); }
              }}
            >
              <Icon name="refresh" size={13} /> {reloading ? '刷新中...' : '刷新元数据'}
            </button>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '12px' } as any}>
          {profile.products.length === 0 && (
            <div className="empty" style={{ textAlign: 'center', padding: '24px 12px' }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>尚未配置产品白名单</div>
              <p style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 12 }}>添加云产品、全局搜索具体接口或导入 OpenAPI 文档来圈定工具范围。</p>
              <div className="od-cluster" style={{ justifyContent: 'center' } as any}>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setAddProductOpen(true)}>+ 添加产品</button>
                <button type="button" className="btn btn-sm btn-outline" onClick={onOpenWizard}>从模板新建</button>
              </div>
            </div>
          )}
          {profile.products.map((r: ProductRule, idx: number) => (
            <RuleCard
              key={`${r.product}-${idx}`}
              rule={r}
              index={idx}
              profile={profile}
              catalogName={catalogNames[r.product.toLowerCase()]}
              isCatalogProduct={catalogDirs.has(r.product.toLowerCase())}
              pv={pv}
              onChange={(nr) => up((d) => ({ ...d, products: d.products.map((x, i) => (i === idx ? nr : x)) }))}
              onRemove={() => up((d) => ({ ...d, products: d.products.filter((_, i) => i !== idx) }))}
            />
          ))}
        </div>
      </section>

      <div className="editor-actions" data-dirty={isDirty || isNew}>
        <div className="od-cluster" style={{ '--od-gap': '8px', flexWrap: 'wrap' } as any}>
          <button type="button" className="btn btn-outline" onClick={handleClone}>
            <Icon name="copy" size={13} /> 克隆
          </button>
          <button type="button" className="btn btn-outline" disabled={!isDirty} onClick={() => discardDraft(selectedKey)}>
            放弃更改
          </button>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            disabled={!isNew && (bootstrap?.profiles.length || 0) <= 1}
            title={!isNew && (bootstrap?.profiles.length || 0) <= 1 ? '系统至少保留一个配置档' : undefined}
            onClick={handleDelete}
          >
            {isNew ? '删除草稿' : '删除配置档'}
          </button>
        </div>
        <div className="od-cluster" style={{ '--od-gap': '12px', flexWrap: 'wrap' } as any}>
          <span style={{ fontSize: 12, color: 'var(--text-3)', maxWidth: 420 }}>{receiptText}</span>
          <button type="button" className="btn btn-primary" disabled={saving || (!isDirty && !isNew)} onClick={handleSave}>
            <Icon name="check" size={14} /> {saving ? '保存中...' : isNew ? '创建并热生效' : '保存并热生效'}
          </button>
        </div>
      </div>
      {!isDirty && !onlineEntry && isNew && null}
    </div>
  );
}
