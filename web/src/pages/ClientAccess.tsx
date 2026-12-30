import { useState } from 'react';
import { Icon } from '../components/Icon';
import { CopyBtn } from '../components/Primitives';
import { useConsole } from '../context/ConsoleContext';
import type { Bootstrap, Profile } from '../types';
import { durationHuman, mcpBaseUrl, timeAgo } from '../utils';

function Snippet({ profile, bootstrap }: { profile: Profile; bootstrap: Bootstrap }) {
  const [format, setFormat] = useState<'json' | 'cli'>('json');
  const [reveal, setReveal] = useState(false);
  const { auth, server } = bootstrap;
  const url = mcpBaseUrl(server.port) + (profile.id === 'default' ? '/mcp' : `/mcp/${profile.id}`);
  const token = auth.mcp_auth_enabled
    ? (reveal && auth.mcp_auth_token) || '<你的 MCP Token>'
    : '';
  const snippet = format === 'json'
    ? JSON.stringify({
        mcpServers: {
          [profile.id]: {
            type: 'http', url,
            ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
          },
        },
      }, null, 2)
    : `claude mcp add --transport http ${profile.id} ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ''}`;

  return <>
    <div className="url-bar">
      <span title={url}>{url}</span>
      <CopyBtn text={url} label="复制 URL" />
    </div>
    <div className="dash-controls">
      <div className="seg-tabs" role="group" aria-label="客户端配置格式">
        <button type="button" className="seg-tab" aria-pressed={format === 'json'} onClick={() => setFormat('json')}>JSON</button>
        <button type="button" className="seg-tab" aria-pressed={format === 'cli'} onClick={() => setFormat('cli')}>Claude Code CLI</button>
      </div>
      <CopyBtn key={format + reveal} text={snippet} label={format === 'json' ? '复制 JSON' : '复制命令'} />
    </div>
    {token && <label className="dash-note">
      {auth.mcp_auth_token && <input type="checkbox" checked={reveal} onChange={e => setReveal(e.target.checked)} />}
      {auth.mcp_auth_token ? '显示并复制真实 Token' : '请手动替换 Token 占位符'}
      {auth.mcp_auth_token && (reveal ? '（请勿分享）' : '（当前使用占位符）')}
    </label>}
    <pre className="code-block">{snippet}</pre>
  </>;
}

export function ClientAccess({ bootstrap }: { bootstrap: Bootstrap }) {
  const { setTab, setWizardOpen, setDocsOpen } = useConsole();
  const [profileId, setProfileId] = useState('');
  const profiles = bootstrap.profiles;
  const profile = profiles.find(p => p.id === profileId) ?? profiles.find(p => p.enabled) ?? profiles[0];
  const configured = bootstrap.env.has_ak_env || bootstrap.credentials.some(c => c.has_secret || c.kind === 'profile');

  return (
    <section className="panel" id="mcp-access-section">
      <div className="panel-head">
        <h2 className="panel-title">MCP 客户端接入</h2>
        <button type="button" className="dash-link" onClick={() => setDocsOpen(true)}><Icon name="book" size={15} /> 接入指南</button>
      </div>
      <div className="access-body">
        <div className="dash-controls dash-note">
          <button type="button" className="dash-link" onClick={() => setTab('credentials')}>
            <Icon name="key" size={14} />{configured ? '云凭证已配置' : '配置云凭证'}
          </button>
          <span>默认地域 {bootstrap.env.region || '未指定'}</span>
        </div>
        {profile ? <>
          <div className="dash-controls">
            <select className="select od-fill" value={profile.id} aria-label="接入配置档" onChange={e => setProfileId(e.target.value)}>
              {profiles.map(p => <option key={p.id} value={p.id}>{p.name} ({p.id}){!p.enabled && ' · 停用'}</option>)}
            </select>
            <button type="button" className="dash-link" onClick={() => setTab('profiles', { profileKey: profile.id })}>编辑配置档</button>
          </div>
          <div className="dash-note">
            <span className={profile.readonly ? 'badge badge-green' : 'badge badge-amber'}>{profile.readonly ? '只读' : '可写'}</span>
            {profile.expose_mode === 'meta' ? '检索网关' : profile.expose_mode === 'hybrid' ? '混合模式' : '平铺模式'} · Streamable HTTP
          </div>
          {profile.enabled
            ? <Snippet key={profile.id} profile={profile} bootstrap={bootstrap} />
            : <p className="dash-note">此配置档已停用，请先在编辑页启用并保存。</p>}
        </> : <button type="button" className="btn btn-primary" onClick={() => setWizardOpen(true)}>新建配置档</button>}
      </div>
    </section>
  );
}

export function Sessions({ bootstrap }: { bootstrap: Bootstrap }) {
  const { configVersion, sessions, setAuditOpen, connection } = useConsole();
  const online = sessions.filter(s => s.online);
  const synced = online.filter(s => s.status === 'synced').length;
  return (
    <section className="panel" id="online-sessions-panel">
      <div className="panel-head">
        <h2 className="panel-title">在线会话 <span className="session-count">{online.length}</span></h2>
        <button type="button" className="dash-link" onClick={() => setAuditOpen(true)}>变更记录与回滚</button>
      </div>
      <div className="panel-body">
        <div className="dash-controls dash-note">
          <span>当前配置版本 v{configVersion}</span>
          {online.length > 0 && <span>{synced}/{online.length} 已同步</span>}
        </div>
        {sessions.length === 0 && <div className="dash-empty">
          <Icon name="server" size={26} />
          {connection === 'offline' ? '暂时无法获取会话' : <>
            <strong>暂无在线客户端</strong>
            <span>客户端完成 MCP 握手后，会在这里显示连接和同步状态。</span>
          </>}
        </div>}
        {sessions.map(s => (
          <div key={s.session_key} className="session-row">
            <div>
              <strong>{s.client_name}</strong> {s.client_version} · {s.session_id_masked}
              <p className="dash-note">{bootstrap.profiles.find(p => p.id === s.profile_id)?.name || s.profile_id} · 已连接 {durationHuman(Date.now() - s.connected_at_ms)} · 最后活跃 {timeAgo(Date.now() - s.last_seen_ms)}</p>
            </div>
            {!s.online ? <span className="badge badge-slate">最近不活跃</span>
              : s.status === 'synced' ? <span className="badge badge-green">已同步 v{s.synced_version}</span>
              : <span className="badge badge-blue">等待客户端同步</span>}
          </div>
        ))}
      </div>
    </section>
  );
}
