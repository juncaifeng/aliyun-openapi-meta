import React, { useEffect, useState } from 'react';
import { ConsoleProvider, ToastBridge, useConsole, type TabKey } from './context/ConsoleContext';
import { Icon } from './components/Icon';
import { Dashboard } from './pages/Dashboard';
import { ProfilesPage } from './pages/ProfilesPage';
import { CredentialsPage } from './pages/CredentialsPage';
import { ObservabilityPage } from './pages/ObservabilityPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  DocsModal, DebugModal, QuickSearchModal, RiskAndConfirmModals, TokenRecoveryModal,
} from './components/AppModals';
import { AddProductModal, GlobalSearchModal, OpenApiImportModal, WizardModal } from './components/ConfigModals';
import { AuditDrawer, DraftsCenterDrawer } from './components/AuditAndDrafts';
import { CallDetailDrawer } from './components/CallDetailDrawer';

const NAV_ITEMS: { key: TabKey; label: string; icon: string; title: string; sub: string }[] = [
  { key: 'overview', label: '概览', icon: 'dashboard', title: '概览 Dashboard', sub: '服务运行态势、MCP 接入配置与快捷操作' },
  { key: 'profiles', label: '配置档与工具', icon: 'layers', title: '配置档与工具', sub: '产品白名单、暴露模式、多草稿编辑与模型视角实时预览' },
  { key: 'credentials', label: '凭证管理', icon: 'key', title: '凭证管理', sub: '云凭证来源、配置档绑定关系与真实 STS 连接验证' },
  { key: 'observability', label: '调用观测', icon: 'activity', title: '调用观测', sub: 'SSE 实时调用流、错误码聚合、真实分段耗时与参数重放' },
  { key: 'settings', label: '系统设置', icon: 'settings', title: '系统设置', sub: '访问鉴权 Token、Host 白名单与观测存储配置' },
];

