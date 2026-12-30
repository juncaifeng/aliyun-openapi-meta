import React, { useRef, useState } from 'react';
import { api } from '../api';
import { useConsole } from '../context/ConsoleContext';
import type { CredentialInput, CredentialView } from '../types';
import { OdDialog } from '../components/Primitives';
import { Icon } from '../components/Icon';
import { formatFullTime, prettyJsonMaybe, toast } from '../utils';

interface TestState {
  running?: boolean;
  ok?: boolean;
  message?: string;
  result?: string;
  errorCode?: string | null;
  httpStatus?: number | null;
  at?: number;
}

interface TroubleshootInfo {
  title: string;
  code: string;
  steps: string[];
  suggestEdit: boolean;
}

function parseErrorCode(msg: string, explicit?: string | null): string | null {
  if (explicit) return explicit;
  const bracket = msg.match(/\[([A-Za-z][A-Za-z0-9_.-]{2,})\]/);
  if (bracket) return bracket[1];
  const known = [
    'SignatureDoesNotMatch', 'InvalidAccessKeyId.NotFound', 'InvalidAccessKeyId.Inactive', 'InvalidAccessKeyId',
    'SecurityTokenExpired', 'InvalidSecurityToken', 'InvalidSecurityToken.Expired', 'Forbidden.RAM', 'Throttling',
  ];
  for (const k of known) if (msg.includes(k)) return k;
  return null;
}

