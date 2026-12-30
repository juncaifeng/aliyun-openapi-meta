import React, { useEffect, useRef, useState } from 'react';
import { api, getAdminToken, setAdminToken } from '../api';
import { useConsole } from '../context/ConsoleContext';
import { Switch } from '../components/Primitives';
import { CopyBtn } from '../components/Primitives';
import { Icon } from '../components/Icon';
import { toast } from '../utils';

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(20);
  if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${prefix}_${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function SettingsPage() {
  const { bootstrap, refreshBootstrap, setAuditOpen, setTokenAuthRequired, settingsFocusField, lastSaveReceipt } = useConsole();

  const [adminEnabled, setAdminEnabled] = useState(false);
  const [adminTokenInput, setAdminTokenInput] = useState('');
  const [showAdmin, setShowAdmin] = useState(false);
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [mcpTokenInput, setMcpTokenInput] = useState('');
  const [showMcp, setShowMcp] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState(8080);
  const [allowedHosts, setAllowedHosts] = useState<string[]>([]);
  const [hostInput, setHostInput] = useState('');
  const [maxRecords, setMaxRecords] = useState(10000);
  const [previewKb, setPreviewKb] = useState(32);
  const [recordResp, setRecordResp] = useState(true);
  const [saving, setSaving] = useState(false);
  const [restartNotice, setRestartNotice] = useState<string | null>(null);
  const [savedTip, setSavedTip] = useState<string | null>(null);

  const adminInputRef = useRef<HTMLInputElement | null>(null);
  const mcpInputRef = useRef<HTMLInputElement | null>(null);

  const initFromBootstrap = () => {
    if (!bootstrap) return;
    setAdminEnabled(bootstrap.auth.admin_auth_enabled);
    setAdminTokenInput('');
    setMcpEnabled(bootstrap.auth.mcp_auth_enabled);
    setMcpTokenInput(bootstrap.auth.mcp_auth_token || '');
    setHost(bootstrap.server.host);
    setPort(bootstrap.server.port);
    setAllowedHosts(bootstrap.allowed_hosts || []);
    setMaxRecords(bootstrap.observability.max_records);
    setPreviewKb(bootstrap.observability.response_preview_kb);
    setRecordResp(bootstrap.observability.record_response);
  };

  useEffect(() => {
    initFromBootstrap();
  }, [bootstrap?.config_version, !!bootstrap]);

  useEffect(() => {
    if (!settingsFocusField) return;
    const t = setTimeout(() => {
      if (settingsFocusField.field === 'admin') {
        adminInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        adminInputRef.current?.focus();
      } else {
        mcpInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        mcpInputRef.current?.focus();
      }
    }, 80);
    return () => clearTimeout(t);
  }, [settingsFocusField]);

  if (!bootstrap) return null;

  const dirty =
    adminEnabled !== bootstrap.auth.admin_auth_enabled ||
    adminTokenInput.trim() !== '' ||
    mcpEnabled !== bootstrap.auth.mcp_auth_enabled ||
    mcpTokenInput !== (bootstrap.auth.mcp_auth_token || '') ||
    host !== bootstrap.server.host ||
    Number(port) !== bootstrap.server.port ||
    JSON.stringify(allowedHosts) !== JSON.stringify(bootstrap.allowed_hosts) ||
    maxRecords !== bootstrap.observability.max_records ||
    previewKb !== bootstrap.observability.response_preview_kb ||
    recordResp !== bootstrap.observability.record_response;

  const toggleAdminAuth = (on: boolean) => {
    setAdminEnabled(on);
    if (on && !adminTokenInput.trim() && !bootstrap.auth.admin_auth_enabled) {
      setAdminTokenInput(randomToken('adm'));
      setShowAdmin(true);
    }
  };

  const toggleMcpAuth = (on: boolean) => {
    setMcpEnabled(on);
    if (on && !mcpTokenInput.trim()) {
      setMcpTokenInput(bootstrap.auth.mcp_auth_token || randomToken('mcp'));
    }
  };

  const addHost = (val?: string) => {
    const v = (val !== undefined ? val : hostInput).trim();
    if (!v) return;
    if (/\s/.test(v)) { toast('Host 不能包含空白字符', 'error'); return; }
    if (allowedHosts.includes(v)) { toast('该 Host 已在白名单中', 'info'); setHostInput(''); return; }
    setAllowedHosts([...allowedHosts, v]);
    setHostInput('');
  };

  const handleSave = async () => {
    setSaving(true);
    setRestartNotice(null);
    setSavedTip(null);
    const hostChanged = host !== bootstrap.server.host || Number(port) !== bootstrap.server.port;

    try {
      const payload: Record<string, unknown> = {
        allowed_hosts: allowedHosts,
        observability: {
          max_records: Math.max(100, Math.min(100000, Number(maxRecords) || 10000)),
          response_preview_kb: Math.max(1, Math.min(512, Number(previewKb) || 32)),
          record_response: recordResp,
        },
      };

      let effectiveAdminToken = getAdminToken();
      if (adminEnabled) {
        let tokToSend = adminTokenInput.trim();
        if (!tokToSend && !bootstrap.auth.admin_auth_enabled) {
          tokToSend = randomToken('adm');
          setAdminTokenInput(tokToSend);
          setShowAdmin(true);
        }
        if (tokToSend) {
          payload.admin_token = tokToSend;
          effectiveAdminToken = tokToSend;
        }
      } else {
        payload.clear_admin_token = true;
        effectiveAdminToken = '';
      }

      if (mcpEnabled) {
        const mt = mcpTokenInput.trim() || bootstrap.auth.mcp_auth_token || randomToken('mcp');
        payload.mcp_auth_token = mt;
      } else {
        payload.clear_mcp_auth_token = true;
      }

      const r = await api.updateSettings(payload);
      setAdminToken(effectiveAdminToken);
      await refreshBootstrap();
      setAdminTokenInput('');
      setSavedTip(`✓ 安全与观测设置已保存并即时生效（配置版本 v${r.config_version ?? ''}，已推送工具热更新）`);
      if (hostChanged) {
        setRestartNotice(
          `监听地址/端口已记录为 ${host}:${Number(port)}，但当前服务进程仍运行在 ${bootstrap.server.host}:${bootstrap.server.port}。监听 socket 无法在线热切，需使用下方命令重启服务进程后新监听地址才会生效。`
        );
      }
      toast('系统设置已保存', 'success');
    } catch (e: any) {
      toast(e.message || '保存设置失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const metaDirArg = bootstrap.server.meta_dir || '.';
  const dataDirArg = bootstrap.server.data_dir || './data';
  const restartCmd = `aliyun-server --host ${host || bootstrap.server.host} --port ${Number(port) || bootstrap.server.port} --meta-dir "${metaDirArg}" --data-dir "${dataDirArg}"`;

  return (
    <div className="settings-wrap">
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">访问鉴权 Token</h2>
            <p className="panel-sub">分别保护管理后台接口（/api/*）与 MCP 客户端请求（/mcp）· 保存后立即生效</p>
          </div>
          <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAuditOpen(true)}>变更审计记录</button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setTokenAuthRequired(true)}>验证 / 更换本地管理 Token</button>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '22px' } as any}>
          <div className="od-stack" style={{ '--od-gap': '10px' } as any}>
            <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
              <label className="field-label" style={{ margin: 0 }}>管理后台 Token（保护 /api/* 与网页控制台）<span className="req">*</span></label>
              <div className="od-row" style={{ '--od-gap': '8px' } as any}>
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>启用鉴权</span>
                <Switch checked={adminEnabled} onChange={toggleAdminAuth} label="启用管理后台 Token 鉴权" />
              </div>
            </div>
            <div className="od-row" style={{ '--od-gap': '8px' } as any}>
              <input
                ref={adminInputRef}
                id="set-admin-token"
                type={showAdmin ? 'text' : 'password'}
                className="input mono"
                placeholder={bootstrap.auth.admin_auth_enabled ? '服务端已启用管理 Token；输入新 Token 可替换（留空保持不变）' : '设置后访问控制台需输入该 Token'}
                value={adminTokenInput}
                onChange={(e) => setAdminTokenInput(e.target.value)}
                autoComplete="off"
              />
              <button type="button" className="btn btn-outline btn-icon-only" onClick={() => setShowAdmin(!showAdmin)} aria-label="显示或隐藏管理 Token" title={showAdmin ? '隐藏' : '显示'}>
                <Icon name={showAdmin ? 'eye-off' : 'eye'} size={15} />
              </button>
              <button type="button" className="btn btn-outline" onClick={() => { setAdminTokenInput(randomToken('adm')); setAdminEnabled(true); setShowAdmin(true); toast('已生成随机 Token 并开启管理鉴权开关，点击保存后生效', 'info'); }}>
                生成随机 Token
              </button>
            </div>
            {adminEnabled && !bootstrap.auth.admin_auth_enabled && (
              <span className="field-hint" style={{ color: 'var(--amber-text)' }}>
                提示：开启管理 Token 后请牢记该值（或复制保存），保存后浏览器本地会自动存储新 Token，无需手动重新登录。
              </span>
            )}
          </div>

          <div className="divider" style={{ margin: 0 }} />

          <div className="od-stack" style={{ '--od-gap': '10px' } as any}>
            <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
              <label className="field-label" style={{ margin: 0 }}>MCP 访问 Token（/mcp Bearer 鉴权）</label>
              <div className="od-row" style={{ '--od-gap': '8px' } as any}>
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>启用鉴权</span>
                <Switch checked={mcpEnabled} onChange={toggleMcpAuth} label="启用 MCP Token 鉴权" />
              </div>
            </div>
            <div className="od-row" style={{ '--od-gap': '8px' } as any}>
              <input
                ref={mcpInputRef}
                id="set-mcp-token"
                type={showMcp ? 'text' : 'password'}
                className="input mono"
                placeholder="客户端通过 Authorization: Bearer <token> 携带"
                value={mcpTokenInput}
                onChange={(e) => setMcpTokenInput(e.target.value)}
                autoComplete="off"
              />
              <button type="button" className="btn btn-outline btn-icon-only" onClick={() => setShowMcp(!showMcp)} aria-label="显示或隐藏 MCP Token" title={showMcp ? '隐藏' : '显示'}>
                <Icon name={showMcp ? 'eye-off' : 'eye'} size={15} />
              </button>
              <button type="button" className="btn btn-outline" onClick={() => { setMcpTokenInput(randomToken('mcp')); setMcpEnabled(true); setShowMcp(true); toast('已生成随机 MCP Token 并开启鉴权开关，点击保存后生效', 'info'); }}>
                生成随机 Token
              </button>
            </div>
            <span className="field-hint">开启后，概览页生成的 MCP 客户端 JSON / CLI 配置会自动附带 Authorization 请求头（受「隐藏 Token」开关控制）。关闭 MCP 鉴权保存后，已有客户端无需携带 Bearer Token。</span>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">监听地址与网络安全</h2>
            <p className="panel-sub">Host 白名单即时生效；监听 socket 地址（host/port）修改后需重启服务进程生效</p>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '18px' } as any}>
          <div className="form-grid-2">
            <div className="field">
              <label className="field-label" htmlFor="set-host">监听地址（host）</label>
              <input id="set-host" className="input mono" value={host} onChange={(e) => setHost(e.target.value)} />
              <div className="od-cluster" style={{ '--od-gap': '6px', marginTop: 8 } as any}>
                <button type="button" className="btn btn-sm btn-outline" onClick={() => setHost('127.0.0.1')}>仅本机 127.0.0.1</button>
                <button type="button" className="btn btn-sm btn-outline" onClick={() => setHost('0.0.0.0')}>对外开放 0.0.0.0</button>
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="set-port">监听端口（port）</label>
              <input id="set-port" type="number" min={1024} max={65535} className="input mono" value={port} onChange={(e) => setPort(Number(e.target.value))} />
              <span className="field-hint">
                当前进程实际监听：<code className="mono">{bootstrap.server.host}:{bootstrap.server.port}</code>（{bootstrap.server.loopback ? '仅本机回环' : '外部可访问'}）。启动参数为 --host / --port。
              </span>
            </div>
          </div>

          {(host !== bootstrap.server.host || Number(port) !== bootstrap.server.port) && (
            <div className="info-box" style={{ background: 'var(--amber-bg)', borderColor: 'var(--amber-border)', color: 'var(--amber-text)' }}>
              <strong>需重启进程生效：</strong>host/port 由命令行启动参数决定，保存按钮不会热切换监听端口。修改保存后，请用下方命令重启服务进程使 {host}:{Number(port)} 生效（在此之前客户端仍使用原端口 {bootstrap.server.port} 连接）。
              <div className="code-block mono" style={{ marginTop: 8, fontSize: 12 }}>{restartCmd}</div>
              <div style={{ marginTop: 6 }}><CopyBtn text={restartCmd} label="复制重启命令" /></div>
            </div>
          )}

          {restartNotice && (
            <div className="health-item health-warn" aria-live="polite">
              <span>{restartNotice}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRestartNotice(null)}>知道了</button>
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="set-allowed-host-input">允许的 Host 白名单（allowed_hosts，防 DNS Rebinding，即时生效）</label>
            <div className="api-chip-wrap" style={{ marginBottom: 10 }}>
              {allowedHosts.length === 0 && <span style={{ fontSize: 12, color: 'var(--text-3)' }}>白名单为空（谨慎：非本机监听时建议至少保留本机回环 Host）</span>}
              {allowedHosts.map((h, i) => (
                <span key={`${h}-${i}`} className="chip">
                  {h}
                  <button type="button" className="chip-remove" onClick={() => setAllowedHosts(allowedHosts.filter((_, idx) => idx !== i))} aria-label={`移除 ${h}`}>×</button>
                </span>
              ))}
            </div>
            <div className="od-row" style={{ '--od-gap': '8px' } as any}>
              <input
                id="set-allowed-host-input"
                className="input mono"
                placeholder="例如 example.com 或 192.168.1.10:8080（修改端口后建议同步添加新端口 Host）"
                value={hostInput}
                onChange={(e) => setHostInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addHost(); } }}
              />
              <button type="button" className="btn btn-outline" onClick={() => addHost()}>添加</button>
            </div>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">观测日志存储</h2>
            <p className="panel-sub">内置 SQLite 记录调用参数、真实分段耗时、错误码与响应预览</p>
          </div>
        </div>
        <div className="panel-body od-stack" style={{ '--od-gap': '16px' } as any}>
          <div className="form-grid-2">
            <div className="field">
              <label className="field-label" htmlFor="set-max-records">日志最大保留条数</label>
              <input id="set-max-records" type="number" min={100} max={100000} step={100} className="input mono" value={maxRecords} onChange={(e) => setMaxRecords(Number(e.target.value))} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="set-preview-kb">响应预览长度上限 (KB)</label>
              <input id="set-preview-kb" type="number" min={1} max={512} className="input mono" value={previewKb} onChange={(e) => setPreviewKb(Number(e.target.value))} />
            </div>
          </div>
          <label className="od-row" style={{ '--od-gap': '10px', cursor: 'pointer' } as any}>
            <Switch checked={recordResp} onChange={setRecordResp} label="记录响应预览" />
            <span className="od-field">
              <span style={{ fontSize: 13, fontWeight: 600 }}>记录响应内容预览</span>
              <span className="field-hint" style={{ marginTop: 0 }}>关闭后仅记录状态码、耗时与错误信息，敏感数据场景推荐关闭</span>
            </span>
          </label>
        </div>
      </section>

      <div className="editor-actions" style={{ position: 'sticky' }}>
        <div>
          <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>Token 鉴权、Host 白名单与观测参数保存后立即热生效；host/port 需重启进程生效</div>
          {savedTip && <div style={{ fontSize: 12, color: 'var(--green-text)', marginTop: 4 }}>{savedTip}</div>}
        </div>
        <div className="od-cluster" style={{ '--od-gap': '8px' } as any}>
          <button type="button" className="btn btn-outline" disabled={saving} onClick={() => { initFromBootstrap(); setRestartNotice(null); setSavedTip(null); }}>恢复已保存配置</button>
          <button type="button" className="btn btn-primary" disabled={saving || !dirty} onClick={handleSave}>
            <Icon name="check" size={14} /> {saving ? '保存中...' : '保存设置'}
          </button>
        </div>
      </div>
      {lastSaveReceipt && null}
    </div>
  );
}