function Shell() {
  const {
    bootstrap, tab, setTab, theme, toggleTheme, draftCount,
    setWizardOpen, quickSearchOpen, setQuickSearchOpen, setAuditOpen, setDocsOpen, setDraftsCenterOpen,
    jumpToTokenSettings, sessions, configVersion,
  } = useConsole();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

  // 全局快捷键 Ctrl/Cmd + K 打开快速搜索
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((prev: boolean) => !prev);
      }
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [setQuickSearchOpen]);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [tab]);

  const currentNav = NAV_ITEMS.find((n) => n.key === tab) || NAV_ITEMS[0];
  const onlineSessionCount = sessions.filter((s) => s.online).length;

  const showSecurityBanner = !!bootstrap && !bootstrap.server.loopback && (!bootstrap.auth.admin_auth_enabled || !bootstrap.auth.mcp_auth_enabled);

  return (
    <>
      <a href="#main-content" className="skip-link">跳转到主要内容</a>
      <div className="app-shell">
        <aside className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`} id="sidebar" aria-label="主导航">
          <div className="brand-block">
            <div className="od-row" style={{ '--od-gap': '10px' } as any}>
              <div className="brand-mark" aria-hidden="true">A</div>
              <div className="od-stack" style={{ '--od-gap': '1px' } as any}>
                <span className="brand-title">Aliyun Meta MCP</span>
                <span className="brand-sub">OpenAPI 动态服务平台</span>
              </div>
            </div>
          </div>

          <nav className="nav-list" id="nav-list">
            {NAV_ITEMS.map((n) => (
              <button
                key={n.key}
                type="button"
                className="nav-item"
                aria-current={tab === n.key ? 'page' : undefined}
                onClick={() => setTab(n.key)}
              >
                <Icon name={n.icon} size={17} />
                <span className="od-fill">{n.label}</span>
                {n.key === 'profiles' && draftCount > 0 && <span className="nav-badge">{draftCount}</span>}
                {n.key === 'overview' && onlineSessionCount > 0 && <span className="nav-badge">{onlineSessionCount}</span>}
              </button>
            ))}
          </nav>

          <div className="sidebar-foot">
            <div className="server-card" id="sidebar-server-card">
              <div className="od-row" style={{ '--od-gap': '7px' } as any}>
                <span className="dot" style={{ background: bootstrap ? 'var(--green-dot)' : '#f59e0b' }} />
                <span className="server-card-title">{bootstrap ? 'MCP 服务运行中' : '正在连接服务端...'}</span>
                {bootstrap && <span className="mono" style={{ marginLeft: 'auto', fontSize: 10.5, color: '#94a3b8' }}>v{bootstrap.version}</span>}
              </div>
              <div className="server-meta mono">
                {bootstrap ? `${bootstrap.server.host}${bootstrap.server.loopback ? '（本机回环）' : '（外部可访问）'}:${bootstrap.server.port}` : '连接中'}
              </div>
              {bootstrap && (
                <div className="od-stack" style={{ '--od-gap': '5px', marginTop: 9 } as any}>
                  <div className="od-cluster" style={{ '--od-gap': '5px', flexWrap: 'wrap' } as any}>
                    <button
                      type="button"
                      className={`badge ${bootstrap.auth.admin_auth_enabled ? 'badge-green' : 'badge-amber'}`}
                      style={{ cursor: 'pointer', border: '1px solid transparent' }}
                      onClick={() => jumpToTokenSettings('admin')}
                      title="点击前往设置管理后台 Token 鉴权"
                    >
                      {bootstrap.auth.admin_auth_enabled ? '管理 Token 已开启' : '管理 Token 未开启'}
                    </button>
                  </div>
                  <div className="od-cluster" style={{ '--od-gap': '5px' } as any}>
                    <button
                      type="button"
                      className={`badge ${bootstrap.auth.mcp_auth_enabled ? 'badge-blue' : 'badge-amber'}`}
                      style={{ cursor: 'pointer', border: '1px solid transparent' }}
                      onClick={() => jumpToTokenSettings('mcp')}
                      title="点击前往设置 MCP 访问鉴权"
                    >
                      {bootstrap.auth.mcp_auth_enabled ? 'MCP 鉴权已开启' : 'MCP 鉴权未开启'}
                    </button>
                  </div>
                  <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 2 }}>配置版本 <span className="mono">v{configVersion}</span></div>
                </div>
              )}
            </div>

            <div className="od-stack" style={{ '--od-gap': '6px', marginTop: 8 } as any}>
              <button type="button" className="sidebar-docs-btn" onClick={() => setAuditOpen(true)}>
                <Icon name="clock" size={14} /> 变更记录与回滚
              </button>
              <button type="button" className="sidebar-docs-btn" onClick={() => setDocsOpen(true)}>
                <Icon name="book" size={14} /> 接入指南与协议说明
              </button>
            </div>
          </div>
        </aside>

        {mobileNavOpen && <button type="button" className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} aria-label="关闭导航菜单" />}

        <div className="main-wrap">
          <header className="topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="hamburger-btn icon-only-btn"
                aria-label="打开导航菜单"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen(!mobileNavOpen)}
              >
                <Icon name="menu" size={18} />
              </button>
              <div>
                <h1>{currentNav.title}</h1>
                <p className="topbar-sub">{currentNav.sub}</p>
              </div>
            </div>

            <div className="topbar-actions">
              {draftCount > 0 && (
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ background: 'var(--amber-bg)', borderColor: 'var(--amber-border)', color: 'var(--amber-text)', fontWeight: 600 }}
                  onClick={() => setDraftsCenterOpen(true)}
                  title="查看并处理未保存草稿"
                >
                  <span className="color-dot-draft" /> 未保存更改 ({draftCount})
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={() => setQuickSearchOpen(true)} aria-label={`全局快速搜索接口，快捷键 ${isMac ? '⌘K' : 'Ctrl K'}`}>
                <Icon name="search" size={14} />
                <span className="quick-search-text">快速搜索接口</span>
                <kbd className="mono" style={{ fontSize: 11, color: 'var(--text-3)', background: 'var(--surface-muted)', padding: '1px 5px', borderRadius: 3, border: '1px solid var(--border)' }}>
                  {isMac ? '⌘K' : 'Ctrl K'}
                </kbd>
              </button>
              <button
                type="button"
                className="btn btn-outline btn-icon-only"
                onClick={toggleTheme}
                aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
                title={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
              >
                <Icon name={theme === 'light' ? 'moon' : 'sun'} size={15} />
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setWizardOpen(true)}>
                <Icon name="plus" size={14} /> 新建配置档
              </button>
            </div>
          </header>

          <main className="content" id="main-content" tabIndex={-1}>
            {showSecurityBanner && bootstrap && (
              <div className="security-banner" role="alert">
                <div>
                  <strong>⚠ 非本机监听安全提醒：</strong>服务当前监听 <code className="mono">{bootstrap.server.host}:{bootstrap.server.port}</code>（局域网/公网可达），
                  {!bootstrap.auth.admin_auth_enabled && !bootstrap.auth.mcp_auth_enabled
                    ? '管理后台与 MCP 接口均未开启 Token 鉴权，存在凭证泄露与云资源被越权调用的风险！'
                    : !bootstrap.auth.admin_auth_enabled
                      ? '管理后台 Token 未开启，外部访问者可直接修改白名单与凭证配置！'
                      : 'MCP 接口 Token 未开启，外部访问者可不经鉴权调用云接口！'}
                </div>
                <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
                  {!bootstrap.auth.admin_auth_enabled && (
                    <button type="button" className="btn-banner" onClick={() => jumpToTokenSettings('admin')}>立即开启管理 Token</button>
                  )}
                  {!bootstrap.auth.mcp_auth_enabled && (
                    <button type="button" className="btn btn-sm btn-outline" style={{ background: 'var(--surface)' }} onClick={() => jumpToTokenSettings('mcp')}>开启 MCP 鉴权</button>
                  )}
                </div>
              </div>
            )}

            {tab === 'overview' && <Dashboard />}
            {tab === 'profiles' && <ProfilesPage />}
            {tab === 'credentials' && <CredentialsPage />}
            {tab === 'observability' && <ObservabilityPage />}
            {tab === 'settings' && <SettingsPage />}
          </main>
        </div>
      </div>

      {/* 全局弹窗与抽屉 */}
      <RiskAndConfirmModals />
      <TokenRecoveryModal />
      <DebugModal />
      <QuickSearchModal />
      <DocsModal />
      <WizardModal />
      <GlobalSearchModal />
      <AddProductModal />
      <OpenApiImportModal />
      <AuditDrawer />
      <DraftsCenterDrawer />
      <CallDetailDrawer />
      <ToastBridge />
    </>
  );
}

export default function App() {
  return (
    <ConsoleProvider>
      <Shell />
    </ConsoleProvider>
  );
}