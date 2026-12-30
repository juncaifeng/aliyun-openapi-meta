import React, { useMemo, useState } from 'react';
import { useConsole } from '../../context/ConsoleContext';
import type { MatchedDetail, PreviewResult, Profile } from '../../types';
import { CopyBtn } from '../../components/Primitives';
import { Icon } from '../../components/Icon';
import { mcpBaseUrl } from '../../utils';

interface SimStep {
  title: string;
  badge: string;
  tone: 'green' | 'blue' | 'amber' | 'red' | 'slate';
  tool: string;
  args: Record<string, unknown>;
  outcome: string;
  err?: boolean;
}

interface SimTrace {
  steps: SimStep[];
  answer: string;
  suggestFix?: 'to-meta' | 'to-hybrid';
}

const META_NAMES = new Set(['search_tools', 'get_tool_schema', 'call_tool']);

function buildTrace(prompt: string, d: Profile, pv?: PreviewResult): SimTrace {
  const pool = pv?.matched_details || [];
  const exposedNames = new Set((pv?.tools || []).map((t) => t.name));
  const flatVisibleCount = d.expose_mode === 'meta' ? 0 : d.expose_mode === 'hybrid' ? Math.max(0, (pv?.tool_count || 0) - 3) : pool.length;

  // 1. 在候选池（白名单且未被只读过滤）中按关键词匹配最相关接口
  const q = prompt.toLowerCase();
  const words = q.split(/[^a-z0-9_]+/).filter((w) => w.length >= 3);
  const zhBigrams: string[] = [];
  const zhOnly = prompt.replace(/[^一-龥]/g, '');
  for (let i = 0; i < zhOnly.length - 1; i++) zhBigrams.push(zhOnly.slice(i, i + 2));

  let best: MatchedDetail | null = null;
  let bestScore = 0;
  for (const m of pool) {
    let score = 0;
    const al = m.action.toLowerCase();
    const tl = m.tool_key.toLowerCase();
    if (q.includes(al)) score += 1000;
    if (q.includes(tl)) score += 900;
    for (const w of words) {
      if (al.includes(w)) score += 40;
      else if ((m.description || '').toLowerCase().includes(w)) score += 15;
    }
    for (const b of zhBigrams) {
      if ((m.description || '').includes(b)) score += 12;
    }
    if (score > bestScore) { bestScore = score; best = m; }
  }

  // 若候选池未命中，检查是否因只读过滤或不在白名单
  if (!best || bestScore < 24) {
    const wlMap = pv?.whitelist_matches || {};
    let wlHit: { product: string; action: string } | null = null;
    for (const [prod, actions] of Object.entries(wlMap)) {
      for (const a of actions) {
        if (q.includes(a.toLowerCase()) && !wlHit) wlHit = { product: prod, action: a };
      }
    }
    if (wlHit && d.readonly) {
      return {
        steps: [
          {
            title: '步骤 1 · 白名单命中但被安全闸拦截',
            badge: '只读拦截',
            tone: 'red',
            tool: 'readonly_policy_guard',
            args: { product: wlHit.product, action: wlHit.action, readonly: true },
            outcome: `接口 ${wlHit.action} 在白名单内，但属于写操作，当前配置档开启了强制只读（readonly），服务端在工具生成与调用双重环节拦截。`,
            err: true,
          },
        ],
        answer: `抱歉，当前配置档开启了只读安全模式，${wlHit.action} 属于变更类操作，已被安全策略拦截，不会发往阿里云。如需执行，请在「配置档与工具」中确认风险后调整只读开关或改用具备授权的运维配置档。`,
      };
    }
    return {
      steps: [
        {
          title: '步骤 1 · 检索当前配置档可用工具',
          badge: '未命中白名单',
          tone: 'amber',
          tool: d.expose_mode === 'flat' ? `tools/list（共 ${pv?.tool_count ?? 0} 个工具）` : 'search_tools',
          args: d.expose_mode === 'flat' ? {} : { query: prompt.slice(0, 24), limit: 5 },
          outcome: `在候选池 ${pool.length} 个接口与已平铺的 ${flatVisibleCount} 个工具中均未找到匹配「${prompt.slice(0, 20)}」的可调用接口。`,
          err: true,
        },
      ],
      answer: `当前接入的配置档「${d.name}」白名单中未收录该操作对应的接口（或关键词无匹配）。我不会越权调用白名单外的云接口，建议管理员在控制台通过「全局搜索接口」添加相关接口后再试。`,
      suggestFix: d.expose_mode === 'flat' && pool.length > 0 ? 'to-meta' : undefined,
    };
  }

  const target = best;
  const sampleParams: Record<string, unknown> = {};
  if (d.include_region_param) sampleParams.region = d.default_region || 'cn-hangzhou';

  const finish = (steps: SimStep[]): SimTrace => ({
    steps,
    answer: `已为你调用 ${target.action}（${target.description || '接口返回结果'}）。实际执行时参数与返回内容由云端真实响应决定；本次为决策链路演示，未发起网络请求。`,
  });

  if (d.expose_mode === 'flat') {
    return finish([
      {
        title: '步骤 1 · 直接从平铺工具列表挑选并调用',
        badge: '一步直达',
        tone: 'green',
        tool: target.tool_key,
        args: sampleParams,
        outcome: `目标工具已在 tools/list 中平铺暴露（共 ${pv?.tool_count ?? 0} 个工具，候选池 ${pool.length} 个接口）。模型直接构造参数调用，服务端白名单校验通过并转发云端。`,
      },
    ]);
  }

  if (d.expose_mode === 'hybrid' && exposedNames.has(target.tool_key)) {
    return finish([
      {
        title: '步骤 1 · 命中 hybrid 平铺高频窗口，直接调用',
        badge: '平铺直达',
        tone: 'green',
        tool: target.tool_key,
        args: sampleParams,
        outcome: `该接口重要度较高，位于 hybrid 平铺的 Top ${flatVisibleCount} 窗口内，无需搜索一步直达。其余长尾接口仍可通过附带的 3 个元工具按需检索。`,
      },
    ]);
  }

  // meta 模式 或 hybrid 长尾未平铺
  const viaHybridTail = d.expose_mode === 'hybrid';
  const steps: SimStep[] = [];
  if (viaHybridTail) {
    steps.push({
      title: '步骤 1 · 未在平铺窗口内，触发自救检索',
      badge: '长尾接口',
      tone: 'amber',
      tool: 'tools/list 检查',
      args: { target: target.action, flat_window: flatVisibleCount },
      outcome: `模型发现 ${target.tool_key} 不在直接可见的 ${flatVisibleCount} 个平铺工具中，但工具列表里存在 search_tools 元工具，转向检索发现链路。`,
    });
  }
  const n = steps.length;
  steps.push(
    {
      title: `步骤 ${n + 1} · 在白名单候选池中检索工具`,
      badge: 'search_tools',
      tone: 'blue',
      tool: 'search_tools',
      args: { query: target.description ? target.description.slice(0, 10) : target.action, limit: 5 },
      outcome: `search_tools 在配置档白名单候选池（共 ${pool.length} 个可用接口）内按相关性检索，返回包含 ${target.tool_key} 的候选列表。`,
    },
    {
      title: `步骤 ${n + 2} · 获取目标接口参数 Schema`,
      badge: 'get_tool_schema',
      tone: 'blue',
      tool: 'get_tool_schema',
      args: { tool_name: target.tool_key },
      outcome: `按需拉取该接口的参数 JSON Schema（共 ${target.param_count} 个参数定义），避免一次性把所有工具的 Schema 塞进上下文。`,
    },
    {
      title: `步骤 ${n + 3} · 通过 call_tool 转发调用`,
      badge: 'call_tool',
      tone: 'green',
      tool: 'call_tool',
      args: { tool_name: target.tool_key, params: sampleParams },
      outcome: `服务端校验 ${target.tool_key} 属于当前配置档白名单且未被只读策略拦截，执行参数序列化与签名后调用云端接口。`,
    },
  );
  return finish(steps);
}

