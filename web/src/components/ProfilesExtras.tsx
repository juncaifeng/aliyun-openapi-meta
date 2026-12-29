import { useEffect, useState } from 'react';
import { Search, Plus, Play, Upload, Loader2, CheckCircle2, AlertCircle, Terminal } from 'lucide-react';
import { api } from '../api';
import type { GenericAuth, GlobalSearchItem, ProductRule } from '../types';
import { Badge, Modal } from './ui';
import { prettyJsonMaybe, toast } from '../utils';

export function QuickDebugModal({
  open,
  product: initProduct,
  apiName: initApi,
  onClose,
}: {
  open: boolean;
  product: string;
  apiName: string;
  onClose: () => void;
}) {
  const [product, setProduct] = useState(initProduct);
  const [apiName, setApiName] = useState(initApi);
  const [region, setRegion] = useState('');
  const [paramsText, setParamsText] = useState('{}');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);

  useEffect(() => {
    if (open) {
      setProduct(initProduct);
      setApiName(initApi);
      setParamsText('{}');
      setResult(null);
      setOk(null);
    }
  }, [open, initProduct, initApi]);

  const run = async () => {
    let params: Record<string, unknown>;
    try { params = JSON.parse(paramsText || '{}'); } catch (e: any) { toast('参数 JSON 格式错误: ' + e.message, 'error'); return; }
    setRunning(true);
    try {
      const r = await api.debugInvoke({ product, api: apiName, params, region: region || undefined });
      setOk(r.ok);
      setResult(r.ok ? prettyJsonMaybe(r.result) : r.message || '调用失败');
    } catch (e: any) {
      setOk(false);
      setResult(e.message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal open={open} title={`在线调试 · ${initProduct} / ${initApi}`} onClose={onClose}>
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          <input value={product} onChange={(e) => setProduct(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono" placeholder="产品标识" />
          <input value={apiName} onChange={(e) => setApiName(e.target.value)} className="col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono" placeholder="API 名" />
        </div>
        <div className="flex items-center gap-2">
          <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="地域（阿里云接口填，如 cn-hangzhou）" className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
          <button onClick={run} disabled={running} className="inline-flex items-center gap-1 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} 执行调用
          </button>
        </div>
        <textarea value={paramsText} onChange={(e) => setParamsText(e.target.value)} rows={5} className="w-full rounded-lg border border-slate-300 p-2.5 font-mono text-xs" />
        {result && (
          <div>
            <div className={`text-xs font-medium mb-1 ${ok ? 'text-emerald-600' : 'text-rose-600'}`}>{ok ? '✓ 调用成功' : '✕ 调用失败'}</div>
            <pre className="json-block max-h-64">{result}</pre>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function GlobalSearchModal({
  open,
  onClose,
  onAddRule,
}: {
  open: boolean;
  onClose: () => void;
  onAddRule: (item: GlobalSearchItem) => void;
}) {
  const [q, setQ] = useState('');
  const [prod, setProd] = useState('');
  const [items, setItems] = useState<GlobalSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [addedKeys, setAddedKeys] = useState<Set<string>>(new Set());
  const [debugTarget, setDebugTarget] = useState<{ product: string; api: string } | null>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setProd('');
      setItems([]);
      setTotal(0);
      setAddedKeys(new Set());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!q.trim() && !prod.trim()) {
      setItems([]);
      setTotal(0);
      return;
    }
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.globalSearch(q.trim(), prod.trim() || undefined, 30);
        setItems(r.items);
        setTotal(r.total);
      } catch (e: any) {
        toast(e.message, 'error');
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => clearTimeout(t);
  }, [q, prod, open]);

  return (
    <Modal open={open} wide title="跨产品全局搜索接口" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="输入中文描述或 API 名，如「安全组」「实例 详情」「DescribeInstances」「知识库检索」..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-hidden focus:ring-2 focus:ring-blue-500/30"
            />
          </div>
          <input value={prod} onChange={(e) => setProd(e.target.value)} placeholder="限定产品 (可选, 如 ecs)" className="w-44 rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono" />
        </div>
        <div className="text-xs text-slate-500 flex items-center justify-between">
          <span>{loading ? '搜索中...' : q || prod ? `找到 ${total} 个匹配接口（显示前 ${items.length} 个）` : '输入关键词即可跨全部产品与自定义元数据目录搜索'}</span>
          <span className="text-slate-400">加入白名单后需点底部「保存并热生效」</span>
        </div>

        <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
          {items.length === 0 && !loading && (
            <div className="py-12 text-center text-xs text-slate-400">输入关键词开始全局搜索</div>
          )}
          {items.map((it) => {
            const added = addedKeys.has(it.tool_key);
            return (
              <div key={it.tool_key} className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Badge tone="blue">{it.product}</Badge>
                    <span className="font-mono text-xs font-semibold text-slate-800">{it.action}</span>
                    <Badge tone={it.readonly ? 'green' : 'amber'}>{it.readonly ? '查询/只读' : '写/其他'}</Badge>
                    {it.importance_score > 0 && <span className="text-[10px] text-slate-400">重要度 {it.importance_score.toFixed(2)}</span>}
                  </div>
                  <div className="text-xs text-slate-500 mt-1 line-clamp-1" title={it.description_zh}>{it.description_zh || '-'}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => setDebugTarget({ product: it.product, api: it.action })}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-white"
                  >
                    <Terminal className="w-3 h-3" /> 试调
                  </button>
                  <button
                    onClick={() => {
                      onAddRule(it);
                      setAddedKeys((prev) => new Set(prev).add(it.tool_key));
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${added ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-blue-600 text-white hover:bg-blue-700'}`}
                  >
                    {added ? <CheckCircle2 className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                    {added ? '已加入' : '加入白名单'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {debugTarget && (
        <QuickDebugModal open={!!debugTarget} product={debugTarget.product} apiName={debugTarget.api} onClose={() => setDebugTarget(null)} />
      )}
    </Modal>
  );
}

export function OpenApiImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (rule: ProductRule, importedCount: number) => void;
}) {
  const [doc, setDoc] = useState('');
  const [productKey, setProductKey] = useState('');
  const [version, setVersion] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authKind, setAuthKind] = useState('none');
  const [token, setToken] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [headerName, setHeaderName] = useState('X-API-Key');
  const [queryName, setQueryName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [importing, setImporting] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);

  const sampleDoc = JSON.stringify({
    openapi: '3.0.0',
    info: { title: '示例内部服务', version: '1.0.0' },
    servers: [{ url: 'http://localhost:9999' }],
    paths: {
      '/api/items': {
        get: { operationId: 'ListItems', summary: '查询条目列表', parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer' } }], responses: { '200': { description: 'ok' } } },
        post: {
          operationId: 'CreateItem', summary: '创建条目',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, count: { type: 'integer' } } } } } },
          responses: { '200': { description: 'ok' } },
        },
      },
    },
  }, null, 2);

  const handleFile = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    setDoc(text);
    if (!productKey) {
      const stem = f.name.replace(/\.(json|yaml|yml)$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      setProductKey(stem);
    }
  };

  const doImport = async () => {
    if (!doc.trim() || !productKey.trim()) {
      toast('请提供 OpenAPI 文档内容与产品标识', 'error');
      return;
    }
    let auth: GenericAuth | null = null;
    if (authKind !== 'none') {
      auth = {
        kind: authKind,
        token: authKind === 'bearer' ? token || null : null,
        api_key: authKind === 'api_key' ? apiKey || null : null,
        header_name: authKind === 'api_key' && headerName ? headerName : null,
        query_name: authKind === 'api_key' && queryName ? queryName : null,
        username: authKind === 'basic' ? username || null : null,
        password: authKind === 'basic' ? password || null : null,
      };
    }
    setImporting(true);
    try {
      const r = await api.importOpenApi({
        document: doc,
        product_key: productKey.trim(),
        version: version.trim() || undefined,
        base_url: baseUrl.trim() || undefined,
        auth,
      });
      setWarnings(r.warnings || []);
      toast(`成功导入 ${r.imported_count} 个接口并已写入元数据目录`);
      onImported(r.rule, r.imported_count);
      onClose();
    } catch (e: any) {
      toast(e.message || '导入失败', 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal open={open} wide title="导入 OpenAPI 3.0 文档（第三方 / 内部 REST 接口）" onClose={onClose}>
      <div className="space-y-4">
        <div className="bg-sky-50 border border-sky-100 rounded-lg p-3 text-xs text-sky-800 leading-relaxed">
          支持粘贴或上传 OpenAPI JSON / YAML 文档。系统会将 paths 与 requestBody 参数转换为本地 canonical 元数据（存放在 canonical/&lt;产品标识&gt;/&lt;版本&gt;/），并使用你指定的 <b>base_url</b> 与<b>鉴权方式</b>发起真实请求（非阿里云接口不会附带阿里云签名）。
        </div>

        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:bg-slate-50">
            <Upload className="w-3.5 h-3.5" /> 选择 JSON / YAML 文件
            <input type="file" accept=".json,.yaml,.yml" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
          </label>
          <button onClick={() => { setDoc(sampleDoc); if (!productKey) setProductKey('demo-service'); }} className="text-xs text-blue-600 hover:underline">
            填入示例文档片段
          </button>
          <span className="text-xs text-slate-400 ml-auto">文档长度：{doc.length} 字符</span>
        </div>

        <textarea
          value={doc}
          onChange={(e) => setDoc(e.target.value)}
          rows={8}
          placeholder='在此粘贴 OpenAPI 3.0 JSON 或 YAML 原文...'
          className="w-full rounded-lg border border-slate-300 p-2.5 font-mono text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500/30"
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">产品标识 product_key *</label>
            <input value={productKey} onChange={(e) => setProductKey(e.target.value)} placeholder="如 my-internal-api" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">版本（可选，默认取 info.version）</label>
            <input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.0.0" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">base_url 覆盖（可选）</label>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="默认取 servers[0].url" className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono" />
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-3">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-700">鉴权方式（固定由服务端保存，不暴露给模型）</span>
            <select value={authKind} onChange={(e) => setAuthKind(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs">
              <option value="none">无鉴权 (none)</option>
              <option value="bearer">Bearer Token</option>
              <option value="api_key">API Key (Header / Query)</option>
              <option value="basic">Basic Auth</option>
            </select>
          </div>
          {authKind === 'bearer' && (
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="输入 Bearer Token" className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs font-mono" />
          )}
          {authKind === 'api_key' && (
            <div className="grid grid-cols-3 gap-2">
              <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" placeholder="API Key 值" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
              <input value={headerName} onChange={(e) => setHeaderName(e.target.value)} placeholder="Header 名 (默认 X-API-Key)" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
              <input value={queryName} onChange={(e) => setQueryName(e.target.value)} placeholder="Query 参数名 (填了则放 query)" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
            </div>
          )}
          {authKind === 'basic' && (
            <div className="grid grid-cols-2 gap-2">
              <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="用户名" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="密码" className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
            </div>
          )}
          <p className="text-[11px] text-slate-500">安全说明：base_url 与鉴权密钥由管理员在此固定配置，模型只能调用白名单内接口并传入业务参数，无法自行修改目标服务器地址（防 SSRF）。</p>
        </div>

        {warnings.length > 0 && (
          <div className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800 space-y-1">
            {warnings.map((w, i) => <div key={i} className="flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5" />{w}</div>)}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-600">取消</button>
          <button onClick={doImport} disabled={importing} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
            {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />} 导入元数据并加入当前白名单草稿
          </button>
        </div>
      </div>
    </Modal>
  );
}