import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, getAdminToken, setAdminToken } from '../api';
import type { Bootstrap, CallRecord, PreviewResult, Profile, SessionItem } from '../types';
import { summarizeDraftDiff, toast } from '../utils';

export type TabKey = 'overview' | 'profiles' | 'credentials' | 'observability' | 'settings';

export interface DraftEntry {
  draft: Profile;
  isNew: boolean;
}

export interface DebugTarget {
  product: string;
  api: string;
  version?: string | null;
  region?: string;
  toolLabel?: string;
  profileId?: string;
  credentialId?: string;
  baseUrl?: string | null;
  auth?: import('../types').GenericAuth | null;
}

export interface RiskConfirmRequest {
  highItems: { pid: string; tool_key: string; action: string; product: string }[];
  execute: () => Promise<void>;
}

interface ConsoleCtxValue {
  bootstrap: Bootstrap | null;
  refreshBootstrap: () => Promise<void>;
  tab: TabKey;
  failuresOnly: boolean;
  connection: 'loading' | 'online' | 'offline';
  setTab: (t: TabKey, opts?: { profileKey?: string; failuresOnly?: boolean }) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;

  // 草稿系统
  drafts: Record<string, DraftEntry>;
  selectedKey: string;
  selectKey: (key: string) => void;
  getEffectiveProfile: (id: string) => Profile | undefined;
  updateDraft: (key: string, updater: (p: Profile) => Profile) => void;
  startNewDraft: (initial: Profile) => void;
  discardDraft: (key: string) => void;
  discardAllDrafts: () => void;
  draftCount: number;

  // 预览与风险确认缓存
  previews: Record<string, PreviewResult>;
  setPreview: (key: string, pv: PreviewResult) => void;
  metaRevision: number;
  reloadMeta: () => Promise<void>;
  riskAck: Record<string, boolean>;
  requestSaveDrafts: (keys: string[]) => Promise<void>;
  deleteProfileById: (id: string) => Promise<void>;

  // 在线会话
  sessions: SessionItem[];
  configVersion: number;
  lastSaveReceipt: { version: number; profileId: string; atMs: number } | null;

  // 全局 UI 弹窗
  wizardOpen: boolean;
  setWizardOpen: (v: boolean) => void;
  globalSearchOpen: boolean;
  setGlobalSearchOpen: (v: boolean) => void;
  addProductOpen: boolean;
  setAddProductOpen: (v: boolean) => void;
  openapiImportOpen: boolean;
  setOpenApiImportOpen: (v: boolean) => void;
  quickSearchOpen: boolean;
  setQuickSearchOpen: (v: boolean | ((prev: boolean) => boolean)) => void;
  debugTarget: DebugTarget | null;
  setDebugTarget: (t: DebugTarget | null) => void;
  auditOpen: boolean;
  setAuditOpen: (v: boolean) => void;
  draftsCenterOpen: boolean;
  setDraftsCenterOpen: (v: boolean) => void;
  docsOpen: boolean;
  setDocsOpen: (v: boolean) => void;
  riskConfirm: RiskConfirmRequest | null;
  setRiskConfirm: (r: RiskConfirmRequest | null) => void;

  // 通用二次确认
  confirmBox: { title: string; body: string; danger?: boolean; okText?: string; onOk: () => void } | null;
  openConfirm: (c: { title: string; body: string; danger?: boolean; okText?: string; onOk: () => void }) => void;
  setConfirmBox: (c: { title: string; body: string; danger?: boolean; okText?: string; onOk: () => void } | null) => void;

  // 调用详情抽屉（共享）
  callDrawer: { list: CallRecord[]; index: number } | null;
  setCallDrawer: (d: { list: CallRecord[]; index: number } | null) => void;
  callsRevision: number;
  bumpCallsRevision: () => void;

  // 401 原地恢复
  tokenAuthRequired: boolean;
  setTokenAuthRequired: (v: boolean) => void;
  simulate401: () => void;

  settingsFocusField: { field: 'admin' | 'mcp'; tick: number } | null;
  jumpToTokenSettings: (field: 'admin' | 'mcp') => void;

  toasts: { id: number; msg: string; kind: 'success' | 'error' | 'info' }[];
  pushToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}

const ConsoleCtx = createContext<ConsoleCtxValue | null>(null);

export function useConsole(): ConsoleCtxValue {
  const v = useContext(ConsoleCtx);
  if (!v) throw new Error('useConsole must be used inside ConsoleProvider');
  return v;
}

