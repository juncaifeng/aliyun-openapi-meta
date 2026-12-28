import { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard, Layers, KeyRound, Activity, Settings as SettingsIcon,
  Server, ShieldAlert, X, AlertTriangle,
} from 'lucide-react';
import { api, getAdminToken, setAdminToken } from './api';
import type { Bootstrap } from './types';
import { ToastHost } from './components/ToastHost';
import { toast } from './utils';
import { Dashboard } from './pages/Dashboard';
import { ProfilesPage } from './pages/ProfilesPage';
import { CredentialsPage } from './pages/CredentialsPage';
import { ObservabilityPage } from './pages/ObservabilityPage';
import { SettingsPage } from './pages/SettingsPage';

type TabKey = 'dashboard' | 'profiles' | 'credentials' | 'observability' | 'settings';

const NAV_ITEMS: { key: TabKey; label: string; icon: any }[] = [
  { key: 'dashboard', label: '概览 Dashboard', icon: LayoutDashboard },
  { key: 'profiles', label: '配置档与工具', icon: Layers },
  { key: 'credentials', label: '凭证管理', icon: KeyRound },
  { key: 'observability', label: '调用观测', icon: Activity },
  { key: 'settings', label: '系统设置', icon: SettingsIcon },
];

export default function App() {
  const [tab, setTab] = useState<TabKey>('dashboard');
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [needAuth, setNeedAuth] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshBootstrap = useCallback(async () => {
    try {
      const b = await api.bootstrap();
      setBootstrap(b);
      setNeedAuth(false);
      setLoadError(null);
    } catch (e: any) {
      if (e.message !== '需要有效的管理 Token') setLoadError(e.message);
    }
  }, []);

  useEffect(() => {
    refreshBootstrap().finally(() => setLoading(false));
    const onAuth = () => setNeedAuth(true);
    window.addEventListener('auth-required', onAuth);
    return () => window.removeEventListener('auth-required', onAuth);
  }, [refreshBootstrap]);

  const submitToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminToken(tokenInput.trim());
    try {
      await refreshBootstrap();
      setTokenInput('');
    } catch {
      toast('Token 无效，请重新输入', 'error');
    }
  };

  return (
    <div className="min-h-screen flex">
      <ToastHost />

      {/* 侧边栏 */}
      <aside className="w-60 shrink-0 bg-slate-900 text-slate-300 flex flex-col fixed inset-y-0 left-0 z-20">
        <div className="px-5 py-5 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-bold text-sm shadow-sm">A</div>
            <div>
              <div className="text-sm font-semibold text-white leading-tight">Aliyun Meta MCP</div>
              <div className="text-[11px] text-slate-400 mt-0.5">OpenAPI 动态服务平台</div>
            </div>
          </div>
        </div>
        <nav className="flex-1 py-4 px-3 space-y-1">
          {NAV_ITEMS.map((it) => {
            const Icon = it.icon;
            const active = tab === it.key;
            return (
              <button
                key={it.key}
                onClick={() => setTab(it.key)}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-[13px] font-medium transition ${
                  active ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" /> {it.label}
              </button>
            );
          })}
        </nav>
        {bootstrap && (
          <div className="p-4 border-t border-slate-800 text-[11px] text-slate-400 space-y-1">
            <div className="flex items-center gap-1.5"><Server className="w-3 h-3" /> <span className="font-mono">{bootstrap.server.host}:{bootstrap.server.port}</span></div>
            <div>版本 v{bootstrap.version}</div>
          </div>
        )}
      </aside>

      {/* 主区域 */}
      <div className="flex-1 ml-60 flex flex-col min-w-0">
        <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between sticky top-0 z-10">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">{NAV_ITEMS.find((n) => n.key === tab)?.label}</h1>
            <p className="text-xs text-slate-500 mt-0.5">基于阿里云 OpenAPI 元数据驱动的 HTTP MCP 服务与实时运维控制台</p>
          </div>
          <div className="flex items-center gap-2">
            {bootstrap && (
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${bootstrap.server.loopback ? 'bg-emerald-50 text-emerald-700' : 'bg-indigo-50 text-indigo-700'}`}>
                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                {bootstrap.server.loopback ? '本机模式' : '远程模式'}
              </span>
            )}
            <button
              onClick={() => {
                setTokenInput(getAdminToken());
                setNeedAuth(true);
              }}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
            >
              管理 Token
            </button>
          </div>
        </header>

        <main className="p-6 flex-1">
          {/* 安全/凭证提示横幅 */}
          {bootstrap && (bootstrap as any) && <SafetyBanners bootstrap={bootstrap} onGoSettings={() => setTab('settings')} onGoCreds={() => setTab('credentials')} />}

          {loading ? (
            <div className="py-24 text-center text-slate-400 text-sm">正在连接服务端...</div>
          ) : loadError && !needAuth ? (
            <div className="bg-white rounded-xl border border-rose-200 p-8 text-center max-w-lg mx-auto">
              <AlertTriangle className="w-8 h-8 text-rose-500 mx-auto mb-3" />
              <div className="font-medium text-slate-800">无法连接到后端服务</div>
              <div className="text-xs text-slate-500 mt-2">{loadError}</div>
              <button onClick={() => refreshBootstrap()} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-xs text-white">重试连接</button>
            </div>
          ) : bootstrap ? (
            <>
              {tab === 'dashboard' && <Dashboard bootstrap={bootstrap} onNavigate={(t) => setTab(t as TabKey)} />}
              {tab === 'profiles' && <ProfilesPage bootstrap={bootstrap} onRefresh={refreshBootstrap} />}
              {tab === 'credentials' && <CredentialsPage bootstrap={bootstrap} onRefresh={refreshBootstrap} />}
              {tab === 'observability' && <ObservabilityPage bootstrap={bootstrap} />}
              {tab === 'settings' && <SettingsPage bootstrap={bootstrap} onRefresh={refreshBootstrap} />}
            </>
          ) : null}
        </main>
      </div>

      {/* Token 登录弹窗 */}
      {needAuth && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-slate-900 text-base flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-blue-600" /> 管理后台访问验证
              </h3>
              {bootstrap && (
                <button onClick={() => setNeedAuth(false)} className="text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>
              )}
            </div>
            <form onSubmit={submitToken} className="space-y-4">
              <p className="text-xs text-slate-500 leading-relaxed">
                服务端启用了管理 Token 鉴权（可通过环境变量 <code className="font-mono">ADMIN_TOKEN</code> 或启动参数 <code className="font-mono">--admin-token</code> 设置）。请输入管理 Token 以继续操作。
              </p>
              <input
                type="password"
                autoFocus
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="输入管理 Token"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono focus:outline-hidden focus:ring-2 focus:ring-blue-500/30"
              />
              <button type="submit" className="w-full rounded-lg bg-blue-600 hover:bg-blue-700 py-2.5 text-sm font-medium text-white">
                验证并进入
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function SafetyBanners({
  bootstrap,
  onGoSettings,
  onGoCreds,
}: {
  bootstrap: Bootstrap;
  onGoSettings: () => void;
  onGoCreds: () => void;
}) {
  const [hideCredTip, setHideCredTip] = useState(false);
  const hasAnyCred = bootstrap.env.has_ak_env || bootstrap.credentials.some((c) => c.has_secret || c.kind === 'profile');

  return (
    <div className="space-y-2 mb-5">
      {!bootstrap.server.loopback && !bootstrap.auth.admin_auth_enabled && (
        <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
          <span>⚠ 当前服务监听在非本机地址但未设置「管理后台 Token」，任何能访问此端口的人都可修改您的配置和凭证。</span>
          <button onClick={onGoSettings} className="font-semibold underline ml-4 shrink-0">立即设置</button>
        </div>
      )}
      {!bootstrap.server.loopback && !bootstrap.auth.mcp_auth_enabled && (
        <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <span>⚠ MCP HTTP 端点暴露在非本机网络且未开启 Bearer Token 鉴权，建议开启以保护您的云资源。</span>
          <button onClick={onGoSettings} className="font-semibold underline ml-4 shrink-0">去开启</button>
        </div>
      )}
      {!hasAnyCred && !hideCredTip && (
        <div className="flex items-center justify-between rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900">
          <span>ℹ 尚未检测到阿里云 AK 凭证，工具调用将因缺少凭证而失败。可在「凭证管理」中添加，或通过环境变量 ALIBABA_CLOUD_ACCESS_KEY_ID / SECRET 传入。</span>
          <div className="flex items-center gap-3 shrink-0 ml-4">
            <button onClick={onGoCreds} className="font-semibold underline">去添加</button>
            <button onClick={() => setHideCredTip(true)} className="text-slate-500 hover:text-slate-700"><X className="w-3.5 h-3.5" /></button>
          </div>
        </div>
      )}
    </div>
  );
}