function classifyError(t: TestState): TroubleshootInfo {
  const msg = t.message || '';
  const code = parseErrorCode(msg, t.errorCode);
  const low = msg.toLowerCase();

  if (/环境变量未设置|accesskey id 或 secret 为空|未找到指定的 aliyun-cli|凭证错误|未设置/i.test(msg) && !code) {
    return {
      title: '本地凭证未配置或不完整（尚未发起云端请求）',
      code: code || 'CredentialNotConfigured',
      steps: [
        '环境变量凭证：确认服务进程启动环境中已设置 ALIBABA_CLOUD_ACCESS_KEY_ID 与 ALIBABA_CLOUD_ACCESS_KEY_SECRET（修改环境变量后需重启服务进程）。',
        'AccessKey 凭证：点击「编辑凭证」检查 AccessKey ID 与 Secret 是否均已填写且未包含多余空格。',
        'CLI 凭证：确认服务端 ~/.aliyun/config.json 中存在对应的 profile 配置节，且配置节内包含有效 AK/SK。',
      ],
      suggestEdit: true,
    };
  }

  if (code === 'SignatureDoesNotMatch' || low.includes('signaturedoesnotmatch')) {
    return {
      title: 'AccessKey Secret 不匹配（云端签名校验失败）',
      code: code || 'SignatureDoesNotMatch',
      steps: [
        '确认 AccessKey Secret 复制完整，首尾没有多余空格、换行或不可见字符。',
        '阿里云控制台的 Secret 仅在创建 AK 时完整展示一次：若已遗忘，请在 RAM 控制台新建 AccessKey，而不是尝试找回旧 Secret。',
        '核对 AccessKey ID 与 Secret 属于同一对密钥（常见的错误是把另一个账号或另一对 AK 的 Secret 粘贴了过来）。',
        '若绑定了 STS 临时 SecurityToken，确认 Token 与 AK/SK 来自同一次临时凭证签发。',
      ],
      suggestEdit: true,
    };
  }

  if (code && /InvalidAccessKeyId/i.test(code)) {
    return {
      title: 'AccessKey ID 不存在或已被禁用',
      code,
      steps: [
        '登录阿里云 RAM 控制台 → 用户 → AccessKey 列表，确认该 AccessKey ID 仍然存在且状态为「已启用」。',
        '确认没有把其他账号的 AccessKey ID 填到当前环境（企业内部多账号场景很常见）。',
        '若 AK 已被禁用（Inactive），需在控制台启用或更换新的 AccessKey。',
      ],
      suggestEdit: true,
    };
  }

  if (code && /SecurityToken|SecurityTokenExpired/i.test(code) || low.includes('securitytoken')) {
    return {
      title: 'STS 临时安全令牌（SecurityToken）无效或已过期',
      code: code || 'SecurityTokenInvalid',
      steps: [
        'STS 临时凭证通常 15 分钟至数小时内过期：请重新通过 AssumeRole 获取新的临时凭证三元组。',
        '点击「编辑凭证」同时更新 AccessKey ID、AccessKey Secret 与 SecurityToken 三个字段（只换一个会签名失败）。',
        '如需长期稳定的 MCP 服务凭证，建议改用 RAM 子账号长期 AK/SK 并遵循最小权限原则。',
      ],
      suggestEdit: true,
    };
  }

  if (code && /Throttling/i.test(code)) {
    return {
      title: 'STS 接口请求频率触发限流',
      code,
      steps: ['凭证本身有效（签名与身份校验已通过），只是短时间内测试请求过于频繁。', '等待 10–30 秒后点击「测试连接」重试即可。'],
      suggestEdit: false,
    };
  }

  if (code && /Forbidden|NoPermission|NotAuthorized/i.test(code)) {
    return {
      title: '凭证身份有效，但 RAM 权限策略拒绝访问',
      code,
      steps: [
        '能通过签名校验说明 AK/SK 本身是正确的，问题出在授权范围。',
        '前往 RAM 控制台为该用户/角色附加所需云产品的权限策略（如 AliyunECSReadOnlyAccess）。',
        '如果是跨账号角色调用，确认凭证已包含扮演角色后的 STS Token。',
      ],
      suggestEdit: true,
    };
  }

  if (low.includes('http error') || low.includes('timeout') || low.includes('timed out') || low.includes('dns') || low.includes('connect') || low.includes('network')) {
    return {
      title: '网络连接失败或请求超时（与密钥内容无关）',
      code: code || `NETWORK_${t.httpStatus || 'TIMEOUT'}`,
      steps: [
        '检查服务器出口网络与防火墙安全组：需允许出站 TCP 443 访问 sts.aliyuncs.com（或对应区域 STS 端点）。',
        '若部署在容器 / 内网隔离环境，确认是否需要配置 HTTPS_PROXY 代理或阿里云 VPC 内网 Endpoint。',
        '检查服务器系统时间是否准确（与标准时间偏差超过 15 分钟会导致签名时间戳异常）。',
        '网络恢复后直接点击下方「测试连接」重试，无需修改 AccessKey。',
      ],
      suggestEdit: false,
    };
  }

  return {
    title: '凭证验证未通过',
    code: code || (t.httpStatus ? `HTTP_${t.httpStatus}` : 'UNKNOWN_ERROR'),
    steps: [
      '查看下方服务端返回的原始错误详情，确认错误码与提示信息。',
      '核对凭证类型是否选择正确（AccessKey / CLI 凭证 / 环境变量）。',
      '修改后再次点击「测试连接」验证；如持续失败请检查 RAM 控制台 AK 状态。',
    ],
    suggestEdit: true,
  };
}

