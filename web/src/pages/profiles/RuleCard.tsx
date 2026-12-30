import React, { useState } from 'react';
import type { GenericAuth, MatchedDetail, PreviewResult, ProductRule, Profile } from '../../types';
import { Icon } from '../../components/Icon';
import { toast, wildcardMatch } from '../../utils';

function authKindOf(a?: GenericAuth | null): string {
  if (!a || !a.kind || a.kind === 'none') return 'none';
  return a.kind;
}

export function RuleCard({
  rule,
  index,
  profile,
  catalogName,
  isCatalogProduct,
  pv,
  onChange,
  onRemove,
}: {
  rule: ProductRule;
  index: number;
  profile: Profile;
  catalogName?: string;
  isCatalogProduct: boolean;
  pv?: PreviewResult;
  onChange: (r: ProductRule) => void;
  onRemove: () => void;
}) {
  const [matchInput, setMatchInput] = useState('');
  const [exInput, setExInput] = useState('');
  const [filterText, setFilterText] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [passDraft, setPassDraft] = useState('');

  const isThird = !!rule.base_url || !isCatalogProduct;
  const authKind = authKindOf(rule.auth);

  const patterns = rule.apis.length === 0 ? ['*'] : rule.apis;
  const matchesOwnRule = (action: string) => {
    if (!patterns.some((p) => wildcardMatch(p, action))) return false;
    if ((rule.exclude || []).some((x) => wildcardMatch(x, action))) return false;
    return true;
  };

  // 当前规则实际命中的可暴露接口明细（后端 matched_details 已应用只读过滤）
  const exposedDetails: MatchedDetail[] = (pv?.matched_details || []).filter((m) => {
    const sameProd = m.product.toLowerCase() === rule.product.toLowerCase();
    if (!sameProd) return false;
    return matchesOwnRule(m.action);
  });

  // 只读过滤前的白名单命中清单（用于快照锁定 & 完整命中视图）
  const wlNamesForProd = pv?.whitelist_matches
    ? Object.entries(pv.whitelist_matches)
        .filter(([k]) => k.toLowerCase() === rule.product.toLowerCase())
        .flatMap(([, arr]) => arr)
    : null;
  const allHitNames = wlNamesForProd ? wlNamesForProd.filter(matchesOwnRule) : exposedDetails.map((m) => m.action);
  const uniqueHitNames = Array.from(new Set(allHitNames));

  const detailByAction = new Map<string, MatchedDetail>();
  for (const m of exposedDetails) detailByAction.set(m.action, m);

  const readItems = exposedDetails.filter((m) => m.risk === 'read');
  const writeItems = exposedDetails.filter((m) => m.risk === 'write');
  const highItems = exposedDetails.filter((m) => m.risk === 'high');

  const hasDeleteExclude = (rule.exclude || []).some((e) => /delete|release|terminate|destroy/i.test(e));

  const filteredHits = uniqueHitNames.filter((n) => !filterText.trim() || n.toLowerCase().includes(filterText.trim().toLowerCase()));
  const visibleHits = showAll ? filteredHits : filteredHits.slice(0, 12);

  const addPattern = (kind: 'apis' | 'exclude', raw: string) => {
    const v = raw.trim();
    if (!v) return;
    const cur = rule[kind] || [];
    if (cur.includes(v)) {
      toast('该规则已存在', 'info');
      return;
    }
    onChange({ ...rule, [kind]: [...cur, v] });
    if (kind === 'apis') setMatchInput('');
    else setExInput('');
  };

  const removePattern = (kind: 'apis' | 'exclude', idx: number) => {
    onChange({ ...rule, [kind]: (rule[kind] || []).filter((_, i) => i !== idx) });
  };

  const excludeExact = (action: string) => {
    const ex = rule.exclude || [];
    const nextApis = rule.apis.filter((a) => a !== action);
    onChange({
      ...rule,
      apis: nextApis,
      exclude: ex.includes(action) ? ex : [...ex, action],
    });
  };

  const updateAuth = (patch: Partial<GenericAuth>, kindOverride?: string) => {
    const kind = kindOverride !== undefined ? kindOverride : authKind;
    if (kind === 'none') {
      onChange({ ...rule, auth: null });
      return;
    }
    const prev: GenericAuth = rule.auth || { kind };
    onChange({ ...rule, auth: { ...prev, ...patch, kind } });
  };

  const lockSnapshot = () => {
    const names = wlNamesForProd ? wlNamesForProd.filter(matchesOwnRule) : uniqueHitNames;
    const uniq = Array.from(new Set(names));
    if (uniq.length === 0) {
      toast('当前规则没有命中的接口，无法锁定空快照', 'error');
      return;
    }
    onChange({
      ...rule,
      locked: true,
      unlocked_apis: rule.locked && rule.unlocked_apis ? rule.unlocked_apis : (rule.apis.length ? [...rule.apis] : ['*']),
      apis: uniq,
    });
    toast(`已把 ${uniq.length} 个命中接口固化为快照（写入草稿），保存后即使上游新增接口也不会自动纳入`, 'info');
  };

  const unlockSnapshot = () => {
    const restored = rule.unlocked_apis && rule.unlocked_apis.length ? rule.unlocked_apis : ['*'];
    onChange({ ...rule, locked: false, apis: restored, unlocked_apis: null });
    toast(`已解锁快照，恢复匹配表达式：${restored.join(', ')}`, 'info');
  };

  return (
    <div className="rule-card" data-rule-card={index}>
      <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
        <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
          <strong style={{ fontSize: 13.5 }}>{catalogName || rule.product}</strong>
          <code className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>{rule.product}</code>
          {isThird && <span className="badge badge-blue">第三方 HTTP</span>}
          {rule.locked && (
            <span className="shield-tag shield-amber"><Icon name="layers" size={11} /> 已锁定快照</span>
          )}
        </div>
        <div className="od-row" style={{ '--od-gap': '8px' } as any}>
          <label className="od-row" style={{ '--od-gap': '6px', fontSize: 12, color: 'var(--text-3)' } as any}>
            版本
            <input
              type="text"
              className="input mono"
              style={{ width: 118, height: 28, fontSize: 12 }}
              value={rule.version || ''}
              placeholder="默认版本"
              onChange={(e) => onChange({ ...rule, version: e.target.value || null })}
              aria-label={`${rule.product} 版本`}
            />
          </label>
          <button
            type="button"
            className={`btn btn-sm ${rule.locked ? 'btn-soft' : 'btn-outline'}`}
            style={{ height: 28, fontSize: 12 }}
            onClick={rule.locked ? unlockSnapshot : lockSnapshot}
            title={rule.locked ? '恢复之前的通配符匹配表达式' : '把当前命中的接口固化为显式列表，上游新增接口不再自动加入'}
          >
            {rule.locked ? '解锁快照' : '锁定当前快照'}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" style={{ color: 'var(--red-text)' }} onClick={onRemove} aria-label={`移除产品 ${rule.product}`}>
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      <div className="risk-stat-row">
        <span className="od-row" style={{ '--od-gap': '5px' } as any}><span className="api-dot" style={{ background: 'var(--green-dot)' }} />只读 {readItems.length}</span>
        {!profile.readonly && (
          <span className="od-row" style={{ '--od-gap': '5px' } as any}><span className="api-dot" style={{ background: '#d97706' }} />可逆写 {writeItems.length}</span>
        )}
        {!profile.readonly && (
          <span className="od-row" style={{ '--od-gap': '5px' } as any}>
            <span className="api-dot" style={{ background: '#e11d48' }} />高危不可逆{' '}
            <strong style={{ color: highItems.length ? 'var(--red-text)' : 'var(--text)' }}>{highItems.length}</strong>
          </span>
        )}
        {profile.readonly && uniqueHitNames.length > readItems.length && (
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>（{uniqueHitNames.length - readItems.length} 个写接口已被只读开关拦截）</span>
        )}
        <span style={{ marginLeft: 'auto' }}>
          {profile.readonly ? (
            <span className="shield-tag shield-green"><Icon name="shield" size={11} /> 只读保护已开启</span>
          ) : highItems.length > 0 ? (
            <span className="shield-tag shield-amber"><Icon name="shield-alert" size={11} /> 暴露 {highItems.length} 个高危删除类接口</span>
          ) : (
            <span className="shield-tag shield-green">
              <Icon name="shield" size={11} /> {hasDeleteExclude ? '已屏蔽删除/释放类接口' : '未命中高危接口'}
            </span>
          )}
        </span>
      </div>

      {rule.locked && (
        <div className="info-box" style={{ fontSize: 12, padding: '8px 10px' }}>
          快照锁定生效中：接口列表已固化为 {rule.apis.length} 个精确接口名，「刷新元数据」或上游新增接口不会自动进入白名单。点「解锁快照」恢复之前的匹配规则。
        </div>
      )}

      <div>
        <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 5 }}>
          匹配规则（{rule.apis.length === 0 ? '留空 = 全部接口' : `${rule.apis.length} 条规则`}{rule.locked ? ' · 快照固化清单' : ''}）
        </div>
        <div className="api-chip-wrap">
          {rule.apis.length === 0 && <span className="chip">全部接口（留空）</span>}
          {rule.apis.map((a, ai) => (
            <span
              key={`${a}-${ai}`}
              className="chip"
              style={{ background: 'var(--brand-soft)', borderColor: 'var(--brand-border)', color: 'var(--brand-hover)' }}
            >
              {a}
              <button type="button" className="chip-remove" onClick={() => removePattern('apis', ai)} aria-label={`移除规则 ${a}`}>×</button>
            </span>
          ))}
        </div>

        {(rule.exclude || []).length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>排除规则（{rule.exclude.length} 条）</div>
            <div className="api-chip-wrap">
              {rule.exclude.map((x, xi) => (
                <span key={`${x}-${xi}`} className="chip" style={{ background: 'var(--red-bg)', borderColor: 'var(--red-border)', color: 'var(--red-text)' }}>
                  {x}
                  <button type="button" className="chip-remove" style={{ color: 'var(--red-text)' }} onClick={() => removePattern('exclude', xi)} aria-label={`移除排除项 ${x}`}>×</button>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="od-cluster" style={{ '--od-gap': '6px', marginTop: 8, flexWrap: 'wrap' } as any}>
          <input
            type="text"
            className="input mono"
            style={{ width: 180, minHeight: 28, height: 28, fontSize: 11.5 }}
            placeholder={rule.locked ? '添加快照内接口名' : '接口或通配符，如 Describe*'}
            value={matchInput}
            onChange={(e) => setMatchInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addPattern('apis', matchInput); } }}
            aria-label={`添加匹配规则到 ${rule.product}`}
          />
          <button type="button" className="btn btn-sm btn-outline" onClick={() => addPattern('apis', matchInput)}>添加</button>
          <input
            type="text"
            className="input mono"
            style={{ width: 160, minHeight: 28, height: 28, fontSize: 11.5 }}
            placeholder="排除规则，如 Delete*"
            value={exInput}
            onChange={(e) => setExInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addPattern('exclude', exInput); } }}
            aria-label={`添加排除规则到 ${rule.product}`}
          />
          <button type="button" className="btn btn-sm btn-outline" onClick={() => addPattern('exclude', exInput)}>排除</button>
        </div>
      </div>

      {(isThird || rule.base_url) && (
        <div style={{ borderTop: '1px dashed var(--border)', paddingTop: 10 }} className="od-stack">
          <div className="form-grid-2">
            <div className="field">
              <label className="field-label" style={{ fontSize: 12 }}>目标服务地址 base_url</label>
              <input
                className="input mono"
                style={{ fontSize: 12 }}
                value={rule.base_url || ''}
                placeholder="https://api.example.com/v1"
                onChange={(e) => onChange({ ...rule, base_url: e.target.value || null })}
              />
            </div>
            <div className="field">
              <label className="field-label" style={{ fontSize: 12 }}>鉴权方式</label>
              <select className="select" style={{ fontSize: 12 }} value={authKind} onChange={(e) => updateAuth({}, e.target.value)}>
                <option value="none">无鉴权 (none)</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key">API Key (Header)</option>
                <option value="basic">Basic Auth</option>
              </select>
            </div>
          </div>

          {authKind === 'bearer' && (
            <div className="field">
              <label className="field-label" style={{ fontSize: 12 }}>Bearer Token（服务端已保存密钥不回显明文）</label>
              <input
                type="password"
                className="input mono"
                style={{ fontSize: 12 }}
                value={tokenDraft}
                autoComplete="new-password"
                placeholder={rule.auth?.token ? '••••••••（已设置，输入新值以替换）' : '输入 Bearer Token'}
                onChange={(e) => { setTokenDraft(e.target.value); updateAuth({ token: e.target.value }); }}
              />
            </div>
          )}

          {authKind === 'api_key' && (
            <div className="form-grid-2">
              <div className="field">
                <label className="field-label" style={{ fontSize: 12 }}>Header 名称</label>
                <input
                  className="input mono"
                  style={{ fontSize: 12 }}
                  value={rule.auth?.header_name || 'X-API-Key'}
                  onChange={(e) => updateAuth({ header_name: e.target.value })}
                />
              </div>
              <div className="field">
                <label className="field-label" style={{ fontSize: 12 }}>API Key（输入新值以替换）</label>
                <input
                  type="password"
                  className="input mono"
                  style={{ fontSize: 12 }}
                  value={apiKeyDraft}
                  autoComplete="new-password"
                  placeholder={rule.auth?.api_key ? '••••••••（已设置）' : '输入 API Key'}
                  onChange={(e) => { setApiKeyDraft(e.target.value); updateAuth({ api_key: e.target.value }); }}
                />
              </div>
            </div>
          )}

          {authKind === 'basic' && (
            <div className="form-grid-2">
              <div className="field">
                <label className="field-label" style={{ fontSize: 12 }}>用户名</label>
                <input
                  className="input mono"
                  style={{ fontSize: 12 }}
                  value={rule.auth?.username || ''}
                  onChange={(e) => updateAuth({ username: e.target.value })}
                />
              </div>
              <div className="field">
                <label className="field-label" style={{ fontSize: 12 }}>密码（输入新值以替换）</label>
                <input
                  type="password"
                  className="input mono"
                  style={{ fontSize: 12 }}
                  value={passDraft}
                  autoComplete="new-password"
                  placeholder={rule.auth?.password ? '••••••••（已设置）' : '输入密码'}
                  onChange={(e) => { setPassDraft(e.target.value); updateAuth({ password: e.target.value }); }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="pool-detail-box">
        <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 } as any}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>
            实际命中接口（{filteredHits.length}{filterText ? ` / ${uniqueHitNames.length}` : ''}）{' '}
            <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>· 点 × 可直接排除该接口</span>
          </span>
          <input
            type="search"
            className="input"
            placeholder="规则内筛选接口..."
            style={{ width: 180, minHeight: 28, height: 28, fontSize: 11.5 }}
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            aria-label={`筛选 ${rule.product} 命中接口`}
          />
        </div>
        {filteredHits.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '4px 0 6px' }}>
            {uniqueHitNames.length === 0 ? '当前匹配规则未命中接口，请调整匹配表达式或版本号。' : '没有符合筛选条件的命中接口。'}
          </div>
        ) : (
          <>
            <div className="api-chip-wrap">
              {visibleHits.map((name) => {
                const md = detailByAction.get(name);
                const blockedByRo = !md && profile.readonly;
                const dotColor = md ? (md.risk === 'read' ? 'var(--green-dot)' : md.risk === 'write' ? '#d97706' : '#e11d48') : 'var(--green-dot)';
                const tip = md
                  ? `${md.action} · ${md.risk === 'read' ? '只读' : md.risk === 'write' ? '可逆写' : '高危不可逆'} · ${md.description || ''}`
                  : `${name} · ${blockedByRo ? '只读接口（写接口被只读开关拦截）' : '白名单命中'}`;
                return (
                  <span
                    key={name}
                    className="chip"
                    title={tip}
                    style={blockedByRo ? { opacity: 0.55, borderStyle: 'dashed' } : undefined}
                  >
                    <span className="api-dot" style={{ background: blockedByRo ? '#94a3b8' : dotColor, marginRight: 5 }} />
                    {name}
                    <button type="button" className="chip-remove" onClick={() => excludeExact(name)} aria-label={`排除接口 ${name}`}>×</button>
                  </span>
                );
              })}
            </div>
            {filteredHits.length > 12 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginTop: 6, fontSize: 12, color: 'var(--brand)' }}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll ? '收起列表 ↑' : `+${filteredHits.length - 12} 更多，点击展开 ↓`}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}