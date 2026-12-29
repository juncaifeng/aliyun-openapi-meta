import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, Save, Wrench, Layers, Search, Copy, Pencil, RefreshCw, AlertCircle, Globe, FileCode2 } from 'lucide-react';
import { api } from '../api';
import type { ApiItem, Bootstrap, GlobalSearchItem, ProductItem, ProductRule, Profile, ProfileSummary } from '../types';
import { GlobalSearchModal, OpenApiImportModal } from '../components/ProfilesExtras';
import { Badge, Modal, Toggle } from '../components/ui';
import { toast } from '../utils';
import { getMcpBaseUrl } from './Dashboard';

export function wildcardMatch(pattern: string, text: string): boolean {
  if (pattern === '*') return true;
  const p = pattern;
  const t = text;
  let i = 0, j = 0, starIdx = -1, matchIdx = 0;
  while (j < t.length) {
    if (i < p.length && (p[i] === '?' || p[i] === t[j])) { i++; j++; }
    else if (i < p.length && p[i] === '*') { starIdx = i; matchIdx = j; i++; }
    else if (starIdx !== -1) { i = starIdx + 1; matchIdx++; j = matchIdx; }
    else return false;
  }
  while (i < p.length && p[i] === '*') i++;
  return i === p.length;
}

function emptyProfile(): Profile {
  return {
    id: '',
    name: '',
    description: '',
    enabled: true,
    readonly: true,
    include_region_param: true,
    max_output_kb: 64,
    default_region: null,
    credential_id: 'env-default',
    products: [{ product: 'ecs', version: null, apis: ['Describe*'], exclude: [], base_url: null, auth: null }],
    expose_mode: 'flat',
    hybrid_flat_count: 30,
  };
}

