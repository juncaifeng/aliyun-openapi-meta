import React, { useEffect, useState } from 'react';
import { ConsoleProvider, ToastBridge, useConsole } from './context/ConsoleContext';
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

import { NAV_ITEMS } from './navigation';

function Shell() {
  const {
    bootstrap, connection, tab, setTab, theme, toggleTheme, draftCount,
    setWizardOpen, setQuickSearchOpen, setAuditOpen, setDocsOpen, setDraftsCenterOpen,
    jumpToTokenSettings, sessions, configVersion,
  } = useConsole();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const menuButton = React.useRef<HTMLButtonElement>(null);
  const sidebar = React.useRef<HTMLElement>(null);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

  // 全局快捷键 Ctrl/Cmd + K 打开快速搜索
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]:not(:has(.command-search))')) return;
        e.preventDefault();
        setMobileNavOpen(false);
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

  useEffect(() => {
    if (!mobileNavOpen) return;
    const wide = window.matchMedia('(min-width: 1024px)');
    const close = () => setMobileNavOpen(false);
    wide.addEventListener('change', close);
    sidebar.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus();
    return () => {
      wide.removeEventListener('change', close);
      menuButton.current?.focus({ preventScroll: true });
    };
  }, [mobileNavOpen]);

  const currentNav = NAV_ITEMS.find((n) => n.key === tab) || NAV_ITEMS[0];
  const onlineSessionCount = sessions.filter((s) => s.online).length;

  const showSecurityBanner = !!bootstrap && !bootstrap.server.loopback && (!bootstrap.auth.admin_auth_enabled || !bootstrap.auth.mcp_auth_enabled);

  return (
    <>
      <a href="#main-content" className="skip-link">跳转到主要内容</a>
      <div className="app-shell">
        <aside ref={sidebar} className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`} id="sidebar" aria-label="主导航">
          <div className="brand-block">
            <div className="od-row" style={{ '--od-gap': '10px' } as any}>
              <div className="brand-mark" aria-hidden="true"><Icon name="boxes" size={24} /></div>
              <div className="od-stack" style={{ '--od-gap': '1px' } as any}>
                <span className="brand-title">Aliyun Meta MCP</span>
                <span className="brand-sub">OpenAPI 服务控制台</span>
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
                onClick={() => { setMobileNavOpen(false); setTab(n.key); }}
              >
                <Icon name={n.icon} size={17} />
                <span className="od-fill">{n.label}</span>
                {n.key === 'profiles' && draftCount > 0 && <span className="nav-badge">{draftCount}</span>}
                {n.key === 'overview' && onlineSessionCount > 0 && <span className="nav-badge">{onlineSessionCount}</span>}
              </button>
            ))}
          </nav>

          <div className="sidebar-links">
            <button type="button" className="nav-item" onClick={() => { setMobileNavOpen(false); setAuditOpen(true); }}>
              <Icon name="clock" size={17} /> 变更记录与回滚
            </button>
            <button type="button" className="nav-item" onClick={() => { setMobileNavOpen(false); setDocsOpen(true); }}>
              <Icon name="book" size={17} /> 接入指南
            </button>
          </div>
          <div className="sidebar-foot">
            <div className="server-card">
              <div className="od-row server-heading">
                <span className={`dot ${connection}`} />
                <strong className="od-fill">{connection === 'online' ? 'MCP 服务运行中' : connection === 'loading' ? '正在连接' : '连接中断'}</strong>
                {bootstrap && <span className="mono">v{bootstrap.version}</span>}
              </div>
              {bootstrap && <>
                <div className="server-meta mono">{bootstrap.server.host}:{bootstrap.server.port}</div>
                <div className="server-meta">{bootstrap.server.loopback ? '仅限本机' : '外部监听'} · 配置版本 v{configVersion}</div>
                {(['admin', 'mcp'] as const).map((key) => {
                  const enabled = key === 'admin' ? bootstrap.auth.admin_auth_enabled : bootstrap.auth.mcp_auth_enabled;
                  return (
                    <button key={key} type="button" className="auth-link" onClick={() => { setMobileNavOpen(false); jumpToTokenSettings(key); }}>
                      {key === 'admin' ? '管理 Token' : 'MCP 鉴权'}
                      <span className={enabled ? 'enabled' : ''}>{enabled ? '已开启' : '未开启'}</span>
                      <Icon name="chevron-right" size={13} />
                    </button>
                  );
                })}
              </>}
            </div>
          </div>
        </aside>

        {mobileNavOpen && <button type="button" className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} aria-label="关闭导航菜单" />}

        <div className="main-wrap" inert={mobileNavOpen}>
          <header className="topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="hamburger-btn icon-only-btn"
                ref={menuButton}
                aria-controls="sidebar"
                aria-label="打开导航菜单"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen(!mobileNavOpen)}
              >
                <Icon name="menu" size={18} />
              </button>
              <div>
                <h1>{currentNav.label}</h1>
                <p className="topbar-sub">{currentNav.sub}</p>
              </div>
            </div>

            <div className="topbar-actions">
              {draftCount > 0 && (
                <button
                  type="button"
                  className="btn btn-outline draft-button"
                  aria-label={`未保存更改 ${draftCount} 份`}
                  style={{ background: 'var(--amber-bg)', borderColor: 'var(--amber-border)', color: 'var(--amber-text)', fontWeight: 600 }}
                  onClick={() => setDraftsCenterOpen(true)}
                  title="查看并处理未保存草稿"
                >
                  <span className="color-dot-draft" /> <span>未保存更改</span>{draftCount}
                </button>
              )}
              <button type="button" className="btn btn-outline search-trigger" onClick={() => setQuickSearchOpen(true)} aria-label={`全局快速搜索接口，快捷键 ${isMac ? '⌘K' : 'Ctrl K'}`}>
                <Icon name="search" size={14} />
                <span className="quick-search-text">搜索页面或接口</span>
                <kbd>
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
              <button type="button" className="btn btn-primary new-profile" aria-label="新建配置档" onClick={() => setWizardOpen(true)}>
                <Icon name="plus" size={16} /> <span>新建配置档</span>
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

            {!bootstrap && <div className="panel panel-body" role="status">
              {connection === 'offline' ? '暂时无法加载配置，正在自动重试…' : '正在连接 MCP 服务…'}
            </div>}
            {bootstrap && connection === 'offline' && <div className="security-banner" role="status">服务连接中断，正在重连。当前显示上次获取的数据。</div>}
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