export function CredentialsPage() {
  const { bootstrap, refreshBootstrap, setTab, openConfirm } = useConsole();
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const testBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // 编辑弹窗状态
  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [fId, setFId] = useState('');
  const [fName, setFName] = useState('');
  const [fKind, setFKind] = useState<'env' | 'ak_sk' | 'profile'>('ak_sk');
  const [fAk, setFAk] = useState('');
  const [fSk, setFSk] = useState('');
  const [fToken, setFToken] = useState('');
  const [fProfileName, setFProfileName] = useState('');
  const [fErr, setFErr] = useState<string | null>(null);
  const [fSaving, setFSaving] = useState(false);
  const [fTestMsg, setFTestMsg] = useState<string | null>(null);

  if (!bootstrap) return null;

  const usersOf = (c: CredentialView) => bootstrap.profiles.filter((p) => {
    const cid = p.credential_id || '';
    if (cid) return cid === c.id;
    return c.id === 'env-default' || c.kind === 'env';
  });

  const openNew = () => {
    setEditingId(null);
    setFId('');
    setFName('');
    setFKind('ak_sk');
    setFAk(''); setFSk(''); setFToken(''); setFProfileName('');
    setFErr(null); setFTestMsg(null);
    setEditOpen(true);
  };

  const openEdit = (c: CredentialView) => {
    setEditingId(c.id);
    setFId(c.id);
    setFName(c.name);
    setFKind(c.kind);
    setFAk('');
    setFSk('');
    setFToken('');
    setFProfileName(c.profile_name || '');
    setFErr(null); setFTestMsg(null);
    setEditOpen(true);
  };

  const buildInput = (): CredentialInput => ({
    id: fId.trim(),
    name: fName.trim(),
    kind: fKind,
    access_key_id: fKind === 'ak_sk' ? (fAk.trim() || null) : null,
    access_key_secret: fKind === 'ak_sk' ? (fSk.trim() || null) : null,
    security_token: fKind === 'ak_sk' ? (fToken.trim() || null) : null,
    profile_name: fKind === 'profile' ? (fProfileName.trim() || null) : null,
  });

  const saveCred = async () => {
    setFErr(null);
    if (!fName.trim()) { setFErr('请填写凭证名称'); return; }
    if (!editingId) {
      if (!/^[a-zA-Z0-9_-]+$/.test(fId.trim())) { setFErr("凭证 ID 只能包含字母、数字、短横线 '-' 和下划线 '_'"); return; }
      if (bootstrap.credentials.some((c) => c.id === fId.trim())) { setFErr('凭证 ID 已存在'); return; }
      if (fKind === 'ak_sk' && (!fAk.trim() || !fSk.trim())) { setFErr('新增 AccessKey 凭证必须填写 AccessKey ID 和 Secret'); return; }
    }
    setFSaving(true);
    try {
      const payload = buildInput();
      if (editingId) await api.updateCredential(editingId, payload);
      else await api.createCredential(payload);
      await refreshBootstrap();
      setEditOpen(false);
      toast(editingId ? '凭证已更新并保存到服务端' : '凭证已创建');
    } catch (e: any) {
      setFErr(e.message || '保存凭证失败');
    } finally {
      setFSaving(false);
    }
  };

  const runTest = async (c: CredentialView) => {
    setTests((prev) => ({ ...prev, [c.id]: { running: true } }));
    try {
      const r = await api.testCredential({ credential_id: c.id });
      setTests((prev) => ({ ...prev, [c.id]: { ok: r.ok, message: r.message, result: r.result, errorCode: r.error_code, httpStatus: r.http_status, at: Date.now() } }));
      if (r.ok) await refreshBootstrap();
    } catch (e: any) {
      setTests((prev) => ({ ...prev, [c.id]: { ok: false, message: e.message, at: Date.now() } }));
    } finally {
      // 测试结束后焦点归还该卡的「测试连接」按钮
      setTimeout(() => { testBtnRefs.current[c.id]?.focus(); }, 30);
    }
  };

  const handleDelete = (c: CredentialView) => {
    const users = usersOf(c);
    openConfirm({
      title: `确认删除凭证「${c.name}」？`,
      body: users.length > 0
        ? `当前有 ${users.length} 个配置档引用该凭证（${users.map((u) => u.name).join('、')}）。删除后，服务端会把这些配置档的绑定凭证自动回退为环境变量凭证（env-default，读取 ALIBABA_CLOUD_ACCESS_KEY_ID / SECRET）。请确保环境变量凭证可用，否则相关配置档调用云接口会报凭证错误。`
        : '当前没有配置档绑定此凭证。删除操作立即生效且不可撤销（密钥未在界面展示，删除后需重新输入才能找回）。',
      danger: true,
      okText: '确认删除凭证',
      onOk: async () => {
        try {
          await api.deleteCredential(c.id);
          await refreshBootstrap();
          toast(users.length > 0 ? `凭证已删除，${users.length} 个引用配置档已回退到环境变量凭证` : '凭证已删除');
        } catch (e: any) {
          toast(e.message || '删除失败', 'error');
        }
      },
    });
  };

  const kindBadge = (c: CredentialView) => {
    if (c.kind === 'ak_sk') return <span className="badge badge-blue">AccessKey</span>;
    if (c.kind === 'profile') return <span className="badge badge-slate">CLI 凭证</span>;
    return <span className="badge badge-slate">环境变量</span>;
  };

  return (
    <div className="page-stack">
      <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
        <div>
          <h2 className="section-title">云凭证来源</h2>
          <p className="section-desc">多套命名凭证（AK/SK、CLI 凭证配置节、环境变量）可分别绑定到不同配置档；密钥只保存在服务端，界面与日志中永不回显明文。</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openNew}>
          <Icon name="plus" size={14} /> 新增凭证
        </button>
      </div>

      <div className="info-box">
        <strong>概念区分：</strong>「CLI 凭证」指服务端 <code className="mono">~/.aliyun/config.json</code> 里的 profile 配置节（密钥来源），与「配置档」（MCP 工具白名单与策略）不是同一概念。
        <span style={{ display: 'block', marginTop: 4, color: 'var(--text-3)' }}>
          测试连接通过真实调用 STS <code className="mono">GetCallerIdentity</code> 验证身份，失败时按云端返回的真实 Error Code 给出排障建议。
        </span>
      </div>

      <div className="cred-grid">
        {bootstrap.credentials.map((c) => {
          const users = usersOf(c);
          const t = tests[c.id];
          const trou = t && !t.running && t.ok === false ? classifyError(t) : null;
          return (
            <article key={c.id} className="panel cred-card">
              <div className="od-row" style={{ justifyContent: 'space-between' } as any}>
                <strong style={{ fontSize: 14 }}>{c.name}</strong>
                <div className="od-cluster" style={{ '--od-gap': '4px' } as any}>
                  {c.id === 'env-default' && <span className="badge badge-amber">内置默认</span>}
                  {kindBadge(c)}
                </div>
              </div>

              <div className="od-field">
                <span className="kv-k">
                  {c.kind === 'ak_sk' ? 'AccessKey ID（已脱敏）' : c.kind === 'profile' ? 'CLI 凭证配置节名称' : '环境变量键名'}
                </span>
                <div className="code-block mono" style={{ padding: '8px 10px', fontSize: 12, maxHeight: 'none' }}>
                  {c.kind === 'ak_sk' ? (c.masked_ak || '未设置') : c.kind === 'profile' ? (c.profile_name || 'default') : 'ALIBABA_CLOUD_ACCESS_KEY_ID'}
                </div>
              </div>

              <div className="od-cluster" style={{ '--od-gap': '6px' } as any}>
                {c.kind === 'env' ? (
                  bootstrap.env.has_ak_env ? <span className="badge badge-green">环境变量已注入</span> : <span className="badge badge-amber">环境变量未检测到</span>
                ) : c.has_secret ? (
                  <span className="badge badge-green">Secret 已保存</span>
                ) : (
                  <span className="badge badge-amber">未设置 Secret</span>
                )}
                {c.has_security_token && <span className="badge badge-blue">含 STS Token</span>}
                <span style={{ fontSize: 12, color: 'var(--text-3)' }}>被 {users.length} 个配置档使用</span>
              </div>

              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                最近验证通过：{c.last_verified_at_ms ? formatFullTime(c.last_verified_at_ms) : '尚未验证'}
              </div>

              {users.length > 0 && (
                <div className="od-cluster" style={{ '--od-gap': '5px', flexWrap: 'wrap' } as any}>
                  {users.map((p) => (
                    <button key={p.id} type="button" className="btn btn-sm btn-outline" style={{ fontSize: 11.5, height: 26 }} onClick={() => setTab('profiles', { profileKey: p.id })}>
                      {p.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="od-stack" style={{ '--od-gap': '8px', marginTop: 'auto', paddingTop: 4 } as any}>
                <div className="od-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' } as any}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>真实调用 STS 身份验证</span>
                  <button
                    type="button"
                    ref={(el) => { testBtnRefs.current[c.id] = el; }}
                    className="btn btn-sm btn-soft"
                    disabled={!!t?.running}
                    onClick={() => runTest(c)}
                  >
                    <Icon name="zap" size={13} /> {t?.running ? '验证中...' : '测试连接'}
                  </button>
                </div>

                {t && !t.running && t.ok === true && (
                  <div className="od-stack" style={{ '--od-gap': '4px' } as any} aria-live="polite">
                    <div className="info-box" style={{ background: 'var(--green-bg)', borderColor: 'var(--green-border)', color: 'var(--green-text)', fontSize: 12, padding: '8px 10px' }}>
                      ✓ 验证通过：{t.message || '凭证有效'}（身份已确认）
                    </div>
                    {t.result && (
                      <pre className="code-block mono" style={{ fontSize: 11, maxHeight: 130, overflow: 'auto', margin: 0 }}>{prettyJsonMaybe(t.result)}</pre>
                    )}
                  </div>
                )}

                {trou && (
                  <div
                    className="panel"
                    style={{ background: 'var(--red-bg)', borderColor: 'var(--red-border)', padding: '10px 12px' }}
                    aria-live="polite"
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--red-text)', marginBottom: 4 }}>{trou.title}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--red-text)', opacity: 0.85, marginBottom: 6 }}>Error Code: {trou.code}{t?.httpStatus ? ` · HTTP ${t.httpStatus}` : ''}</div>
                    <ol style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
                      {trou.steps.map((s, i) => <li key={i}>{s}</li>)}
                    </ol>
                    {t?.message && (
                      <details style={{ marginTop: 6 }}>
                        <summary style={{ fontSize: 11, cursor: 'pointer', color: 'var(--text-3)' }}>原始报错信息</summary>
                        <pre className="code-block mono" style={{ fontSize: 10.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: 4, maxHeight: 100, overflow: 'auto' }}>{t.message}</pre>
                      </details>
                    )}
                    {trou.suggestEdit && c.kind !== 'env' && (
                      <div style={{ marginTop: 8 }}>
                        <button type="button" className="btn btn-sm btn-outline" style={{ background: 'var(--surface)' }} onClick={() => openEdit(c)}>
                          前往修改凭证
                        </button>
                      </div>
                    )}
                    {c.kind === 'env' && (
                      <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text-2)' }}>
                        该凭证读取进程环境变量，请在服务器/容器中更新 <code className="mono">ALIBABA_CLOUD_ACCESS_KEY_ID</code> 与 <code className="mono">SECRET</code> 并重启服务进程后重测。
                      </div>
                    )}
                  </div>
                )}

                <div className="od-cluster" style={{ '--od-gap': '8px', marginTop: 2 } as any}>
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => openEdit(c)}>编辑凭证</button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ color: 'var(--red-text)', marginLeft: 'auto' }}
                    disabled={c.id === 'env-default'}
                    title={c.id === 'env-default' ? '内置默认环境变量凭证不可删除' : undefined}
                    onClick={() => handleDelete(c)}
                    aria-label={`删除凭证 ${c.name}`}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <OdDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={editingId ? `编辑凭证 · ${fName || editingId}` : '新增云凭证'}
        subtitle="密钥仅提交到服务端保存；编辑已有凭证时 Secret 输入框默认留空，留空表示保持原密钥不变"
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => setEditOpen(false)}>取消</button>
            <button type="button" className="btn btn-primary" disabled={fSaving} onClick={saveCred}>{fSaving ? '保存中...' : '保存凭证'}</button>
          </>
        }
      >
        <div className="od-stack" style={{ '--od-gap': '14px' } as any}>
          {fErr && <div className="info-box" style={{ background: 'var(--red-bg)', borderColor: 'var(--red-border)', color: 'var(--red-text)' }}>{fErr}</div>}
          {fTestMsg && <div className="info-box">{fTestMsg}</div>}

          <div className="form-grid-2">
            <div className="field">
              <label className="field-label">凭证名称 *</label>
              <input className="input" value={fName} onChange={(e) => setFName(e.target.value)} placeholder="如 生产主账号只读 AK" maxLength={40} />
            </div>
            <div className="field">
              <label className="field-label">凭证 ID *</label>
              <input className="input mono" value={fId} disabled={!!editingId} onChange={(e) => setFId(e.target.value)} placeholder="如 prod-readonly" />
            </div>
          </div>

          <div className="field">
            <label className="field-label">凭证类型</label>
            <select
              className="select"
              value={fKind}
              disabled={!!editingId}
              onChange={(e) => { setFKind(e.target.value as any); setFErr(null); }}
            >
              <option value="ak_sk">AccessKey（ID + Secret，可含 STS Token）</option>
              <option value="profile">CLI 凭证（读取服务端 ~/.aliyun/config.json 配置节）</option>
              <option value="env">环境变量（读取服务进程环境变量）</option>
            </select>
            {editingId && <div className="field-hint">已创建凭证的类型不可切换，如需其它类型请新建凭证。</div>}
          </div>

          {fKind === 'ak_sk' && (
            <>
              <div className="form-grid-2">
                <div className="field">
                  <label className="field-label">AccessKey ID {editingId ? '' : '*'}</label>
                  <input className="input mono" value={fAk} onChange={(e) => setFAk(e.target.value)} autoComplete="off" placeholder={editingId ? '留空保持原 AK 不变' : 'LTAI...'} />
                </div>
                <div className="field">
                  <label className="field-label">AccessKey Secret {editingId ? '' : '*'}</label>
                  <input
                    type="password"
                    className="input mono"
                    value={fSk}
                    onChange={(e) => setFSk(e.target.value)}
                    autoComplete="new-password"
                    placeholder={editingId ? '留空保持原 Secret 不变（不预填）' : '输入 AccessKey Secret'}
                  />
                </div>
              </div>
              <div className="field">
                <label className="field-label">SecurityToken（STS 临时令牌，可选）</label>
                <input type="password" className="input mono" value={fToken} onChange={(e) => setFToken(e.target.value)} autoComplete="new-password" placeholder={editingId ? '留空保持原 Token 不变' : '长期 AK 请留空'} />
              </div>
            </>
          )}

          {fKind === 'profile' && (
            <div className="field">
              <label className="field-label">CLI 凭证 profile 名称</label>
              <input className="input mono" value={fProfileName} onChange={(e) => setFProfileName(e.target.value)} placeholder="如 default（对应 aliyun configure 配置的 profile）" />
              <div className="field-hint">服务端读取 ~/.aliyun/config.json 中该 profile 节下的 AK/SK，需提前在服务器上执行过 aliyun configure。</div>
            </div>
          )}

          {fKind === 'env' && (
            <div className="info-box">
              环境变量凭证直接读取服务进程启动时注入的 <code className="mono">ALIBABA_CLOUD_ACCESS_KEY_ID</code>、<code className="mono">ALIBABA_CLOUD_ACCESS_KEY_SECRET</code>（及可选 <code className="mono">ALIBABA_CLOUD_SECURITY_TOKEN</code>），此处无需也不保存任何密钥。
            </div>
          )}
        </div>
      </OdDialog>
    </div>
  );
}