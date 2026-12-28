import { useState } from 'react';
import { KeyRound, Plus, Trash2, ShieldCheck, Pencil, Play, Loader2 } from 'lucide-react';
import { api } from '../api';
import type { Bootstrap, CredentialInput, CredentialView } from '../types';
import { Badge, Modal } from '../components/ui';
import { toast } from '../utils';
import { prettyJsonMaybe } from '../utils';

export function CredentialsPage({
  bootstrap,
  onRefresh,
}: {
  bootstrap: Bootstrap;
  onRefresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<CredentialInput | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string; result?: string }>>({});
  const [testingForm, setTestingForm] = useState(false);
  const [formTestResult, setFormTestResult] = useState<{ ok: boolean; message: string; result?: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const openNew = () => {
    setIsNew(true);
    setFormTestResult(null);
    setEditing({
      id: '',
      name: '',
      kind: 'ak_sk',
      access_key_id: '',
      access_key_secret: '',
      security_token: '',
      profile_name: 'default',
    });
  };

  const openEdit = (c: CredentialView) => {
    setIsNew(false);
    setFormTestResult(null);
    setEditing({
      id: c.id,
      name: c.name,
      kind: c.kind,
      access_key_id: c.kind === 'ak_sk' ? '' : undefined,
      access_key_secret: '',
      security_token: '',
      profile_name: c.profile_name || 'default',
    });
  };

  const save = async () => {
    if (!editing) return;
    if (!editing.id.trim() || !editing.name.trim()) {
      toast('请填写凭证 ID 和名称', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload: CredentialInput = { ...editing };
      if (!payload.access_key_id) payload.access_key_id = null;
      if (!payload.access_key_secret) payload.access_key_secret = null;
      if (!payload.security_token) payload.security_token = null;
      if (isNew) await api.createCredential(payload);
      else await api.updateCredential(editing.id, payload);
      toast('凭证已保存');
      setEditing(null);
      await onRefresh();
    } catch (e: any) {
      toast(e.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const testExisting = async (c: CredentialView) => {
    setTestingId(c.id);
    try {
      const r = await api.testCredential({ credential_id: c.id });
      setTestResults((prev) => ({ ...prev, [c.id]: r }));
    } catch (e: any) {
      setTestResults((prev) => ({ ...prev, [c.id]: { ok: false, message: e.message } }));
    } finally {
      setTestingId(null);
    }
  };

  const testForm = async () => {
    if (!editing) return;
    setTestingForm(true);
    try {
      const payload = { ...editing, access_key_id: editing.access_key_id || null, access_key_secret: editing.access_key_secret || null, security_token: editing.security_token || null };
      const r = await api.testCredential({ credential: payload });
      setFormTestResult(r);
    } catch (e: any) {
      setFormTestResult({ ok: false, message: e.message });
    } finally {
      setTestingForm(false);
    }
  };

  const remove = async (c: CredentialView) => {
    if (!confirm(`确定删除凭证「${c.name}」吗？引用它的配置档会回落到环境变量凭证。`)) return;
    try {
      await api.deleteCredential(c.id);
      toast('已删除凭证');
      await onRefresh();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const kindLabel = (k: string) => (k === 'env' ? '环境变量' : k === 'ak_sk' ? 'AccessKey' : 'aliyun-cli Profile');

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-slate-900">阿里云凭证管理</h3>
          <p className="text-xs text-slate-500 mt-1">凭证保存在服务端本地配置文件 (data/config.json) 中；Secret 永远不会以明文返回给浏览器，调用日志中的敏感字段也会自动脱敏。</p>
        </div>
        <button onClick={openNew} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 text-sm font-medium">
          <Plus className="w-4 h-4" /> 添加凭证
        </button>
      </div>

      <div className="bg-sky-50 border border-sky-100 rounded-xl p-4 text-xs text-sky-800 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0 text-sky-600" />
        <div>
          当前环境变量凭证（<code className="font-mono">ALIBABA_CLOUD_ACCESS_KEY_ID</code> / <code className="font-mono">ALIBABA_CLOUD_ACCESS_KEY_SECRET</code>）：
          <span className="font-semibold ml-1">{bootstrap.env.has_ak_env ? '已检测到' : '未设置'}</span>。
          生产部署推荐通过环境变量或容器 Secret 挂载凭证，也可以在这里为不同配置档指定不同账号的 AK。
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {bootstrap.credentials.map((c) => {
          const tr = testResults[c.id];
          return (
            <div key={c.id} className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 font-semibold text-slate-800 text-sm">
                    <KeyRound className="w-4 h-4 text-slate-400" /> {c.name}
                  </div>
                  <Badge tone={c.kind === 'env' ? 'blue' : c.kind === 'ak_sk' ? 'indigo' : 'slate'}>{kindLabel(c.kind)}</Badge>
                </div>
                <div className="text-xs text-slate-500 space-y-1 mt-3">
                  {c.kind === 'ak_sk' && (
                    <>
                      <div>AccessKey ID：<span className="font-mono text-slate-700">{c.masked_ak || '(未设置)'}</span></div>
                      <div>AccessKey Secret：{c.has_secret ? <span className="text-emerald-600">已保存 (******)</span> : <span className="text-amber-600">未设置</span>}</div>
                      {c.has_security_token && <div className="text-xs text-slate-400">包含 STS SecurityToken</div>}
                    </>
                  )}
                  {c.kind === 'env' && <div>读取运行 aliyun-server 进程的环境变量</div>}
                  {c.kind === 'profile' && <div>读取 ~/.aliyun/config.json 中 profile：<span className="font-mono text-slate-700">{c.profile_name || 'default'}</span></div>}
                </div>
              </div>

              {tr && (
                <div className={`mt-3 rounded-lg p-2.5 text-xs ${tr.ok ? 'bg-emerald-50 text-emerald-800 border border-emerald-100' : 'bg-rose-50 text-rose-700 border border-rose-100'}`}>
                  <div className="font-medium">{tr.ok ? '✓ ' : '✕ '}{tr.message}</div>
                  {tr.result && <pre className="mt-1.5 text-[11px] overflow-x-auto whitespace-pre-wrap max-h-28 font-mono">{tr.result.slice(0, 400)}</pre>}
                </div>
              )}

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                <button
                  onClick={() => testExisting(c)}
                  disabled={testingId === c.id}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50"
                >
                  {testingId === c.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  测试连接
                </button>
                <div className="flex items-center gap-3">
                  {c.kind !== 'env' && (
                    <button onClick={() => openEdit(c)} className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1">
                      <Pencil className="w-3.5 h-3.5" /> 编辑
                    </button>
                  )}
                  {c.id !== 'env-default' && (
                    <button onClick={() => remove(c)} className="text-xs text-rose-500 hover:text-rose-700 inline-flex items-center gap-1">
                      <Trash2 className="w-3.5 h-3.5" /> 删除
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Modal open={!!editing} title={isNew ? '添加凭证' : `编辑凭证 (${editing?.name})`} onClose={() => setEditing(null)}>
        {editing && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">凭证 ID（唯一标识）</label>
                <input disabled={!isNew} value={editing.id} onChange={(e) => setEditing({ ...editing, id: e.target.value })} placeholder="如 main-account" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-100" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">显示名称</label>
                <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="如 主账号只读 AK" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">凭证类型</label>
              <select value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value as any })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="ak_sk">AccessKey ID / Secret（推荐）</option>
                <option value="env">环境变量</option>
                <option value="profile">读取本机 ~/.aliyun/config.json profile</option>
              </select>
            </div>

            {editing.kind === 'ak_sk' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    AccessKey ID { !isNew && '(留空保留原 AK)' }
                  </label>
                  <input type="text" value={editing.access_key_id || ''} onChange={(e) => setEditing({ ...editing, access_key_id: e.target.value })} placeholder={isNew ? 'LTAI...' : '不修改请留空'} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
                  {!isNew && <p className="text-[11px] text-slate-400 mt-1">出于安全考虑，页面不回显已保存的 AK/SK；需要修改哪一项就填入新值，留空项自动保留原值。</p>}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">AccessKey Secret { !isNew && '(留空保留原 Secret)'}</label>
                  <input type="password" value={editing.access_key_secret || ''} onChange={(e) => setEditing({ ...editing, access_key_secret: e.target.value })} placeholder={isNew ? '输入 AccessKey Secret' : '不修改请留空'} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">STS SecurityToken（可选，临时凭证时填写）</label>
                  <input type="password" value={editing.security_token || ''} onChange={(e) => setEditing({ ...editing, security_token: e.target.value })} placeholder="可选，留空保留原值" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
                </div>
              </>
            )}
            {editing.kind === 'profile' && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Profile 名称</label>
                <input value={editing.profile_name || ''} onChange={(e) => setEditing({ ...editing, profile_name: e.target.value })} placeholder="default" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
              </div>
            )}

            {formTestResult && (
              <div className={`rounded-lg p-3 text-xs ${formTestResult.ok ? 'bg-emerald-50 text-emerald-800 border border-emerald-100' : 'bg-rose-50 text-rose-700 border border-rose-100'}`}>
                <div className="font-medium">{formTestResult.ok ? '✓ ' : '✕ '}{formTestResult.message}</div>
                {formTestResult.result && <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px]">{prettyJsonMaybe(formTestResult.result)}</pre>}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button onClick={testForm} disabled={testingForm} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
                {testingForm && <Loader2 className="w-3.5 h-3.5 animate-spin" />} 测试这组凭证
              </button>
              <div className="flex gap-2">
                <button onClick={() => setEditing(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600">取消</button>
                <button onClick={save} disabled={saving} className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                  {saving ? '保存中...' : '保存'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}