export function ConsoleProvider({ children }: { children: React.ReactNode }) {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [connection, setConnection] = useState<ConsoleCtxValue['connection']>('loading');
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [tab, setTabState] = useState<TabKey>('overview');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('amcp-theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch { /* ignore */ }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('amcp-theme', theme); } catch { /* ignore */ }
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === 'light' ? 'dark' : 'light')), []);

  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>({});
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [previews, setPreviews] = useState<Record<string, PreviewResult>>({});
  const [metaRevision, setMetaRevision] = useState(0);
  const [riskAck, setRiskAck] = useState<Record<string, boolean>>({});
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [configVersion, setConfigVersion] = useState<number>(1);
  const [lastSaveReceipt, setLastSaveReceipt] = useState<{ version: number; profileId: string; atMs: number } | null>(null);

  // 弹窗状态
  const [wizardOpen, setWizardOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [addProductOpen, setAddProductOpen] = useState(false);
  const [openapiImportOpen, setOpenApiImportOpen] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [debugTarget, setDebugTarget] = useState<DebugTarget | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [draftsCenterOpen, setDraftsCenterOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [riskConfirm, setRiskConfirm] = useState<RiskConfirmRequest | null>(null);
  const [confirmBox, setConfirmBox] = useState<ConsoleCtxValue['confirmBox']>(null);
  const [callDrawer, setCallDrawer] = useState<{ list: CallRecord[]; index: number } | null>(null);
  const [callsRevision, setCallsRevision] = useState(0);
  const [tokenAuthRequired, setTokenAuthRequired] = useState(false);
  const [settingsFocusField, setSettingsFocusField] = useState<{ field: 'admin' | 'mcp'; tick: number } | null>(null);

  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'success' | 'error' | 'info' }[]>([]);
  const pushToast = useCallback((msg: string, kind: 'success' | 'error' | 'info' = 'success') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-4), { id, msg, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 3800);
  }, []);

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      pushToast(d.message, d.kind || 'success');
    };
    window.addEventListener('console-toast', h);
    return () => window.removeEventListener('console-toast', h);
  }, [pushToast]);

  const refreshBootstrap = useCallback(async () => {
    const b = await api.bootstrap();
    setBootstrap(b);
    setConnection('online');
    if (b.config_version) setConfigVersion(b.config_version);
    setSelectedKey((prev) => {
      if (prev) return prev;
      return b.profiles[0]?.id || '';
    });
  }, []);

  useEffect(() => {
    refreshBootstrap().catch(() => setConnection('offline'));
  }, [refreshBootstrap]);

  useEffect(() => {
    const onAuth = () => setTokenAuthRequired(true);
    window.addEventListener('auth-required', onAuth);
    return () => window.removeEventListener('auth-required', onAuth);
  }, []);

  // 首次选中默认配置档
  useEffect(() => {
    if (!selectedKey && bootstrap) {
      setSelectedKey(Object.keys(drafts)[0] || bootstrap.profiles[0]?.id || '');
    }
  }, [bootstrap, selectedKey, drafts]);

  // 在线会话轮询（3 秒）
  useEffect(() => {
    let stop = false;
    let pending = false;
    const tick = async () => {
      if (pending) return;
      try {
        pending = true;
        const r = await api.sessions();
        if (!stop) {
          if (!bootstrap) await refreshBootstrap();
          if (stop) return;
          setConnection('online');
          setSessions(r.sessions);
          setConfigVersion(r.config_version);
        }
      } catch {
        if (!stop) setConnection('offline');
      } finally {
        pending = false;
      }
    };
    if (bootstrap) tick();
    const t = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(t); };
  }, [bootstrap, refreshBootstrap]);

  const setTab = useCallback((t: TabKey, opts?: { profileKey?: string; failuresOnly?: boolean }) => {
    if (opts?.profileKey) setSelectedKey(opts.profileKey);
    setFailuresOnly(!!opts?.failuresOnly);
    setTabState(t);
    window.scrollTo({ top: 0 });
  }, []);

  const getEffectiveProfile = useCallback((id: string): Profile | undefined => {
    if (drafts[id]) return drafts[id].draft;
    return bootstrap?.profiles.find((p) => p.id === id);
  }, [drafts, bootstrap]);

  const updateDraft = useCallback((key: string, updater: (p: Profile) => Profile) => {
    setDrafts((prev) => {
      const existing = prev[key];
      const saved = bootstrap?.profiles.find(p => p.id === key);
      const base = existing?.draft ?? saved;
      if (!base) return prev;
      const nextDraft = updater(JSON.parse(JSON.stringify(base)));
      if (saved && !existing?.isNew && JSON.stringify(saved) === JSON.stringify(nextDraft)) {
        if (!existing) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: { draft: nextDraft, isNew: existing?.isNew ?? false } };
    });
  }, [bootstrap]);

  const startNewDraft = useCallback((initial: Profile) => {
    const key = `new:${Math.random().toString(36).slice(2, 8)}`;
    setDrafts((prev) => {
      let candidateId = initial.id || 'custom-profile';
      const taken = new Set((bootstrap?.profiles || []).map((p) => p.id));
      Object.values(prev).forEach((e) => taken.add(e.draft.id));
      if (taken.has(candidateId)) {
        let i = 2;
        while (taken.has(`${candidateId}-${i}`)) i++;
        candidateId = `${candidateId}-${i}`;
      }
      return { ...prev, [key]: { draft: { ...initial, id: candidateId }, isNew: true } };
    });
    setSelectedKey(key);
    setTabState('profiles');
    setWizardOpen(false);
  }, [bootstrap]);

  const discardDraft = useCallback((key: string) => {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSelectedKey((sel) => {
      if (sel !== key) return sel;
      return bootstrap?.profiles[0]?.id || Object.keys(drafts).filter((k) => k !== key)[0] || '';
    });
  }, [bootstrap, drafts]);

  const discardAllDrafts = useCallback(() => {
    setDrafts({});
    if (selectedKey.startsWith('new:')) setSelectedKey(bootstrap?.profiles[0]?.id || '');
  }, [bootstrap, selectedKey]);

  const setPreview = useCallback((key: string, pv: PreviewResult) => {
    setPreviews((prev) => ({ ...prev, [key]: pv }));
  }, []);

  const reloadMeta = useCallback(async () => {
    const r = await api.reloadMeta();
    await refreshBootstrap();
    setMetaRevision((v) => v + 1);
    pushToast(`${r.message || '元数据已刷新'}（当前 ${r.product_count} 个产品）`, 'success');
  }, [refreshBootstrap, pushToast]);

  const collectHighRisk = useCallback((keys: string[]) => {
    const items: { pid: string; tool_key: string; action: string; product: string }[] = [];
    const unacked = new Map<string, { pid: string; tool_key: string; action: string; product: string }[]>();
    for (const k of keys) {
      const entry = drafts[k];
      if (!entry) continue;
      const pv = previews[k];
      const pid = entry.draft.id;
      const high = (pv?.matched_details || []).filter((m) => m.risk === 'high');
      // 未开只读时高危才会真实暴露给模型；开了只读高危已被拦截
      const effectiveHigh = entry.draft.readonly ? [] : high;
      const sig = `${pid}::${effectiveHigh.map((h) => h.tool_key).sort().join(',')}`;
      if (effectiveHigh.length > 0 && !riskAck[sig]) {
        const arr: { pid: string; tool_key: string; action: string; product: string }[] = effectiveHigh.map((h) => ({
          pid, tool_key: h.tool_key, action: h.action, product: h.product,
        }));
        items.push(...arr);
        unacked.set(k, arr);
      }
    }
    return { items, unackedKeys: Array.from(unacked.keys()), signatures: unacked };
  }, [drafts, previews, riskAck]);

  const doSaveKeys = useCallback(async (keys: string[]) => {
    let lastVer = configVersion;
    let lastPid = '';
    for (const k of keys) {
      const entry = drafts[k];
      if (!entry) continue;
      if (!entry.draft.name.trim()) throw new Error('配置档名称不能为空');
      if (!/^[a-zA-Z0-9_-]+$/.test(entry.draft.id)) throw new Error(`配置档 ID "${entry.draft.id}" 只能包含字母、数字、- 和 _`);
      if (entry.isNew && bootstrap?.profiles.some((p) => p.id === entry.draft.id)) {
        throw new Error(`配置档 ID "${entry.draft.id}" 已存在，请修改 ID 后再保存`);
      }
      const payload: Profile = { ...entry.draft, credential_id: entry.draft.credential_id || null };
      const res = entry.isNew
        ? await api.createProfile(payload)
        : await api.updateProfile(entry.draft.id, payload);
      lastVer = res.config_version || (configVersion + 1);
      lastPid = entry.draft.id;
      setDrafts((prev) => {
        const n = { ...prev };
        delete n[k];
        return n;
      });
      setSelectedKey(entry.draft.id);
    }
    await refreshBootstrap();
    setLastSaveReceipt({ version: lastVer, profileId: lastPid, atMs: Date.now() });
    pushToast(`配置 v${lastVer} 已热生效`, 'success');
  }, [drafts, configVersion, refreshBootstrap, pushToast, bootstrap]);

  const requestSaveDrafts = useCallback(async (keys: string[]) => {
    const targets = keys.filter((k) => drafts[k]);
    if (targets.length === 0) return;
    const { items, unackedKeys, signatures } = collectHighRisk(targets);
    const executeSave = async () => {
      try {
        await doSaveKeys(targets);
      } catch (e: any) {
        toast(e.message || '保存失败', 'error');
      }
    };
    if (unackedKeys.length > 0 && items.length > 0) {
      setRiskConfirm({
        highItems: items,
        execute: async () => {
          // 记录确认签名
          setRiskAck((prev) => {
            const n = { ...prev };
            signatures.forEach((arr, k) => {
              const sig = `${arr[0].pid}::${arr.map((h) => h.tool_key).sort().join(',')}`;
              n[sig] = true;
            });
            return n;
          });
          await executeSave();
        },
      });
    } else {
      await executeSave();
    }
  }, [drafts, collectHighRisk, doSaveKeys]);

  const deleteProfileById = useCallback(async (id: string) => {
    await api.deleteProfile(id);
    setDrafts((prev) => {
      const n = { ...prev };
      delete n[id];
      return n;
    });
    await refreshBootstrap();
    setSelectedKey((sel) => (sel === id ? (bootstrap?.profiles.find((p) => p.id !== id)?.id || '') : sel));
    pushToast('配置档已删除', 'success');
  }, [refreshBootstrap, bootstrap, pushToast]);

  const jumpToTokenSettings = useCallback((field: 'admin' | 'mcp') => {
    setTabState('settings');
    setSettingsFocusField({ field, tick: Date.now() });
  }, []);

  const simulate401 = useCallback(() => {
    setTokenAuthRequired(true);
  }, []);

  const value: ConsoleCtxValue = {
    bootstrap,
    refreshBootstrap,
    tab,
    connection,
    failuresOnly,
    setTab,
    theme,
    toggleTheme,
    drafts,
    selectedKey,
    selectKey: setSelectedKey,
    getEffectiveProfile,
    updateDraft,
    startNewDraft,
    discardDraft,
    discardAllDrafts,
    draftCount: Object.keys(drafts).length,
    previews,
    setPreview,
    metaRevision,
    reloadMeta,
    riskAck,
    requestSaveDrafts,
    deleteProfileById,
    sessions,
    configVersion,
    lastSaveReceipt,
    wizardOpen,
    setWizardOpen,
    globalSearchOpen,
    setGlobalSearchOpen,
    addProductOpen,
    setAddProductOpen,
    openapiImportOpen,
    setOpenApiImportOpen,
    quickSearchOpen,
    setQuickSearchOpen,
    debugTarget,
    setDebugTarget,
    auditOpen,
    setAuditOpen,
    draftsCenterOpen,
    setDraftsCenterOpen,
    docsOpen,
    setDocsOpen,
    riskConfirm,
    setRiskConfirm,
    confirmBox,
    openConfirm: setConfirmBox,
    setConfirmBox,
    callDrawer,
    setCallDrawer,
    callsRevision,
    bumpCallsRevision: () => setCallsRevision((c) => c + 1),
    tokenAuthRequired,
    setTokenAuthRequired,
    simulate401,
    settingsFocusField,
    jumpToTokenSettings,
    toasts,
    pushToast,
  };

  return <ConsoleCtx.Provider value={value}>{children}</ConsoleCtx.Provider>;
}

// 把 toast 与 utils 的事件桥接起来
export function ToastBridge() {
  const { toasts } = useConsole();
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      // 使用全局注册避免循环引用
    };
    return () => {};
  }, []);
  return (
    <div className="toast-root" id="toast-root" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast" data-kind={t.kind} role="status" style={{ borderLeftColor: t.kind === 'error' ? 'var(--red-text)' : t.kind === 'info' ? 'var(--brand)' : 'var(--green-dot)' }}>
          <span style={{ fontSize: 12.5, fontWeight: 500 }}>{t.msg}</span>
        </div>
      ))}
    </div>
  );
}