export function PreviewPanel({ profile, pv, loading }: { profile: Profile; pv?: PreviewResult; loading: boolean }) {
  const { bootstrap, setDebugTarget, setGlobalSearchOpen } = useConsole();
  const [tab, setTab] = useState<'tools' | 'sim'>('tools');
  const [prompt, setPrompt] = useState('');
  const [trace, setTrace] = useState<SimTrace | null>(null);

  const poolCount = pv?.total_whitelist_apis ?? pv?.pool_total ?? 0;
  const toolCount = pv?.tool_count ?? 0;
  const estTokens = toolCount * 175;
  const flatAllTokens = Math.max(1, poolCount * 175);
  const denom = Math.max(flatAllTokens, estTokens, 1);
  const usedPct = poolCount === 0 ? 0 : Math.max(2, Math.min(100, Math.round((estTokens / denom) * 100)));
  const savedTokens = Math.max(0, flatAllTokens - estTokens);
  const savedPct = poolCount > 0 ? Math.max(0, 100 - usedPct) : 0;

  const url = `${mcpBaseUrl(bootstrap?.server.port || 8080)}${profile.id === 'default' ? '/mcp' : `/mcp/${profile.id}`}`;

  const examples = useMemo(() => {
    const list: { label: string; text: string }[] = [];
    const pool = pv?.matched_details || [];
    const readEx = pool.find((m) => m.risk === 'read');
    if (readEx) list.push({ label: `查询 ${readEx.action}`, text: `帮我调用 ${readEx.action} 查询一下` });
    const writeEx = pool.find((m) => m.risk !== 'read');
    if (writeEx) list.push({ label: `执行 ${writeEx.action}`, text: `执行 ${writeEx.action}` });
    // 找一个在白名单但被只读拦截或在长尾的例子
    const wlAll = Object.values(pv?.whitelist_matches || {}).flat();
    const poolSet = new Set(pool.map((m) => m.action));
    const outside = wlAll.find((a) => !poolSet.has(a));
    if (outside) list.push({ label: `测试边界 ${outside}`, text: `请调用 ${outside}` });
    else if (pool.length > 3) {
      const last = pool[pool.length - 1];
      list.push({ label: `长尾 ${last.action}`, text: `请调用 ${last.action}` });
    }
    return list.slice(0, 3);
  }, [pv]);

  const descText = profile.expose_mode === 'meta'
    ? `模型只看到 3 个元工具（search_tools / get_tool_schema / call_tool），可按需检索候选池内 ${poolCount} 个接口`
    : profile.expose_mode === 'hybrid'
      ? `模型直接看到 ${Math.max(0, toolCount - 3)} 个高频接口 + 3 个元工具，元工具检索覆盖全部 ${poolCount} 个候选接口`
      : `平铺模式下模型在 tools/list 一次性看到全部 ${toolCount} 个白名单工具定义`;

  const openToolDebug = (toolName: string) => {
    if (META_NAMES.has(toolName)) {
      setGlobalSearchOpen(true);
      return;
    }
    const md = (pv?.matched_details || []).find((m) => m.tool_key === toolName);
    if (md) {
      const rule = profile.products.find((r) => r.product.toLowerCase() === md.product.toLowerCase());
      setDebugTarget({
        product: md.product,
        api: md.action,
        version: rule?.version || undefined,
        toolLabel: md.tool_key,
        profileId: profile.id,
        baseUrl: rule?.base_url || undefined,
        auth: rule?.auth || undefined,
      });
    }
  };

  return (
    <section className="panel" aria-label="模型可见工具实时预览">
      <div className="panel-head" style={{ padding: '14px 16px' }}>
        <div>
          <h2 className="panel-title">模型视角预览</h2>
          <p className="panel-sub">根据当前草稿实时计算{loading ? '（更新中…）' : ''}</p>
        </div>
        <div className="od-cluster">
          <span className="badge badge-blue mono">{toolCount} 个工具</span>
          <button type="button" className="btn btn-sm btn-outline preview-jump" onClick={() => {
            const editor = document.getElementById('profile-editor-col');
            editor?.focus({ preventScroll: true });
            editor?.scrollIntoView({ block: 'start' });
          }}>返回编辑</button>
        </div>
      </div>
      <div className="panel-body" style={{ padding: '14px 16px' }}>
        <div className="seg-tabs" role="tablist" aria-label="预览视图切换" style={{ width: '100%', marginBottom: 12 }}>
          <button type="button" role="tab" className="seg-tab" style={{ flex: 1, textAlign: 'center' }} aria-selected={tab === 'tools'} onClick={() => setTab('tools')}>工具清单</button>
          <button type="button" role="tab" className="seg-tab" style={{ flex: 1, textAlign: 'center' }} aria-selected={tab === 'sim'} onClick={() => setTab('sim')}>调用决策模拟</button>
        </div>

        <div className="token-meter" title="估算规则：每个工具定义（名称、描述、参数 schema）平均约 175 tokens，非精确 tokenizer 结果">
          <div className="od-row" style={{ justifyContent: 'space-between', fontSize: 12 } as any}>
            <span style={{ fontWeight: 600, color: 'var(--text)' }}>工具定义上下文估算</span>
            <span className="mono" style={{ color: 'var(--brand-hover)', fontWeight: 700 }}>≈ {estTokens.toLocaleString()} tok</span>
          </div>
          <div className="meter-track">
            <span className="meter-used" style={{ width: `${usedPct}%` }} />
            <span className="meter-saved" style={{ width: `${savedPct}%` }} />
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6 }}>
            {profile.expose_mode === 'meta'
              ? `相比全量平铺 ${poolCount} 个工具，收敛 3 个元工具（估算节省 ${savedTokens.toLocaleString()} tok）`
              : profile.expose_mode === 'hybrid'
                ? `平铺 ${Math.max(0, toolCount - 3)} 个 + 3 个元工具，相比全量平铺估算节省 ${savedTokens.toLocaleString()} tok`
                : `候选池 ${poolCount} 个可调用接口全部平铺（蓝：占用上下文，绿：收敛节省）`}
            <span style={{ display: 'block', fontSize: 11 }}>* 估算值（按平均每工具 ≈175 tokens 估算，非精确 tokenizer）</span>
          </div>
        </div>

        <div className="url-bar" style={{ marginBottom: 12, marginTop: 12 }}>
          <span title={url} style={{ fontSize: 12 }}>{url}</span>
          <CopyBtn text={url} label="复制地址" />
        </div>

        {tab === 'tools' ? (
          <>
            <div className="info-box" style={{ fontSize: 12, marginBottom: 10 }}>{descText}</div>
            {pv?.warnings && pv.warnings.length > 0 && (
              <div className="health-item health-warn" style={{ marginBottom: 10, fontSize: 12 }}>{pv.warnings[0]}</div>
            )}
            {toolCount === 0 ? (
              <div className="empty" style={{ padding: '24px 8px', textAlign: 'center' }}>
                <div className="empty-title" style={{ fontSize: 13, fontWeight: 600 }}>当前规则下没有可暴露的接口</div>
                <div className="empty-sub" style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                  {profile.readonly ? '只读模式会拦截全部写接口；' : ''}请添加产品白名单或调整匹配规则。
                </div>
              </div>
            ) : (
              <>
                <div className="tool-preview-list tool-preview-grid" style={{ maxHeight: 520, overflowY: 'auto' }}>
                  {(pv?.tools || []).slice(0, 80).map((t) => {
                    const isMeta = META_NAMES.has(t.name);
                    const md = (pv?.matched_details || []).find((m) => m.tool_key === t.name);
                    return (
                      <div key={t.name} className="tool-row">
                        <div className="od-fill" style={{ minWidth: 0 } as any}>
                          <div className="tool-name" style={{ fontSize: 12 }}>{t.name}</div>
                          <div className="tool-desc" style={{ fontSize: 11, color: 'var(--text-3)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as any}>
                            {t.description}
                          </div>
                        </div>
                        <div className="od-stack" style={{ '--od-gap': '4px', alignItems: 'flex-end' } as any}>
                          {isMeta ? (
                            <span className="badge badge-slate">元工具</span>
                          ) : md?.risk === 'high' ? (
                            <span className="badge badge-red">高危</span>
                          ) : md?.risk === 'write' ? (
                            <span className="badge badge-amber">写</span>
                          ) : (
                            <span className="badge badge-green">只读</span>
                          )}
                          <button type="button" className="btn btn-sm btn-ghost" style={{ height: 22, fontSize: 11, padding: '0 4px' }} onClick={() => openToolDebug(t.name)}>
                            {isMeta ? '去搜索' : '试调'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {toolCount > 80 && <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6, textAlign: 'center' }}>仅展示前 80 个工具，完整列表通过 MCP tools/list 下发</div>}
              </>
            )}
          </>
        ) : (
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6, lineHeight: 1.5 }}>
              * 确定性规则推演：基于当前草稿真实工具列表与白名单规则解释不同模式的决策路径（非真实 LLM 输出，不发起云端调用）
            </div>
            <textarea
              className="input"
              rows={3}
              placeholder="输入一句用户指令，例如：帮我查看 ECS 实例列表..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
              aria-label="模拟用户指令"
            />
            <div className="sim-preset-row">
              {examples.map((ex) => (
                <button key={ex.text} type="button" className="btn btn-sm btn-outline" style={{ fontSize: 11, height: 24 }} onClick={() => { setPrompt(ex.text); setTrace(buildTrace(ex.text, profile, pv)); }}>
                  {ex.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ width: '100%', marginBottom: 10 }}
              onClick={() => {
                if (!prompt.trim()) { setPrompt(examples[0]?.text || '查询实例列表'); setTrace(buildTrace(examples[0]?.text || '查询实例列表', profile, pv)); return; }
                setTrace(buildTrace(prompt.trim(), profile, pv));
              }}
            >
              <Icon name="play" size={12} /> 推演模型调用路径
            </button>

            {trace && (
              <div aria-live="polite">
                {trace.steps.map((s, i) => (
                  <div key={i} className={`sim-step-card ${s.err ? 'sim-step-err' : ''}`}>
                    <div className="sim-head">
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>{s.title}</span>
                      <span className={`badge badge-${s.tone}`}>{s.badge}</span>
                    </div>
                    <div className="sim-tool">{s.tool}</div>
                    <div className="sim-code">{JSON.stringify(s.args)}</div>
                    <div style={{ fontSize: 12, color: s.err ? 'var(--red-text)' : 'var(--text-2)', marginTop: 6, lineHeight: 1.5 }}>{s.outcome}</div>
                  </div>
                ))}
                <div className="sim-answer">
                  <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4 }}>模型可能的最终回复（模拟）</div>
                  {trace.answer}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