export function ProfilesPage({
  bootstrap,
  onRefresh,
}: {
  bootstrap: Bootstrap;
  onRefresh: () => Promise<void>;
}) {
  const [summaries, setSummaries] = useState<ProfileSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(bootstrap.profiles[0]?.id || null);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ tool_count: number; total_whitelist_apis?: number; tools: { name: string; description: string }[]; warnings: string[] } | null>(null);
  const [showTools, setShowTools] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [openApiImportOpen, setOpenApiImportOpen] = useState(false);
  const [metaReloading, setMetaReloading] = useState(false);
  const [metaVersionTick, setMetaVersionTick] = useState(0);
  const previewTimer = useRef<number | null>(null);

  const loadSummaries = async () => {
    try {
      const r = await api.listProfiles();
      setSummaries(r.items);
    } catch {}
  };

  useEffect(() => {
    loadSummaries();
  }, []);

  useEffect(() => {
    if (isNew) return;
    const p = bootstrap.profiles.find((x) => x.id === selectedId) || bootstrap.profiles[0];
    if (p) {
      setSelectedId(p.id);
      setDraft(JSON.parse(JSON.stringify(p)));
    } else if (bootstrap.profiles.length === 0 && !draft) {
      setDraft(emptyProfile());
    }
  }, [bootstrap.profiles, selectedId, isNew]);

  // 实时预览工具数
  useEffect(() => {
    if (!draft) return;
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(async () => {
      try {
        const pv = await api.previewProfile(draft);
        setPreview(pv);
      } catch {}
    }, 350);
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [draft, metaVersionTick]);

  const selectProfile = (id: string) => {
    setIsNew(false);
    setSelectedId(id);
    const p = bootstrap.profiles.find((x) => x.id === id);
    if (p) setDraft(JSON.parse(JSON.stringify(p)));
  };

  const startNew = () => {
    setIsNew(true);
    setSelectedId(null);
    setDraft(emptyProfile());
  };

  const save = async () => {
    if (!draft) return;
    try {
      if (isNew) {
        await api.createProfile(draft);
        toast(`配置档 ${draft.name} 已创建并生效`);
      } else {
        await api.updateProfile(draft.id, draft);
        toast('配置档已保存并即时生效（客户端无需重连）');
      }
      setIsNew(false);
      setSelectedId(draft.id);
      await onRefresh();
      await loadSummaries();
    } catch (e: any) {
      toast(e.message || '保存失败', 'error');
    }
  };

  const remove = async () => {
    if (!draft || isNew) {
      setIsNew(false);
      const first = bootstrap.profiles[0];
      setSelectedId(first?.id || null);
      if (first) setDraft(JSON.parse(JSON.stringify(first)));
      return;
    }
    if (!confirm(`确定删除配置档「${draft.name}」吗？删除后该 URL 将无法访问。`)) return;
    try {
      await api.deleteProfile(draft.id);
      toast('配置档已删除');
      setSelectedId(null);
      await onRefresh();
      await loadSummaries();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const mcpBase = getMcpBaseUrl(bootstrap);
  const summaryFor = (id: string) => summaries.find((s) => s.profile.id === id);

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
      {/* 左栏：配置档列表 */}
      <div className="md:col-span-4 lg:col-span-3 space-y-3">
        <button onClick={startNew} className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium py-2.5 shadow-xs">
          <Plus className="w-4 h-4" /> 新建配置档
        </button>
        <div className="space-y-2">
          {summaries.map((s) => {
            const active = !isNew && draft?.id === s.profile.id;
            return (
              <div
                key={s.profile.id}
                onClick={() => selectProfile(s.profile.id)}
                className={`cursor-pointer rounded-xl border p-3.5 transition ${active ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500/30' : 'border-slate-200 bg-white hover:border-slate-300'}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-medium text-sm text-slate-800 truncate">{s.profile.name}</span>
                  <Badge tone={s.profile.enabled ? (s.profile.readonly ? 'green' : 'amber') : 'slate'}>
                    {s.profile.enabled ? (s.profile.readonly ? '只读' : '读写') : '停用'}
                  </Badge>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                  <span className="font-mono">{s.path}</span>
                  <span>{s.tool_count} 个工具</span>
                </div>
              </div>
            );
          })}
          {summaries.length === 0 && <div className="text-xs text-slate-400 text-center py-6">暂无配置档</div>}
        </div>
      </div>

      {/* 右栏：编辑表单 */}
      <div className="md:col-span-8 lg:col-span-9">
        {!draft ? (
          <div className="bg-white rounded-xl border border-slate-200 p-12 text-center text-slate-400 text-sm">请选择或新建一个配置档</div>
        ) : (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="font-semibold text-slate-900 text-base flex items-center gap-2">
                  <Layers className="w-4 h-4 text-blue-600" /> {isNew ? '新建配置档' : `编辑配置档：${draft.name}`}
                </h3>
                <div className="flex items-center gap-2">
                  {!isNew && (
                    <div className="flex items-center gap-1.5 bg-slate-50 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono text-slate-600 max-w-full">
                      <span className="truncate">{mcpBase}{draft.id === 'default' ? '/mcp' : `/mcp/${draft.id}`}</span>
                    </div>
                  )}
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(`${mcpBase}${draft.id === 'default' ? '/mcp' : `/mcp/${draft.id}`}`);
                      toast('MCP 地址已复制');
                    }}
                    className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50"
                    title="复制 MCP URL"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">配置档名称 *</label>
                  <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">URL 标识 ID（字母/数字/-/_）</label>
                  <input disabled={!isNew} value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value.trim() })} placeholder="如 ecs-ops" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-100" />
                  {draft.id === 'default' && !isNew && <p className="text-[11px] text-slate-400 mt-1">ID 为 default 时挂载在根路径 /mcp 上</p>}
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">描述说明</label>
                  <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">默认地域 Region（可选，如 cn-hangzhou）</label>
                  <input value={draft.default_region || ''} onChange={(e) => setDraft({ ...draft, default_region: e.target.value || null })} placeholder="留空则按调用入参/环境变量" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">绑定凭证</label>
                    <select value={draft.credential_id || 'env-default'} onChange={(e) => setDraft({ ...draft, credential_id: e.target.value })} className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs">
                      {bootstrap.credentials.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">单次返回上限 (KB)</label>
                    <input type="number" min={8} value={draft.max_output_kb} onChange={(e) => setDraft({ ...draft, max_output_kb: Number(e.target.value) || 64 })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 border-t border-slate-100 pt-3">
                <Toggle label="启用此配置档" checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} />
                <Toggle label="只读模式（拦截写 API）" description="按元数据 operation_type / method 判断" checked={draft.readonly} onChange={(v) => setDraft({ ...draft, readonly: v })} />
                <Toggle label="注入可选 region 入参" description="第三方 base_url 产品自动不注入" checked={draft.include_region_param} onChange={(v) => setDraft({ ...draft, include_region_param: v })} />
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2">
                <div className="text-xs font-medium text-slate-700">工具暴露方式（接口数量多时的模型查找策略）</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {[
                    { key: 'flat', title: '平铺模式 (flat)', desc: '白名单接口全部作为独立工具列出。适合 ≤100 个精选接口，调用最直接。' },
                    { key: 'meta', title: '检索网关 (meta)', desc: '仅暴露 search_tools / get_tool_schema / call_tool 3 个工具，模型先搜再调。适合数百到数万接口。' },
                    { key: 'hybrid', title: '混合模式 (hybrid)', desc: '常用接口直接平铺，同时提供检索元工具覆盖全部长尾接口。' },
                  ].map((m) => {
                    const active = (draft.expose_mode || 'flat') === m.key;
                    return (
                      <div
                        key={m.key}
                        onClick={() => setDraft({ ...draft, expose_mode: m.key })}
                        className={`cursor-pointer rounded-lg border p-3 transition ${active ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500/30' : 'border-slate-200 hover:border-slate-300'}`}
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                          <input type="radio" readOnly checked={active} className="accent-blue-600" /> {m.title}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-1 leading-relaxed">{m.desc}</div>
                      </div>
                    );
                  })}
                </div>
                {draft.expose_mode === 'hybrid' && (
                  <div className="flex items-center gap-2 text-xs text-slate-600 pt-1">
                    <span>直接平铺的高重要度常用接口数量上限：</span>
                    <input type="number" min={1} max={200} value={draft.hybrid_flat_count ?? 30} onChange={(e) => setDraft({ ...draft, hybrid_flat_count: Number(e.target.value) || 30 })} className="w-20 rounded border border-slate-300 px-2 py-1 text-xs" />
                    <span className="text-slate-400">（其余接口通过元工具 search_tools 搜索调用）</span>
                  </div>
                )}
              </div>
            </div>

            {/* 产品规则 */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h4 className="font-semibold text-slate-800 text-sm">产品与 API 白名单规则</h4>
                  <p className="text-xs text-slate-500 mt-0.5">配置档只暴露这里指定范围内的接口，支持精确 API 名与通配符（如 Describe*）。</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={async () => {
                      setMetaReloading(true);
                      try {
                        const r = await api.reloadMeta();
                        toast(r.message);
                        setMetaVersionTick((x) => x + 1);
                        await onRefresh();
                      } catch (e: any) {
                        toast(e.message || '刷新失败', 'error');
                      } finally {
                        setMetaReloading(false);
                      }
                    }}
                    disabled={metaReloading}
                    title="手工在 canonical/ 下新增或修改元数据 JSON 后点此刷新缓存，无需重启后端"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-2.5 py-1.5 text-xs font-medium"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${metaReloading ? 'animate-spin' : ''}`} /> 刷新元数据
                  </button>
                  <button onClick={() => setGlobalSearchOpen(true)} className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-2.5 py-1.5 text-xs font-medium">
                    <Globe className="w-3.5 h-3.5" /> 全局搜索接口
                  </button>
                  <button onClick={() => setOpenApiImportOpen(true)} className="inline-flex items-center gap-1 rounded-lg border border-purple-200 bg-purple-50 hover:bg-purple-100 text-purple-700 px-2.5 py-1.5 text-xs font-medium">
                    <FileCode2 className="w-3.5 h-3.5" /> 导入 OpenAPI
                  </button>
                  <button
                    onClick={() => {
                      setEditingRuleIdx(null);
                      setRuleModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 px-3 py-1.5 text-xs font-medium"
                  >
                    <Plus className="w-3.5 h-3.5" /> 添加产品 / 接口
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {draft.products.map((r, idx) => {
                  const patternSummary = r.apis.length === 0 || (r.apis.length === 1 && r.apis[0] === '*')
                    ? '全部 API (*)'
                    : r.apis.length <= 4
                      ? r.apis.join(', ')
                      : `${r.apis.slice(0, 3).join(', ')} 等 ${r.apis.length} 项规则`;
                  return (
                    <div key={idx} className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5 bg-slate-50/50 hover:bg-slate-50 transition">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Badge tone="blue">{r.product}</Badge>
                          <span className="text-xs text-slate-500 font-mono">版本: {r.version || '默认推荐版本'}</span>
                          {r.base_url && (
                            <Badge tone="indigo">自定义源 {r.base_url.replace(/^https?:\/\//, '').slice(0, 32)}</Badge>
                          )}
                          {r.auth && r.auth.kind !== 'none' && <Badge tone="slate">鉴权: {r.auth.kind}</Badge>}
                        </div>
                        <div className="mt-1.5 text-xs text-slate-600 font-mono truncate max-w-2xl">{patternSummary}</div>
                        {r.exclude.length > 0 && (
                          <div className="mt-1 text-[11px] text-rose-600 truncate">排除: {r.exclude.join(', ')}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 ml-3">
                        <button
                          onClick={() => { setEditingRuleIdx(idx); setRuleModalOpen(true); }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-white font-medium"
                        >
                          <Pencil className="w-3.5 h-3.5" /> 挑选接口
                        </button>
                        <button
                          onClick={() => {
                            const next = [...draft.products];
                            next.splice(idx, 1);
                            setDraft({ ...draft, products: next });
                          }}
                          className="rounded-md p-1.5 text-rose-500 hover:bg-rose-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {draft.products.length === 0 && <div className="text-xs text-slate-400 text-center py-6 border border-dashed rounded-lg">尚未添加产品规则，请点击右上角添加</div>}
              </div>
            </div>

            {/* 预览与保存栏 */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs sticky bottom-4 z-10">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  {preview ? (
                    <div className="flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-blue-600" />
                      <span>
                        {(draft.expose_mode || 'flat') !== 'flat'
                          ? <>白名单匹配 <span className="font-bold text-slate-800 text-sm">{preview.total_whitelist_apis ?? '-'}</span> 个 API → 当前对模型暴露 <span className="font-bold text-blue-700 text-sm">{preview.tool_count}</span> 个工具</>
                          : <>实时预览：将暴露 <span className="font-bold text-blue-700 text-sm">{preview.tool_count}</span> 个 MCP 工具</>}
                      </span>
                      {preview.tool_count > 0 && (
                        <button onClick={() => setShowTools(!showTools)} className="text-blue-600 underline text-xs">
                          {showTools ? '收起列表' : '查看工具名'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-slate-400"><RefreshCw className="w-3 h-3 animate-spin" /> 计算预览中...</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={remove} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50">
                    <Trash2 className="w-3.5 h-3.5" /> {isNew ? '取消新建' : '删除配置档'}
                  </button>
                  <button onClick={save} disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-5 py-2 text-xs font-semibold text-white shadow-xs">
                    <Save className="w-3.5 h-3.5" /> {saving ? '保存中...' : '保存并热生效'}
                  </button>
                </div>
              </div>

              {preview && preview.warnings.length > 0 && (
                <div className="mt-3 rounded-lg bg-amber-50 border border-amber-100 px-3 py-2 text-xs text-amber-800 space-y-1">
                  {preview.warnings.map((w, i) => <div key={i} className="flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5" /> {w}</div>)}
                </div>
              )}

              {showTools && preview && (
                <div className="mt-3 max-h-48 overflow-y-auto rounded-lg bg-slate-50 p-3 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {preview.tools.map((t) => (
                    <div key={t.name} title={t.description} className="font-mono text-[11px] text-slate-700 bg-white border border-slate-200 rounded px-2 py-1 truncate">{t.name}</div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <RuleEditorModal
        open={ruleModalOpen}
        initial={editingRuleIdx !== null && draft ? draft.products[editingRuleIdx] : { product: '', version: null, apis: [], exclude: [], base_url: null, auth: null }}
        onClose={() => setRuleModalOpen(false)}
        onSave={(rule) => {
          if (!draft) return;
          const next = [...draft.products];
          if (editingRuleIdx !== null) {
            next[editingRuleIdx] = rule;
          } else {
            // 若产品已存在则覆盖其规则，避免重复
            const existIdx = next.findIndex((x) => x.product.toLowerCase() === rule.product.toLowerCase() && (x.version || '') === (rule.version || ''));
            if (existIdx >= 0) next[existIdx] = rule;
            else next.push(rule);
          }
          setDraft({ ...draft, products: next });
          setRuleModalOpen(false);
        }}
      />

      <GlobalSearchModal
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onAddRule={(item: GlobalSearchItem) => {
          if (!draft) return;
          const next = JSON.parse(JSON.stringify(draft.products)) as ProductRule[];
          const idx = next.findIndex((x) => x.product.toLowerCase() === item.product.toLowerCase());
          if (idx >= 0) {
            const r = next[idx];
            r.exclude = (r.exclude || []).filter((e) => e !== item.action);
            const isWildcardAll = r.apis.length === 1 && r.apis[0] === '*';
            if (!isWildcardAll && !r.apis.includes(item.action)) {
              r.apis = [...r.apis, item.action];
            }
          } else {
            next.push({ product: item.product, version: item.version || null, apis: [item.action], exclude: [], base_url: null, auth: null });
          }
          setDraft({ ...draft, products: next });
        }}
      />
      <OpenApiImportModal
        open={openApiImportOpen}
        onClose={() => setOpenApiImportOpen(false)}
        onImported={(rule, count) => {
          if (!draft) return;
          const next = JSON.parse(JSON.stringify(draft.products)) as ProductRule[];
          const idx = next.findIndex((x) => x.product.toLowerCase() === rule.product.toLowerCase());
          if (idx >= 0) next[idx] = rule;
          else next.push(rule);
          setDraft({ ...draft, products: next });
          toast(`已将导入的 ${count} 个接口加入配置草稿，请点击底部「保存并热生效」`);
        }}
      />
    </div>
  );
}

function RuleEditorModal({
  open,
  initial,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: ProductRule;
  onClose: () => void;
  onSave: (r: ProductRule) => void;
}) {
  const [productQuery, setProductQuery] = useState('');
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<ProductItem | null>(null);
  const [version, setVersion] = useState<string>('');
  const [versions, setVersions] = useState<string[]>([]);
  const [apis, setApis] = useState<ApiItem[]>([]);
  const [apiQuery, setApiQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'read' | 'write'>('all');
  const [loadingApis, setLoadingApis] = useState(false);
  const [selectedNames, setSelectedNames] = useState<string[]>(initial.apis || []);
  const [excludedNames, setExcludedNames] = useState<string[]>(initial.exclude || []);
  const [wildcardInput, setWildcardInput] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authKind, setAuthKind] = useState('none');
  const [tokenVal, setTokenVal] = useState('');
  const [apiKeyVal, setApiKeyVal] = useState('');
  const [headerName, setHeaderName] = useState('');
  const [usernameVal, setUsernameVal] = useState('');
  const [passwordVal, setPasswordVal] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelectedNames(initial.apis || []);
    setExcludedNames(initial.exclude || []);
    setVersion(initial.version || '');
    setApiQuery('');
    setKindFilter('all');
    setWildcardInput('');
    setBaseUrl(initial.base_url || '');
    setAuthKind(initial.auth?.kind || 'none');
    setTokenVal(initial.auth?.token || '');
    setApiKeyVal(initial.auth?.api_key || '');
    setHeaderName(initial.auth?.header_name || '');
    setUsernameVal(initial.auth?.username || '');
    setPasswordVal(initial.auth?.password || '');
  }, [open, initial]);

  // 加载产品列表
  useEffect(() => {
    if (!open) return;
    let active = true;
    const t = setTimeout(async () => {
      try {
        const r = await api.listProducts(productQuery, 120);
        if (active) {
          setProducts(r.items);
          setSelectedProduct((prev) => {
            if (prev) {
              const found = r.items.find((x) => x.dir === prev.dir);
              return found || prev;
            }
            // 首次打开：根据 initial.product 匹配或第一个
            const target = initial.product.trim().toLowerCase();
            const found = r.items.find((x) => x.dir.toLowerCase() === target || x.code.toLowerCase() === target);
            return found || (!initial.product ? r.items[0] || null : {
              dir: initial.product,
              code: initial.product,
              name_zh: initial.product,
              api_style: 'rpc',
              versions: [],
            });
          });
        }
      } catch {}
    }, 200);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [productQuery, open, initial.product]);

  // 选中产品或版本变化时加载 API 列表
  useEffect(() => {
    if (!open || !selectedProduct) return;
    let active = true;
    setLoadingApis(true);
    api.listApis(selectedProduct.dir, version || undefined)
      .then((r) => {
        if (!active) return;
        setApis(r.items);
        setVersions(r.versions);
        if (r.version) setVersion(r.version);
      })
      .catch((e) => toast(e.message, 'error'))
      .finally(() => active && setLoadingApis(false));
    return () => { active = false; };
  }, [open, selectedProduct?.dir, version]);

  const isChecked = (name: string) => {
    if (excludedNames.some((p) => wildcardMatch(p, name))) return false;
    if (selectedNames.length === 0) return true; // 空 = 全部 (*)
    return selectedNames.some((p) => wildcardMatch(p, name));
  };

  const toggleOne = (name: string, checked: boolean) => {
    if (checked) {
      setExcludedNames((prev) => prev.filter((x) => x !== name));
      const coveredByWildcard = selectedNames.some((p) => p.includes('*') || p.includes('?')) && selectedNames.some((p) => wildcardMatch(p, name));
      if (!coveredByWildcard && !selectedNames.includes(name)) {
        // 若当前是“空 = 全部”，用户取消一些后再勾选维持简单精确列表模式
        if (selectedNames.length === 0) return;
        setSelectedNames((prev) => [...prev, name]);
      }
    } else {
      setExcludedNames((prev) => (prev.includes(name) ? prev : [...prev, name]));
      if (selectedNames.length === 0) {
        // 从全量切换为排除模式：转为 '*' 并加 exclude
        setSelectedNames(['*']);
      }
      setSelectedNames((prev) => prev.filter((x) => x !== name));
    }
  };

  const filteredApis = apis.filter((a) => {
    if (kindFilter !== 'all' && a.kind_hint !== kindFilter) return false;
    if (!apiQuery.trim()) return true;
    const q = apiQuery.toLowerCase();
    return a.name.toLowerCase().includes(q) || a.cmd_name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q);
  });

  const addWildcard = (w: string) => {
    const val = w.trim();
    if (!val) return;
    setExcludedNames((prev) => prev);
    setSelectedNames((prev) => (prev.includes(val) ? prev : [...prev, val]));
    setWildcardInput('');
  };

  return (
    <Modal open={open} wide title={selectedProduct ? `配置 API 白名单 · ${selectedProduct.name_zh || selectedProduct.dir}` : '添加产品与 API 白名单'} onClose={onClose}>
      <div className="grid grid-cols-12 gap-4">
        {/* 左栏选产品 */}
        <div className="col-span-12 sm:col-span-4 lg:col-span-3 border border-slate-200 rounded-xl overflow-hidden flex flex-col bg-slate-50/60">
          <div className="p-2.5 border-b border-slate-200 bg-white">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input value={productQuery} onChange={(e) => setProductQuery(e.target.value)} placeholder="搜索云产品 (如 ecs, 百炼)" className="w-full rounded-md border border-slate-200 pl-8 pr-2 py-1.5 text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500/20" />
            </div>
          </div>
          <div className="h-[440px] overflow-y-auto p-1.5 space-y-1">
            {products.map((p) => {
              const active = selectedProduct?.dir === p.dir;
              return (
                <button
                  key={p.dir}
                  onClick={() => {
                    setSelectedProduct(p);
                    setVersion('');
                    setSelectedNames([]);
                    setExcludedNames([]);
                  }}
                  className={`w-full text-left rounded-lg px-2.5 py-2 text-xs transition ${active ? 'bg-blue-600 text-white shadow-xs' : 'hover:bg-white text-slate-700'}`}
                >
                  <div className="font-medium truncate">{p.name_zh || p.code}</div>
                  <div className={`text-[10px] font-mono mt-0.5 ${active ? 'text-blue-100' : 'text-slate-400'}`}>{p.dir} · {p.api_style}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 右栏选 API */}
        <div className="col-span-12 sm:col-span-8 lg:col-span-9 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600">API 版本:</span>
              <select
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs font-mono"
              >
                {!versions.includes(version) && version && <option value={version}>{version}</option>}
                {versions.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as any)} className="rounded-md border border-slate-300 px-2 py-1 text-xs">
                <option value="all">全部类型</option>
                <option value="read">仅查询类</option>
                <option value="write">仅写/其他</option>
              </select>
              <input value={apiQuery} onChange={(e) => setApiQuery(e.target.value)} placeholder="搜索 API 名或描述..." className="rounded-md border border-slate-300 px-2.5 py-1 text-xs w-44" />
            </div>
          </div>

          {/* 已选规则 chips */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
            <div className="text-[11px] font-medium text-slate-500 mb-1.5">
              当前匹配规则 {selectedNames.length === 0 ? '（空列表 = 全部 API *）' : `(${selectedNames.length} 项规则${excludedNames.length ? `，${excludedNames.length} 项排除` : ''})`}：
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {selectedNames.length === 0 && <span className="inline-flex items-center rounded bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-mono text-blue-700">*</span>}
              {selectedNames.map((s) => (
                <span key={s} className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-mono ${s.includes('*') || s.includes('?') ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-white border-slate-300 text-slate-700'}`}>
                  {s}
                  <button onClick={() => setSelectedNames(selectedNames.filter((x) => x !== s))} className="text-slate-400 hover:text-rose-600">×</button>
                </span>
              ))}
              {excludedNames.map((ex) => (
                <span key={`ex-${ex}`} className="inline-flex items-center gap-1 rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[11px] font-mono text-rose-700">
                  排除:{ex}
                  <button onClick={() => setExcludedNames(excludedNames.filter((x) => x !== ex))} className="text-rose-400 hover:text-rose-700">×</button>
                </span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <input value={wildcardInput} onChange={(e) => setWildcardInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addWildcard(wildcardInput)} placeholder="添加通配符规则，如 Describe*" className="rounded-md border border-slate-300 px-2 py-1 text-[11px] font-mono w-48 bg-white" />
              <button onClick={() => addWildcard(wildcardInput)} className="rounded bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-1 text-[11px] hover:bg-indigo-100">+ 通配符</button>
              <button onClick={() => addWildcard('Describe*')} className="rounded bg-white text-slate-600 border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-100">+ Describe*</button>
              <button onClick={() => { setSelectedNames(['*']); setExcludedNames([]); }} className="rounded bg-white text-slate-600 border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-100">全部 (*)</button>
              <button onClick={() => { setSelectedNames([]); setExcludedNames([]); }} className="rounded bg-white text-slate-600 border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-100">清空 (默认全部)</button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>显示 {filteredApis.length} / 共 {apis.length} 个接口（勾选结果实时反映到上方规则）</span>
            <button
              onClick={() => {
                // 将当前过滤出的 API 全部勾选
                const names = new Set(selectedNames);
                filteredApis.forEach((a) => names.add(a.name));
                setSelectedNames(Array.from(names).filter((n) => n !== '*'));
                setExcludedNames((prev) => prev.filter((ex) => !filteredApis.some((a) => a.name === ex)));
              }}
              className="text-blue-600 hover:underline"
            >
              勾选当前筛选出的全部
            </button>
          </div>

          <div className="h-[250px] overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
            {loadingApis ? (
              <div className="py-10 text-center text-xs text-slate-400">加载 API 列表中...</div>
            ) : filteredApis.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">没有匹配的接口</div>
            ) : (
              filteredApis.map((a) => {
                const ck = isChecked(a.name);
                return (
                  <label key={a.name} className={`flex items-start gap-2.5 px-3 py-2 cursor-pointer transition ${ck ? 'bg-blue-50/40' : 'hover:bg-slate-50'}`}>
                    <input type="checkbox" checked={ck} onChange={(e) => toggleOne(a.name, e.target.checked)} className="mt-0.5 accent-blue-600" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-medium text-slate-800">{a.name}</span>
                        <Badge tone={a.kind_hint === 'read' ? 'green' : 'amber'}>{a.kind_hint === 'read' ? '查询' : '写/其他'}</Badge>
                        {a.deprecated && <Badge tone="slate">已废弃</Badge>}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5" title={a.description}>{a.description || a.cmd_name}</div>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* 自定义第三方调用源与鉴权（可选） */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5">
        <div className="text-xs font-semibold text-slate-700">调用源与鉴权设置（默认走阿里云官方接口；仅当接第三方 HTTP 接口时填写）</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="固定 base_url（如 https://api.example.com/v1；留空 = 阿里云官方）" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
          {baseUrl.trim() ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600 shrink-0">鉴权:</span>
              <select value={authKind} onChange={(e) => setAuthKind(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs">
                <option value="none">无鉴权</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key">API Key</option>
                <option value="basic">Basic Auth</option>
              </select>
            </div>
          ) : (
            <div className="text-[11px] text-slate-400 flex items-center">留空则使用阿里云地域 endpoint 与绑定的 AK 凭证签名</div>
          )}
        </div>
        {baseUrl.trim() && authKind === 'bearer' && (
          <input type="password" value={tokenVal} onChange={(e) => setTokenVal(e.target.value)} placeholder={tokenVal === '******' ? '已保存密钥，保持不变请不修改' : 'Bearer Token（留空保留原值）'} className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
        )}
        {baseUrl.trim() && authKind === 'api_key' && (
          <div className="grid grid-cols-2 gap-2">
            <input type="password" value={apiKeyVal} onChange={(e) => setApiKeyVal(e.target.value)} placeholder="API Key 值" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
            <input value={headerName} onChange={(e) => setHeaderName(e.target.value)} placeholder="Header 名称（默认 X-API-Key）" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
          </div>
        )}
        {baseUrl.trim() && authKind === 'basic' && (
          <div className="grid grid-cols-2 gap-2">
            <input value={usernameVal} onChange={(e) => setUsernameVal(e.target.value)} placeholder="用户名" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
            <input type="password" value={passwordVal} onChange={(e) => setPasswordVal(e.target.value)} placeholder="密码" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono" />
          </div>
        )}
      </div>

      <div className="mt-5 pt-3 border-t border-slate-200 flex items-center justify-between">
        <div className="text-xs text-slate-500">
          目标产品：<span className="font-mono font-semibold text-slate-800">{selectedProduct?.dir || '(未选择)'}</span>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-600">取消</button>
          <button
            onClick={() => {
              if (!selectedProduct?.dir) { toast('请先选择产品', 'error'); return; }
              let auth: any = null;
              if (baseUrl.trim() && authKind !== 'none') {
                auth = {
                  kind: authKind,
                  token: authKind === 'bearer' ? (tokenVal || null) : null,
                  api_key: authKind === 'api_key' ? (apiKeyVal || null) : null,
                  header_name: authKind === 'api_key' ? (headerName || null) : null,
                  username: authKind === 'basic' ? (usernameVal || null) : null,
                  password: authKind === 'basic' ? (passwordVal || null) : null,
                };
              }
              onSave({
                product: selectedProduct.dir,
                version: version || null,
                apis: selectedNames.length === 0 ? ['*'] : selectedNames,
                exclude: excludedNames,
                base_url: baseUrl.trim() || null,
                auth,
              });
            }}
            className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white"
          >
            确定添加此产品规则
          </button>
        </div>
      </div>
    </Modal>
  );
}