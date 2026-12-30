import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { GenericAuth, GlobalSearchItem, OpenApiPreviewOp, ProductItem, Profile, ProductRule } from '../types';
import { OdDialog, Switch } from './Primitives';
import { Icon } from './Icon';
import { toast } from '../utils';

const TEMPLATES: {
  key: string;
  title: string;
  tag: string;
  desc: string;
  reason: string;
  directCreate: boolean;
  build: (name: string, id: string, region: string, cred: string) => Profile;
}[] = [
  {
    key: 'ai-readonly',
    title: 'AI 日常只读助手',
    tag: '推荐 · 安全优先',
    desc: '预置 ECS / VPC / RDS 常用查询接口，混合暴露模式，兼顾直达与检索。',
    reason: '适合接给 Claude Code、Cursor 做日常资源巡检。只读开关开启后写接口直接不进入候选池，避免模型误触变更；hybrid 让高频查询一步直达。',
    directCreate: true,
    build: (name, id, region, cred) => ({
      id, name, description: '日常只读巡检配置档（模板创建）', enabled: true, readonly: true,
      include_region_param: true, max_output_kb: 64, default_region: region || null, credential_id: cred || null,
      expose_mode: 'hybrid', hybrid_flat_count: 15,
      products: [
        { product: 'ecs', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
        { product: 'vpc', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
        { product: 'rds', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
      ],
    }),
  },
  {
    key: 'ecs-ops',
    title: 'ECS 运维变更执行',
    tag: '精选白名单',
    desc: '开放启停/重启指定运维接口，排除 Delete* 释放类高危操作。',
    reason: '只开放最小必要的启停变更接口，显式排除删除/释放接口；可逆写接口不会进入高危确认名单，但新增 Delete 类接口时仍会触发风险护栏。',
    directCreate: true,
    build: (name, id, region, cred) => ({
      id, name, description: 'ECS 启停运维配置档（模板创建）', enabled: true, readonly: false,
      include_region_param: true, max_output_kb: 64, default_region: region || 'cn-hangzhou', credential_id: cred || null,
      expose_mode: 'flat', hybrid_flat_count: 30,
      products: [
        { product: 'ecs', version: '2014-05-26', apis: ['DescribeInstances', 'StartInstance', 'StopInstance', 'RebootInstance'], exclude: ['Delete*', 'Release*'], base_url: null, auth: null },
      ],
    }),
  },
  {
    key: 'meta-gw',
    title: '全量检索网关 (meta)',
    tag: '超省上下文',
    desc: '多产品线大量只读接口，只向模型暴露 3 个检索元工具。',
    reason: '适合工具接口上百上千的场景：模型只看到 search_tools / get_tool_schema / call_tool，先搜索再调用，上下文开销恒定极小。',
    directCreate: true,
    build: (name, id, region, cred) => ({
      id, name, description: '元工具检索网关配置档（模板创建）', enabled: true, readonly: true,
      include_region_param: true, max_output_kb: 64, default_region: region || null, credential_id: cred || null,
      expose_mode: 'meta', hybrid_flat_count: 30,
      products: [
        { product: 'ecs', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
        { product: 'vpc', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
        { product: 'rds', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
        { product: 'cms', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null },
      ],
    }),
  },
  {
    key: 'third-party',
    title: '第三方 HTTP 接口接入',
    tag: 'OpenAPI 3.0',
    desc: '内置第三方产品规则，带固定 base_url 与 Bearer 鉴权槽位。',
    reason: '第三方接口以草稿形式进入编辑器：请在编辑器中调整 base_url、鉴权密钥或使用「导入 OpenAPI」生成真实接口后再保存并热生效，避免空规则直接上线。',
    directCreate: false,
    build: (name, id, region, cred) => ({
      id, name, description: '第三方接口接入草稿（模板）', enabled: true, readonly: false,
      include_region_param: false, max_output_kb: 64, default_region: null, credential_id: null,
      expose_mode: 'flat', hybrid_flat_count: 30,
      products: [
        { product: 'my-external-svc', version: '1.0.0', apis: ['*'], exclude: [], base_url: 'https://api.example.internal/v1', auth: { kind: 'bearer', token: null } },
      ],
    }),
  },
  {
    key: 'blank',
    title: '从空白开始',
    tag: '完全自定义',
    desc: '只读安全默认值，空产品白名单，进入编辑器后自行挑选。',
    reason: '以草稿形式进入三栏编辑器（不会直接写入服务端），添加好产品规则并确认预览后点击「保存并热生效」才会上线。',
    directCreate: false,
    build: (name, id, region, cred) => ({
      id, name, description: '', enabled: true, readonly: true,
      include_region_param: true, max_output_kb: 64, default_region: region || null, credential_id: cred || 'env-default',
      expose_mode: 'flat', hybrid_flat_count: 30,
      products: [],
    }),
  },
];

export function WizardModal() {
  const { wizardOpen, setWizardOpen, bootstrap, setTab, selectKey, refreshBootstrap, startNewDraft } = useConsole();
  const [step, setStep] = useState(1);
  const [tplKey, setTplKey] = useState('ai-readonly');
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [region, setRegion] = useState('');
  const [cred, setCred] = useState('env-default');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wizardOpen) {
      setStep(1);
      setTplKey('ai-readonly');
      setName('');
      setId('');
      setRegion('');
      setCred('env-default');
      setErr(null);
      setBusy(false);
    }
  }, [wizardOpen]);

  const tpl = TEMPLATES.find((t) => t.key === tplKey) || TEMPLATES[0];

  const validateStep2 = (): boolean => {
    if (!name.trim()) { setErr('请填写配置档名称'); return false; }
    if (!/^[a-zA-Z0-9_-]+$/.test(id.trim())) { setErr("ID 只能包含字母、数字、短横线 '-' 和下划线 '_'"); return false; }
    if (bootstrap?.profiles.some((p) => p.id === id.trim())) { setErr(`配置档 ID '${id.trim()}' 已存在，请换一个或到编辑器中修改原配置档`); return false; }
    setErr(null);
    return true;
  };

  const doCreate = async () => {
    const prof = tpl.build(name.trim(), id.trim(), region.trim(), cred);
    if (!tpl.directCreate) {
      startNewDraft(prof);
      toast('已生成配置草稿进入编辑器，确认白名单后请点击「保存并热生效」', 'info');
      return;
    }
    setBusy(true);
    try {
      const r = await api.createProfile(prof);
      await refreshBootstrap();
      setTab('profiles', { profileKey: prof.id });
      setWizardOpen(false);
      toast(`配置档「${prof.name}」已创建并热生效（版本 v${r.config_version || ''}）`);
    } catch (e: any) {
      toast(e.message || '创建失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <OdDialog
      open={wizardOpen}
      onClose={() => setWizardOpen(false)}
      kind="modal-lg"
      title="新建配置档 · 场景模板向导"
      subtitle="把运维与 Agent 配置的最佳实践预置为模板，减少从零试错"
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={() => setWizardOpen(false)}>取消</button>
          {step > 1 && <button type="button" className="btn btn-outline" onClick={() => setStep(step - 1)}>← 上一步</button>}
          {step === 1 && <button type="button" className="btn btn-primary" onClick={() => {
            if (!name) {
              const m: Record<string, string> = { 'ai-readonly': 'AI 日常只读助手', 'ecs-ops': 'ECS 运维助手', 'meta-gw': '检索网关', 'third-party': '第三方接口', 'blank': '自定义配置档' };
              setName(m[tplKey] || '');
              setId(m[tplKey] ? ({ 'AI 日常只读助手': 'ai-readonly', 'ECS 运维助手': 'ecs-ops', '检索网关': 'meta-gw', '第三方接口': 'third-party', '自定义配置档': 'custom-profile' } as any)[m[tplKey]] : '');
            }
            setStep(2);
          }}>下一步：命名与凭证 →</button>}
          {step === 2 && <button type="button" className="btn btn-primary" onClick={() => validateStep2() && setStep(3)}>下一步：预览创建 →</button>}
          {step === 3 && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={doCreate}>
              {busy ? '创建中...' : tpl.directCreate ? '创建并热生效' : '进入编辑器继续配置'}
            </button>
          )}
        </>
      }
    >
      <div className="od-row" style={{ justifyContent: 'space-between', marginBottom: 18, gap: 12, flexWrap: 'nowrap' } as any}>
        {['选择场景模板', '命名与凭证绑定', '预览并创建'].map((label, i) => (
          <div key={label} className="od-row" style={{ '--od-gap': '8px', flex: i < 2 ? 1 : undefined, color: step === i + 1 ? 'var(--text)' : 'var(--text-3)' } as any}>
            <span className="step-num" style={{ background: step >= i + 1 ? 'var(--brand)' : 'var(--surface-muted)', color: step >= i + 1 ? '#fff' : 'var(--text-3)' }}>{i + 1}</span>
            <strong style={{ fontSize: 13 }}>{label}</strong>
            {i < 2 && <span style={{ flex: 1, height: 1, background: 'var(--border)', marginLeft: 8 }} />}
          </div>
        ))}
      </div>

      {step === 1 && (
        <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
          <div className="mode-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } as any}>
            {TEMPLATES.map((t) => {
              const active = tplKey === t.key;
              return (
                <button key={t.key} type="button" className="mode-card" aria-pressed={active} onClick={() => setTplKey(t.key)}>
                  <span className="od-row" style={{ justifyContent: 'space-between', width: '100%' } as any}>
                    <span className="mode-card-title">{t.title}</span>
                    <span className="badge badge-blue">{t.tag}</span>
                  </span>
                  <span className="mode-card-desc">{t.desc}</span>
                </button>
              );
            })}
          </div>
          <div className="info-box"><strong>模板推荐理由：</strong>{tpl.reason}</div>
        </div>
      )}

      {step === 2 && (
        <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
          <div className="form-grid-2">
            <div className="field">
              <label className="field-label">配置档名称 *</label>
              <input className="input" value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} maxLength={40} />
            </div>
            <div className="field">
              <label className="field-label">配置档 ID（URL 标识）*</label>
              <input
                className="input mono"
                value={id}
                onChange={(e) => { setId(e.target.value); setErr(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && validateStep2()) setStep(3); }}
                placeholder="如 ecs-ops"
              />
              <div className="field-hint">端点路径：{id === 'default' ? '/mcp' : `/mcp/${id || '{id}'}`}（default 固定为根路径）</div>
            </div>
          </div>
          <div className="form-grid-2">
            <div className="field">
              <label className="field-label">默认地域（可选）</label>
              <input className="input mono" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如 cn-hangzhou" list="region-presets" />
              <datalist id="region-presets">
                <option value="cn-hangzhou" /><option value="cn-shanghai" /><option value="cn-beijing" /><option value="cn-shenzhen" /><option value="ap-southeast-1" />
              </datalist>
            </div>
            <div className="field">
              <label className="field-label">绑定凭证</label>
              <select className="select" value={cred} onChange={(e) => setCred(e.target.value)}>
                {(bootstrap?.credentials || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          {err && <div className="info-box" style={{ background: 'var(--red-bg)', color: 'var(--red-text)', borderColor: 'var(--red-border)' }}>{err}</div>}
        </div>
      )}

      {step === 3 && (
        <div className="od-stack" style={{ '--od-gap': '12px' } as any}>
          <section className="panel">
            <div className="panel-head"><span className="panel-title">创建预览摘要</span><span className="badge badge-blue">预览确认</span></div>
            <div className="panel-body od-stack" style={{ '--od-gap': '8px', fontSize: 13 } as any}>
              <div>名称与 ID：<strong>{name}</strong>（<code className="mono">{id}</code>）</div>
              <div>MCP 端点路径：<code className="mono">{id === 'default' ? '/mcp' : `/mcp/${id}`}</code></div>
              <div>安全策略：{tpl.build(name, id, region, cred).readonly ? <span className="badge badge-green">只读保护</span> : <span className="badge badge-amber">允许写操作</span>} · 模式：<code className="mono">{tpl.build(name, id, region, cred).expose_mode}</code></div>
              <div>预置产品规则：{tpl.build(name, id, region, cred).products.map((p) => p.product).join(', ') || '（待添加）'}</div>
            </div>
          </section>
          <div className="info-box">{tpl.reason}</div>
        </div>
      )}
    </OdDialog>
  );
}

export function GlobalSearchModal() {
  const { globalSearchOpen, setGlobalSearchOpen, selectedKey, updateDraft, setDebugTarget, bootstrap } = useConsole();
  const [q, setQ] = useState('');
  const [prodFilter, setProdFilter] = useState('');
  const [onlyRead, setOnlyRead] = useState(false);
  const [items, setItems] = useState<GlobalSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [added, setAdded] = useState<Record<string, boolean>>({});
  const [products, setProducts] = useState<ProductItem[]>([]);

  useEffect(() => {
    if (globalSearchOpen) {
      api.listProducts('', 400).then((r) => setProducts(r.items)).catch(() => {});
    }
  }, [globalSearchOpen]);

  useEffect(() => {
    if (!globalSearchOpen) return;
    if (!q.trim() && !prodFilter) { setItems([]); setTotal(0); return; }
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.globalSearch(q.trim(), prodFilter || undefined, 40);
        setItems(r.items);
        setTotal(r.total);
      } catch { setItems([]); } finally { setLoading(false); }
    }, 220);
    return () => clearTimeout(t);
  }, [q, prodFilter, globalSearchOpen]);

  const addToDraft = (it: GlobalSearchItem) => {
    if (!bootstrap?.profiles.some((p) => p.id === selectedKey) && !selectedKey.startsWith('new:')) {
      toast('请先在「配置档与工具」页选中要编辑的配置档', 'error');
      return;
    }
    updateDraft(selectedKey, (d) => {
      const next = JSON.parse(JSON.stringify(d.products)) as ProductRule[];
      const idx = next.findIndex((x) => x.product.toLowerCase() === it.product.toLowerCase());
      if (idx >= 0) {
        const r = next[idx];
        r.exclude = (r.exclude || []).filter((e) => e !== it.action);
        if (!(r.apis.length === 1 && r.apis[0] === '*') && !r.apis.includes(it.action)) {
          r.apis = [...r.apis, it.action];
        }
      } else {
        next.push({ product: it.product, version: it.version || null, apis: [it.action], exclude: [], base_url: null, auth: null, locked: false, unlocked_apis: null });
      }
      return { ...d, products: next };
    });
    setAdded((prev) => ({ ...prev, [it.tool_key]: true }));
  };

  const filtered = onlyRead ? items.filter((x) => x.readonly) : items;

  return (
    <OdDialog
      open={globalSearchOpen}
      onClose={() => setGlobalSearchOpen(false)}
      kind="modal-lg"
      title="全局搜索接口"
      subtitle="跨 366+ 云产品与自定义元数据检索接口，支持中文语义与同义词（如「交换机」匹配 vswitch）"
      footer={
        <>
          <span className="od-fill" style={{ fontSize: 12, color: 'var(--text-3)' }}>「加入白名单」会立即合并到当前草稿，点击「保存并热生效」后上线</span>
          <button type="button" className="btn btn-outline" onClick={() => setGlobalSearchOpen(false)}>完成</button>
        </>
      }
    >
      <div className="od-cluster" style={{ '--od-gap': '8px', marginBottom: 10 } as any}>
        <div className="search-box od-fill">
          <Icon name="search" size={15} />
          <input type="search" autoFocus className="input search-wide" placeholder="输入接口名或描述，如：实例、vSwitch、安全组" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 200 }} />
        </div>
        <select className="select" value={prodFilter} onChange={(e) => setProdFilter(e.target.value)} style={{ width: 'auto', minWidth: 140 } as any}>
          <option value="">全部产品</option>
          {products.map((p) => <option key={p.dir} value={p.dir}>{p.name_zh || p.code} ({p.dir})</option>)}
        </select>
      </div>
      <div className="od-cluster" style={{ '--od-gap': '8px', marginBottom: 14 } as any}>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>热门搜索：</span>
        {['实例', '交换机', '安全组', '镜像', '知识库'].map((w) => (
          <button key={w} type="button" className="btn btn-sm btn-outline" onClick={() => setQ(w)}>{w}</button>
        ))}
        <label className="od-row" style={{ '--od-gap': '6px', fontSize: 12, color: 'var(--text-2)', marginLeft: 'auto', cursor: 'pointer' } as any}>
          <input type="checkbox" checked={onlyRead} onChange={(e) => setOnlyRead(e.target.checked)} /> 仅看只读接口
        </label>
      </div>
      <div className="od-stack" style={{ '--od-gap': '8px', maxHeight: 420, overflowY: 'auto' } as any} aria-live="polite">
        {loading && <div style={{ textAlign: 'center', padding: 20, color: 'var(--text-3)', fontSize: 12 }}>正在检索...</div>}
        {!loading && filtered.length === 0 && (
          <div style={{ textAlign: 'center', padding: 28, color: 'var(--text-3)', fontSize: 12 }}>
            {q || prodFilter ? `未找到匹配接口${onlyRead ? '（已开启「仅看只读接口」过滤）' : ''}` : '输入关键词或点击上方热门搜索开始检索'}
          </div>
        )}
        {filtered.map((it) => (
          <div key={it.tool_key} className="search-result od-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' } as any}>
            <div className="od-field" style={{ flex: 1, minWidth: 0 } as any}>
              <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
                <span className="badge badge-blue">{it.product}</span>
                <span className="mono" style={{ fontSize: 13, fontWeight: 600 }}>{it.action}</span>
                <span className={`badge ${it.readonly ? 'badge-green' : 'badge-amber'}`}>{it.readonly ? '只读' : '写'}</span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{it.description_zh || it.tool_key}</span>
            </div>
            <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => {
                setGlobalSearchOpen(false);
                setDebugTarget({ product: it.product, api: it.action, version: it.version, toolLabel: it.tool_key });
              }}>试调</button>
              <button type="button" className={`btn btn-sm ${added[it.tool_key] ? 'btn-soft' : 'btn-primary'}`} onClick={() => addToDraft(it)}>
                <Icon name={added[it.tool_key] ? 'check' : 'plus'} size={12} /> {added[it.tool_key] ? '已加入' : '加入白名单'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </OdDialog>
  );
}

export function AddProductModal() {
  const { addProductOpen, setAddProductOpen, selectedKey, updateDraft } = useConsole();
  const [q, setQ] = useState('');
  const [list, setList] = useState<ProductItem[]>([]);
  const [addedDirs, setAddedDirs] = useState<string[]>([]);

  useEffect(() => {
    if (addProductOpen) {
      setQ('');
      setAddedDirs([]);
    }
  }, [addProductOpen]);

  useEffect(() => {
    if (!addProductOpen) return;
    const t = setTimeout(() => {
      api.listProducts(q, 100).then((r) => setList(r.items)).catch(() => setList([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q, addProductOpen]);

  const addProduct = (p: ProductItem) => {
    updateDraft(selectedKey, (d) => {
      if (d.products.some((x) => x.product.toLowerCase() === p.dir.toLowerCase())) return d;
      return {
        ...d,
        products: [...d.products, { product: p.dir, version: p.default_version || null, apis: ['*'], exclude: [], base_url: null, auth: null, locked: false, unlocked_apis: null }],
      };
    });
    setAddedDirs((prev) => [...prev, p.dir]);
  };

  return (
    <OdDialog
      open={addProductOpen}
      onClose={() => setAddProductOpen(false)}
      title="添加云产品到白名单"
      subtitle="从本地元数据目录选择产品，默认匹配全部非废弃接口（*），添加后可再细化规则"
      footer={
        <>
          <span className="od-fill" style={{ fontSize: 12, color: 'var(--text-3)' }}>添加后仅写入当前配置档草稿，需点击「保存并热生效」</span>
          <button type="button" className="btn btn-primary" onClick={() => setAddProductOpen(false)}>完成</button>
        </>
      }
    >
      <div className="search-box" style={{ marginBottom: 12 } as any}>
        <Icon name="search" size={15} />
        <input autoFocus className="input search-wide" placeholder="搜索产品中文名或 code（如 ecs、vpc、百炼）" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="od-stack" style={{ '--od-gap': '6px', maxHeight: 380, overflowY: 'auto' } as any}>
        {list.map((p) => {
          const isAdded = addedDirs.includes(p.dir);
          return (
            <div key={p.dir} className="od-row" style={{ justifyContent: 'space-between', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8 } as any}>
              <div className="od-field">
                <span style={{ fontSize: 13, fontWeight: 600 }}>{p.name_zh || p.code}</span>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{p.dir} · {p.api_style} · 默认版本 {p.default_version || '-'}</span>
              </div>
              <button type="button" className={`btn btn-sm ${isAdded ? 'btn-soft' : 'btn-outline'}`} onClick={() => addProduct(p)}>
                {isAdded ? '已添加' : '+ 添加'}
              </button>
            </div>
          );
        })}
      </div>
    </OdDialog>
  );
}

interface RowState extends OpenApiPreviewOp {
  selected: boolean;
  nameInput: string;
}

export function OpenApiImportModal() {
  const { openapiImportOpen, setOpenApiImportOpen, selectedKey, updateDraft } = useConsole();
  const [step, setStep] = useState<1 | 2>(1);
  const [doc, setDoc] = useState('');
  const [productKey, setProductKey] = useState('');
  const [version, setVersion] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authKind, setAuthKind] = useState('none');
  const [authToken, setAuthToken] = useState('');
  const [authApiKey, setAuthApiKey] = useState('');
  const [authHeader, setAuthHeader] = useState('X-API-Key');
  const [authUser, setAuthUser] = useState('');
  const [authPass, setAuthPass] = useState('');
  const [ops, setOps] = useState<RowState[]>([]);
  const [previewMeta, setPreviewMeta] = useState<{ baseUrl: string; version: string }>({ baseUrl: '', version: '' });
  const [topErr, setTopErr] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const nameRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (openapiImportOpen) {
      setStep(1);
      setTopErr(null);
      setDoc('');
      setProductKey('');
      setVersion('');
      setBaseUrl('');
      setAuthKind('none');
      setAuthToken('');
      setAuthApiKey('');
      setAuthUser('');
      setAuthPass('');
    }
  }, [openapiImportOpen]);

  const parseStep1 = async () => {
    setTopErr(null);
    if (!doc.trim()) { setTopErr('请粘贴 OpenAPI JSON/YAML 文档内容或选择文件'); return; }
    if (!productKey.trim()) { setTopErr('请填写产品标识 product_key'); return; }
    setParsing(true);
    try {
      const r = await api.previewOpenApi({
        document: doc,
        product_key: productKey.trim(),
        version: version.trim() || undefined,
        base_url: baseUrl.trim() || undefined,
      });
      if (!(r.base_url || '').startsWith('http')) {
        setTopErr(`解析出的 base_url（${r.base_url || '空'}）无效，请在下方填写正确的 http(s):// base_url 后重新解析`);
        setParsing(false);
        return;
      }
      setPreviewMeta({ baseUrl: r.base_url, version: r.version });
      setOps(r.operations.map((o) => ({ ...o, selected: o.is_read_only, nameInput: o.action })));
      setStep(2);
    } catch (e: any) {
      setTopErr(e.message || '解析失败');
    } finally {
      setParsing(false);
    }
  };

  const isNameValid = (s: string) => /^[A-Za-z][A-Za-z0-9_]*$/.test(s.trim());

  const statusOf = (row: RowState, idx: number): { tone: string; label: string; bad: boolean } => {
    if (!row.selected) return { tone: 'slate', label: '不导入', bad: false };
    if (!isNameValid(row.nameInput)) return { tone: 'red', label: '名称格式无效', bad: true };
    const dup = ops.some((o, i) => i !== idx && o.selected && o.nameInput.trim() === row.nameInput.trim());
    if (dup) return { tone: 'red', label: '重名冲突', bad: true };
    if (row.exists_on_disk) return { tone: 'amber', label: '覆盖同名接口', bad: false };
    return { tone: 'green', label: '可导入', bad: false };
  };

  const confirmImport = async () => {
    setTopErr(null);
    const chosen = ops.filter((o) => o.selected);
    if (chosen.length === 0) {
      setTopErr('请至少勾选一个要导入的接口');
      return;
    }
    const badIdx = ops.findIndex((o, i) => statusOf(o, i).bad);
    if (badIdx >= 0) {
      setTopErr('存在名称格式无效或重名冲突的行（已红框标出），请修改名称或取消勾选后再导入');
      setTimeout(() => nameRefs.current[badIdx]?.focus(), 50);
      return;
    }
    let auth: GenericAuth | null = null;
    if (authKind === 'bearer' && authToken) auth = { kind: 'bearer', token: authToken };
    else if (authKind === 'api_key' && authApiKey) auth = { kind: 'api_key', api_key: authApiKey, header_name: authHeader || 'X-API-Key' };
    else if (authKind === 'basic' && (authUser || authPass)) auth = { kind: 'basic', username: authUser, password: authPass };

    setImporting(true);
    try {
      const r = await api.importOpenApi({
        document: doc,
        product_key: productKey.trim(),
        version: previewMeta.version,
        base_url: previewMeta.baseUrl,
        auth,
        selected: chosen.map((o) => ({ key: o.key, name: o.nameInput.trim() })),
      });
      updateDraft(selectedKey, (d) => {
        const next = JSON.parse(JSON.stringify(d.products)) as ProductRule[];
        const idx = next.findIndex((x) => x.product.toLowerCase() === r.rule.product.toLowerCase());
        if (idx >= 0) {
          const old = next[idx];
          const mergedApis = Array.from(new Set([
            ...(old.apis.includes('*') ? ['*'] : old.apis),
            ...(r.rule.apis || []),
          ]));
          next[idx] = { ...r.rule, apis: mergedApis, auth: r.rule.auth || old.auth };
        } else {
          next.push(r.rule);
        }
        return { ...d, products: next };
      });
      toast(`已导入 ${r.imported_count} 个接口并合并到当前草稿，点击「保存并热生效」上线`);
      setOpenApiImportOpen(false);
    } catch (e: any) {
      setTopErr(e.message || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  return (
    <OdDialog
      open={openapiImportOpen}
      onClose={() => setOpenApiImportOpen(false)}
      kind="modal-lg"
      title={step === 1 ? '导入 OpenAPI 3.0 文档' : '解析预览与接口勾选'}
      subtitle={step === 1 ? '支持 JSON / YAML 文档与 $ref 解析，导入后使用固定 base_url 与通用鉴权调用' : '安全默认：默认只勾选 GET 只读接口，写接口需确认后手动勾选'}
      footer={
        step === 1 ? (
          <>
            <button type="button" className="btn btn-outline" onClick={() => setOpenApiImportOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" disabled={parsing} onClick={parseStep1}>{parsing ? '解析中...' : '解析并预览接口'}</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-outline" onClick={() => { setStep(1); setTopErr(null); }}>← 返回编辑文档</button>
            <button type="button" className="btn btn-primary" disabled={importing} onClick={confirmImport}>
              {importing ? '导入中...' : `确认导入 ${ops.filter((o) => o.selected).length} 个接口`}
            </button>
          </>
        )
      }
    >
      {topErr && (
        <div className="info-box" style={{ background: 'var(--red-bg)', borderColor: 'var(--red-border)', color: 'var(--red-text)', marginBottom: 12 }}>
          {topErr}
        </div>
      )}

      {step === 1 ? (
        <div className="od-stack" style={{ '--od-gap': '12px' } as any}>
          <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>粘贴 OpenAPI 文档（支持 YAML 或 JSON）</span>
            <label className="btn btn-sm btn-outline" style={{ cursor: 'pointer' }}>
              <Icon name="upload" size={12} /> 选择文件
              <input type="file" accept=".json,.yaml,.yml" style={{ display: 'none' }} onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setDoc(await f.text());
                  if (!productKey) setProductKey(f.name.replace(/\.(json|yaml|yml)$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
                }
              }} />
            </label>
          </div>
          <textarea className="input mono" rows={9} value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="openapi: 3.0.0 ... 或 JSON 原文" style={{ width: '100%' }} />
          <div className="form-grid-3">
            <div className="field">
              <label className="field-label">产品标识 product_key *</label>
              <input className="input mono" value={productKey} onChange={(e) => setProductKey(e.target.value)} placeholder="如 my-svc" />
            </div>
            <div className="field">
              <label className="field-label">版本（可选）</label>
              <input className="input mono" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="默认取 info.version" />
            </div>
            <div className="field">
              <label className="field-label">base_url 覆盖（可选）</label>
              <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="默认取 servers[0].url" />
            </div>
          </div>
        </div>
      ) : (
        <div className="od-stack" style={{ '--od-gap': '12px' } as any}>
          <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
            <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setOps(ops.map((o) => ({ ...o, selected: o.is_read_only })))}>仅选只读</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setOps(ops.map((o) => ({ ...o, selected: true })))}>全选</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setOps(ops.map((o) => ({ ...o, selected: false })))}>清空</button>
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>base_url: <code className="mono">{previewMeta.baseUrl}</code></span>
          </div>

          <div className="table-wrap" style={{ maxHeight: 330, overflowY: 'auto' }}>
            <table className="tbl">
              <thead>
                <tr><th style={{ width: 36 }}></th><th>方法</th><th>接口名称（可改名）</th><th>路径与说明</th><th>状态</th></tr>
              </thead>
              <tbody>
                {ops.map((o, idx) => {
                  const st = statusOf(o, idx);
                  const mBadge = o.method === 'GET' || o.method === 'HEAD' ? 'badge-green' : o.method === 'DELETE' ? 'badge-red' : 'badge-amber';
                  return (
                    <tr key={o.key} style={{ opacity: o.selected ? 1 : 0.6 }}>
                      <td><input type="checkbox" checked={o.selected} onChange={(e) => setOps(ops.map((x, i) => i === idx ? { ...x, selected: e.target.checked } : x))} /></td>
                      <td><span className={`badge ${mBadge}`}>{o.method}</span></td>
                      <td>
                        <input
                          ref={(el) => { nameRefs.current[idx] = el; }}
                          className="input mono"
                          style={{ width: 170, height: 30, fontSize: 12, borderColor: st.bad ? 'var(--red-text)' : undefined }}
                          value={o.nameInput}
                          onChange={(e) => {
                            const v = e.target.value;
                            setOps(ops.map((x, i) => i === idx ? { ...x, nameInput: v } : x));
                            setTopErr(null);
                          }}
                        />
                      </td>
                      <td>
                        <div className="mono" style={{ fontSize: 12 }}>{o.path}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{o.description || `${o.param_count} 个参数`}</div>
                      </td>
                      <td><span className={`badge badge-${st.tone}`}>{st.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="panel" style={{ background: 'var(--surface-subtle)' }}>
            <div className="panel-body od-stack" style={{ '--od-gap': '8px' } as any}>
              <div className="od-row" style={{ '--od-gap': '8px' } as any}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>第三方接口鉴权（可选）</span>
                <select className="select" style={{ width: 'auto' }} value={authKind} onChange={(e) => setAuthKind(e.target.value)}>
                  <option value="none">无鉴权</option><option value="bearer">Bearer Token</option><option value="api_key">API Key</option><option value="basic">Basic Auth</option>
                </select>
              </div>
              {authKind === 'bearer' && <input type="password" className="input mono" placeholder="输入 Bearer Token（不回显）" value={authToken} onChange={(e) => setAuthToken(e.target.value)} />}
              {authKind === 'api_key' && (
                <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
                  <input type="password" className="input mono" placeholder="API Key" value={authApiKey} onChange={(e) => setAuthApiKey(e.target.value)} />
                  <input className="input mono" placeholder="Header 名称" value={authHeader} onChange={(e) => setAuthHeader(e.target.value)} />
                </div>
              )}
              {authKind === 'basic' && (
                <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
                  <input className="input mono" placeholder="用户名" value={authUser} onChange={(e) => setAuthUser(e.target.value)} />
                  <input type="password" className="input mono" placeholder="密码" value={authPass} onChange={(e) => setAuthPass(e.target.value)} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </OdDialog>
  );
}