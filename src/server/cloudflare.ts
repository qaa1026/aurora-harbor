/**
 * Cloudflare 官方 REST API v4 编排层（原汁原味复刻官方 Pages 上传部署流程）
 * 全部请求均在单次内存生命周期内执行，绝不持久化任何 API Token 或敏感凭证。
 */
import { blake3 } from '@noble/hashes/blake3.js';
import { encodeBase64Utf8, randomAlphaNum } from './crypto.ts';
import { isCloudflareEdgeRuntime } from './security.ts';
import { probeTlsHttpRtt } from './tester.ts';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const UPSTREAM_WORKER_URL =
  'https://raw.githubusercontent.com/cmliu/edgetunnel/main/_worker.js';

let cachedUpstreamWorkerJs: string | null = null;

/**
 * 动态加载原版 cmliu/edgetunnel _worker.js（不将其内嵌打包进工具站自身产物）：
 * 1. 优先复用当前进程/边缘实例的内存缓存
 * 2. Node.js 环境下优先读取 UPSTREAM_WORKER_PATH 或本地 upstream/_worker.js
 * 3. Cloudflare 云端或本地无缓存时实时从 GitHub 官方仓库拉取并写入内存缓存
 */
export async function loadUpstreamWorkerSource(): Promise<string> {
  if (cachedUpstreamWorkerJs) {
    return cachedUpstreamWorkerJs;
  }

  if (!isCloudflareEdgeRuntime()) {
    try {
      const fsSpec = 'node:fs';
      const pathSpec = 'node:path';
      const [fsMod, pathMod] = (await Promise.all([
        import(/* @vite-ignore */ fsSpec),
        import(/* @vite-ignore */ pathSpec),
      ])) as [typeof import('node:fs'), typeof import('node:path')];

      const envPath =
        typeof process !== 'undefined' ? process.env.UPSTREAM_WORKER_PATH?.trim() : '';
      const defaultPath = pathMod.resolve(process.cwd(), 'upstream', '_worker.js');
      for (const candidate of [envPath, defaultPath].filter(Boolean)) {
        if (candidate && fsMod.existsSync(candidate)) {
          cachedUpstreamWorkerJs = fsMod.readFileSync(candidate, 'utf8');
          return cachedUpstreamWorkerJs;
        }
      }
    } catch {
      // 忽略本地文件读取异常，继续走远程拉取兜底
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(UPSTREAM_WORKER_URL, { signal: controller.signal });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const text = await resp.text();
    if (!text || text.length < 10000) {
      throw new Error('拉取到的上游源码内容异常');
    }
    cachedUpstreamWorkerJs = text;
    return text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CloudflareApiError(
      `拉取官方节点核心源码失败（${msg}）。若本地运行且无法直连 GitHub，请先运行 npm run prepare:template 或手动将 _worker.js 放到 upstream/_worker.js`,
      502
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface CfApiErrorDetail {
  code?: number;
  message: string;
}

export class CloudflareApiError extends Error {
  status: number;
  errors: CfApiErrorDetail[];

  constructor(message: string, status = 400, errors: CfApiErrorDetail[] = []) {
    super(message);
    this.name = 'CloudflareApiError';
    this.status = status;
    this.errors = errors;
  }
}

interface CfEnvelope<T> {
  success: boolean;
  errors?: CfApiErrorDetail[];
  result: T;
}

async function cfRequest<T>(
  bearerToken: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const cleanToken = bearerToken.trim();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${cleanToken}`);

  if (
    init.body &&
    typeof init.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(`${CF_API_BASE}${path}`, {
    ...init,
    headers,
  });

  const rawText = await resp.text();
  let parsed: CfEnvelope<T> | null = null;
  try {
    parsed = JSON.parse(rawText) as CfEnvelope<T>;
  } catch {
    throw new CloudflareApiError(
      `Cloudflare 接口返回异常响应 (HTTP ${resp.status})`,
      resp.status
    );
  }

  if (!resp.ok || !parsed.success) {
    const firstMsg =
      parsed.errors?.[0]?.message || `Cloudflare API 请求失败 (HTTP ${resp.status})`;
    const firstCode = parsed.errors?.[0]?.code;
    console.error(`[CF API Error] ${init.method || 'GET'} ${path} -> HTTP ${resp.status}:`, rawText);
    throw new CloudflareApiError(
      translateCfErrorMessage(firstMsg, resp.status, path, firstCode),
      resp.status,
      parsed.errors || []
    );
  }

  return parsed.result;
}

function translateCfErrorMessage(
  raw: string,
  status: number,
  path: string,
  code?: number
): string {
  const lower = raw.toLowerCase();
  if (
    path === '/user/tokens/verify' ||
    lower.includes('invalid access token')
  ) {
    return `API Token 无效或已过期，请检查是否复制完整（${raw}）`;
  }
  if (
    status === 403 ||
    lower.includes('not authorized') ||
    lower.includes('permission') ||
    lower.includes('authentication error')
  ) {
    return `权限不足（接口 ${path} 返回 HTTP ${status}${code ? ` / code ${code}` : ''}：${raw}）。请使用本页预填链接重新生成包含 Cloudflare Pages 权限的 Token`;
  }
  if (lower.includes('exceeded') && lower.includes('limit')) {
    return `已触发 Cloudflare 账号资源上限（${raw}），请先清理闲置的 Pages 项目或 KV`;
  }
  return `${raw} [${path} | HTTP ${status}]`;
}

/**
 * 校验 API Token 格式，主动拦截误填 Global API Key 的情况
 */
export function assertValidApiTokenFormat(rawToken: string): string {
  const token = rawToken.trim();
  if (!token) {
    throw new CloudflareApiError('请先填写 Cloudflare API Token', 400);
  }
  if (/[\s\r\n]/.test(token)) {
    throw new CloudflareApiError('Token 中包含空格或换行符，请重新粘贴', 400);
  }
  if (/^[a-f0-9]{37}$/.test(token)) {
    throw new CloudflareApiError(
      '检测到你输入的是 Global API Key（最高全局权限密钥）。出于安全考虑本站拒绝接收全局密钥，请点击上方按钮创建受限的 API Token！',
      400
    );
  }
  return token;
}

export function generateNeutralProjectName(): string {
  const prefixes = ['edge-portal', 'cloud-site', 'static-hub', 'web-gateway', 'cdn-app'];
  const p = prefixes[Math.floor(Math.random() * prefixes.length)];
  return `${p}-${randomAlphaNum(6, true)}`;
}

export function generateNeutralKvTitle(): string {
  return `edgetunnel-kv-${randomAlphaNum(5, true)}`;
}

export interface ExistingPagesProjectSummary {
  name: string;
  subdomain: string;
  domains: string[];
  createdOn?: string;
}

export interface VerifyTokenResult {
  tokenStatus: string;
  accounts: Array<{ id: string; name: string }>;
  zonesCount: number;
  canManageZones: boolean;
  existingPagesProjects: ExistingPagesProjectSummary[];
}

/**
 * 校验 Token 状态、Account 列表、已有 Pages 项目及域名权限情况
 */
export async function inspectCloudflareToken(rawToken: string): Promise<VerifyTokenResult> {
  const token = assertValidApiTokenFormat(rawToken);

  const verifyInfo = await cfRequest<{ id: string; status: string }>(
    token,
    '/user/tokens/verify'
  );
  if (verifyInfo.status !== 'active') {
    throw new CloudflareApiError(`该 API Token 当前状态为 ${verifyInfo.status}，无法使用`, 400);
  }

  const accounts = await cfRequest<Array<{ id: string; name: string }>>(
    token,
    '/accounts?per_page=20'
  );
  if (!accounts || accounts.length === 0) {
    throw new CloudflareApiError(
      '未获取到 Cloudflare 账号信息，请确认已完整注册账号并授予账户读取权限',
      403
    );
  }

  const primaryAccountId = accounts[0].id;

  let zonesCount = 0;
  let canManageZones = false;
  try {
    const zones = await cfRequest<Array<{ id: string; name: string; status: string }>>(
      token,
      '/zones?per_page=50'
    );
    zonesCount = zones.length;
    canManageZones = true;
  } catch {
    canManageZones = false;
  }

  // 严格校验必须具备 Cloudflare Pages 读写权限，不再静默吞掉权限不足错误
  const projects = await cfRequest<
    Array<{
      name: string;
      subdomain?: string;
      domains?: string[];
      created_on?: string;
    }>
  >(token, `/accounts/${primaryAccountId}/pages/projects`);

  const existingPagesProjects: ExistingPagesProjectSummary[] = (projects || []).map((p) => ({
    name: p.name,
    subdomain: p.subdomain || `${p.name}.pages.dev`,
    domains: p.domains || [],
    createdOn: p.created_on,
  }));

  return {
    tokenStatus: verifyInfo.status,
    accounts: accounts.map((a) => ({ id: a.id, name: a.name })),
    zonesCount,
    canManageZones,
    existingPagesProjects,
  };
}

/**
 * 创建或复用 KV 命名空间
 */
export async function createOrReuseKvNamespace(
  token: string,
  accountId: string,
  title: string
): Promise<{ id: string; title: string; reused: boolean }> {
  try {
    const created = await cfRequest<{ id: string; title: string }>(
      token,
      `/accounts/${accountId}/storage/kv/namespaces`,
      {
        method: 'POST',
        body: JSON.stringify({ title }),
      }
    );
    return { id: created.id, title: created.title, reused: false };
  } catch (err) {
    const existingList = await cfRequest<Array<{ id: string; title: string }>>(
      token,
      `/accounts/${accountId}/storage/kv/namespaces?per_page=50`
    );
    const fallback =
      existingList.find((k) => k.title === title) ||
      existingList.find((k) => k.title.startsWith('edgetunnel-kv-')) ||
      existingList[0];

    if (fallback) {
      return { id: fallback.id, title: fallback.title, reused: true };
    }
    throw err;
  }
}

/**
 * 按 Cloudflare Wrangler 官方规范计算 Pages Direct Upload 资产哈希：
 * blake3(base64(file_bytes) + extensionWithoutDot).slice(0, 32)
 */
function computePagesAssetHash(textContent: string, extWithoutDot: string): {
  base64Value: string;
  hashHex: string;
} {
  const base64Value = encodeBase64Utf8(textContent);
  const inputBytes = new TextEncoder().encode(base64Value + extWithoutDot);
  const digest = blake3(inputBytes, { dkLen: 32 });
  const fullHex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    base64Value,
    hashHex: fullHex.slice(0, 32),
  };
}

export interface DeployPagesParams {
  token: string;
  accountId: string;
  projectName: string;
  rawWorkerJs: string;
  kvNamespaceId: string;
  adminPassword: string;
  nodeUuid: string;
  quickSubKey?: string;
  disguiseUrl?: string;
  proxyIp?: string;
}

export interface DeployPagesResult {
  projectName: string;
  pagesDevDomain: string;
  deploymentId: string;
  deploymentUrl: string;
  createdOn?: string;
}

/**
 * 全自动复刻「Pages 上传部署方法」：
 * 1. 创建（或更新）Pages 项目，一次性写入 compatibility_date=2025-11-04、KV 绑定、ADMIN/UUID/KEY 环境变量
 * 2. 通过 Pages Direct Upload API 上传占位静态资产与原汁原味的 _worker.js
 */
export async function deployPagesProject(
  params: DeployPagesParams
): Promise<DeployPagesResult> {
  const envVars: Record<string, { type: 'plain_text'; value: string }> = {
    ADMIN: { type: 'plain_text', value: params.adminPassword },
    UUID: { type: 'plain_text', value: params.nodeUuid },
  };
  if (params.quickSubKey && params.quickSubKey.trim()) {
    envVars.KEY = { type: 'plain_text', value: params.quickSubKey.trim() };
  }
  if (params.disguiseUrl && params.disguiseUrl.trim()) {
    envVars.URL = { type: 'plain_text', value: params.disguiseUrl.trim() };
  }
  if (params.proxyIp && params.proxyIp.trim()) {
    envVars.PROXYIP = { type: 'plain_text', value: params.proxyIp.trim() };
  }

  const deploymentConfig = {
    compatibility_date: '2025-11-04',
    kv_namespaces: {
      KV: { namespace_id: params.kvNamespaceId },
    },
    env_vars: envVars,
  };

  let subdomain = `${params.projectName}.pages.dev`;

  // 1. 先检查项目是否存在；不存在则 POST 创建，已存在则 PATCH 更新环境变量和 KV
  let projectExists = false;
  try {
    const existing = await cfRequest<{ name: string; subdomain?: string }>(
      params.token,
      `/accounts/${params.accountId}/pages/projects/${encodeURIComponent(params.projectName)}`
    );
    projectExists = Boolean(existing?.name);
    if (existing?.subdomain) subdomain = existing.subdomain;
  } catch (err) {
    if (!(err instanceof CloudflareApiError && err.status === 404)) {
      throw err;
    }
  }

  if (!projectExists) {
    const created = await cfRequest<{ name: string; subdomain?: string }>(
      params.token,
      `/accounts/${params.accountId}/pages/projects`,
      {
        method: 'POST',
        body: JSON.stringify({
          name: params.projectName,
          production_branch: 'main',
          deployment_configs: {
            production: deploymentConfig,
            preview: deploymentConfig,
          },
        }),
      }
    );
    if (created?.subdomain) subdomain = created.subdomain;
  } else {
    await cfRequest<unknown>(
      params.token,
      `/accounts/${params.accountId}/pages/projects/${encodeURIComponent(params.projectName)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          deployment_configs: {
            production: deploymentConfig,
            preview: deploymentConfig,
          },
        }),
      }
    );
  }

  // 2. 获取 Pages Direct Upload 临时 JWT
  const uploadTokenResp = await cfRequest<{ jwt: string }>(
    params.token,
    `/accounts/${params.accountId}/pages/projects/${encodeURIComponent(params.projectName)}/upload-token`
  );
  const uploadJwt = uploadTokenResp.jwt;

  // 3. 上传极简无害占位静态资产（避免与 _worker.js 任意功能路由冲突）
  const { base64Value, hashHex } = computePagesAssetHash('ok', 'txt');

  await cfRequest<unknown>(uploadJwt, '/pages/assets/upload', {
    method: 'POST',
    body: JSON.stringify([
      {
        key: hashHex,
        value: base64Value,
        metadata: { contentType: 'text/plain' },
        base64: true,
      },
    ]),
  });

  await cfRequest<unknown>(uploadJwt, '/pages/assets/upsert-hashes', {
    method: 'POST',
    body: JSON.stringify({ hashes: [hashHex] }),
  });

  // 4. 创建 Deployment 并上传原版 _worker.js
  const formData = new FormData();
  formData.set('manifest', JSON.stringify({ '/_health.txt': hashHex }));
  formData.set(
    '_worker.js',
    new Blob([params.rawWorkerJs], { type: 'application/javascript+module' }),
    '_worker.js'
  );

  const deployment = await cfRequest<{
    id: string;
    url?: string;
    created_on?: string;
  }>(
    params.token,
    `/accounts/${params.accountId}/pages/projects/${encodeURIComponent(params.projectName)}/deployments`,
    {
      method: 'POST',
      body: formData,
    }
  );

  return {
    projectName: params.projectName,
    pagesDevDomain: subdomain,
    deploymentId: deployment.id,
    deploymentUrl: deployment.url || `https://${subdomain}`,
    createdOn: deployment.created_on,
  };
}

export interface PagesProjectDetails {
  name: string;
  subdomain: string;
  domains: string[];
  kvTitle: string;
  envVars: Record<string, string>;
}

interface CfPagesProjectRecord {
  name: string;
  subdomain?: string;
  domains?: string[];
  deployment_configs?: {
    production?: {
      kv_namespaces?: Record<string, { namespace_id?: string }>;
      env_vars?: Record<string, { type?: string; value?: string }>;
    };
    preview?: {
      kv_namespaces?: Record<string, { namespace_id?: string }>;
    };
  };
}

function extractPagesKvNamespaceId(proj: CfPagesProjectRecord): string | null {
  return (
    proj.deployment_configs?.production?.kv_namespaces?.KV?.namespace_id ||
    proj.deployment_configs?.preview?.kv_namespaces?.KV?.namespace_id ||
    null
  );
}

async function fetchPagesProjectRecord(
  token: string,
  accountId: string,
  projectName: string
): Promise<CfPagesProjectRecord> {
  return await cfRequest<CfPagesProjectRecord>(
    token,
    `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`
  );
}

/**
 * 读取账号下某个已有 Pages 项目的配置（环境变量、已绑域名、KV）
 */
export async function inspectExistingPagesProject(
  rawToken: string,
  accountId: string,
  projectName: string
): Promise<PagesProjectDetails> {
  const token = assertValidApiTokenFormat(rawToken);
  const proj = await fetchPagesProjectRecord(token, accountId, projectName);

  const prod = proj.deployment_configs?.production;
  const envVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(prod?.env_vars || {})) {
    if (v && typeof v.value === 'string') {
      envVars[k] = v.value;
    }
  }

  const kvNamespaceId = extractPagesKvNamespaceId(proj);
  const kvTitle = kvNamespaceId
    ? `KV (${kvNamespaceId.slice(0, 8)}...)`
    : '未绑定 KV';

  return {
    name: proj.name,
    subdomain: proj.subdomain || `${proj.name}.pages.dev`,
    domains: (proj.domains || []).filter((d) => !d.endsWith('.pages.dev')),
    kvTitle,
    envVars,
  };
}

/**
 * 同步更新 Pages 绑定的 KV config.json：
 * 1. 自动将新绑定的自定义域名写入 HOST / HOSTS（移除自带的 pages.dev / workers.dev，消除后台域名不一致提示）
 * 2. 默认开启 Encrypted Client Hello (ECH) 并写入阿里 DoH + cloudflare-ech.com 标准参数
 */
export async function syncPagesEdgetunnelKvConfig(params: {
  rawToken: string;
  accountId: string;
  projectName: string;
  kvNamespaceId?: string;
  customHost?: string;
  enableEch?: boolean;
}): Promise<boolean> {
  try {
    const token = assertValidApiTokenFormat(params.rawToken);
    let kvNamespaceId = params.kvNamespaceId || null;

    if (!kvNamespaceId) {
      const proj = await fetchPagesProjectRecord(token, params.accountId, params.projectName);
      kvNamespaceId = extractPagesKvNamespaceId(proj);
    }

    if (!kvNamespaceId) return false;

    const valueUrl = `${CF_API_BASE}/accounts/${params.accountId}/storage/kv/namespaces/${kvNamespaceId}/values/config.json`;
    const getResp = await fetch(valueUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });

    // 若 KV 中尚未生成 config.json（用户未曾访问过 /sub 或 /admin），无需提前伪造，待访问新域名时会自动按新域名初始化
    if (!getResp.ok) {
      return false;
    }

    const rawText = await getResp.text();
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }

    let changed = false;

    if (params.customHost && params.customHost.trim()) {
      const cleanHost = params.customHost.trim().toLowerCase();
      const prevHosts = Array.isArray(parsed.HOSTS)
        ? parsed.HOSTS.filter((h): h is string => typeof h === 'string')
        : [];
      const customOnly = prevHosts
        .map((h) => h.trim().toLowerCase())
        .filter(
          (h) =>
            h.length > 0 &&
            h !== cleanHost &&
            !h.endsWith('.pages.dev') &&
            !h.endsWith('.workers.dev')
        );
      const nextHosts = [cleanHost, ...Array.from(new Set(customOnly))];

      if (
        parsed.HOST !== cleanHost ||
        JSON.stringify(prevHosts) !== JSON.stringify(nextHosts)
      ) {
        parsed.HOST = cleanHost;
        parsed.HOSTS = nextHosts;
        changed = true;
      }
    }

    if (params.enableEch) {
      const existingEchCfg =
        parsed.ECHConfig && typeof parsed.ECHConfig === 'object'
          ? (parsed.ECHConfig as Record<string, unknown>)
          : {};
      const nextEchCfg = {
        DNS:
          typeof existingEchCfg.DNS === 'string' && existingEchCfg.DNS.trim()
            ? existingEchCfg.DNS.trim()
            : 'https://dns.alidns.com/dns-query',
        SNI:
          typeof existingEchCfg.SNI === 'string' && existingEchCfg.SNI.trim()
            ? existingEchCfg.SNI.trim()
            : 'cloudflare-ech.com',
      };

      if (
        parsed.ECH !== true ||
        JSON.stringify(existingEchCfg) !== JSON.stringify(nextEchCfg)
      ) {
        parsed.ECH = true;
        parsed.ECHConfig = nextEchCfg;
        changed = true;
      }
    }

    if (!changed) return false;

    parsed.TIME = new Date().toISOString();

    const putResp = await fetch(valueUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(parsed, null, 2),
    });

    if (putResp.ok) {
      console.log(
        `[syncPagesEdgetunnelKvConfig] 已同步 KV config.json: project=${params.projectName}, HOST=${String(parsed.HOST || '')}, ECH=${String(parsed.ECH)}`
      );
    }

    return putResp.ok;
  } catch (err) {
    console.warn('[syncPagesEdgetunnelKvConfig] 同步 KV config.json 失败（忽略非致命错误）:', err);
    return false;
  }
}

export interface ZoneInfo {
  id: string;
  name: string;
  status: string;
  name_servers?: string[];
}

export interface DomainHealthReport {
  host: string;
  cfStatus: string;
  tlsReachable: boolean;
  sniBlocked: boolean;
  echReady: boolean;
  readyState: 'ready' | 'ssl_pending' | 'sni_blocked' | 'checking';
  headline: string;
  detail: string;
}

export interface BindDomainResult {
  bound: boolean;
  status: 'active' | 'pending_ns';
  sslStatus?: string;
  domainHealth?: DomainHealthReport;
  hostname: string;
  zoneName: string;
  zoneId: string;
  nameServers?: string[];
  cnameTarget?: string;
  message: string;
}

/**
 * 推导免费/常规域名的 Cloudflare Zone 根域（支持 my.dnshe.com 的 *.ccwu.cc 等情况）
 */
function inferRootDomain(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;

  // 常见传统双后缀（如 .com.cn / .co.uk）与常见免费二级域名平台后缀（如 .ccwu.cc / .cc.cd / .us.kg）
  const sldSet = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac']);
  const freePublicSuffixes = ['.ccwu.cc', '.cc.cd', '.us.kg', '.dpdns.org', '.de5.net', '.eu.org', '.qzz.io', '.xx.kg'];
  if (
    (parts.length >= 3 && sldSet.has(parts[parts.length - 2]) && parts[parts.length - 1].length === 2) ||
    freePublicSuffixes.some((suffix) => clean.endsWith(suffix))
  ) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

/**
 * 为 Cloudflare Pages 绑定自定义次级域名 + 自动配置 CNAME DNS 记录：
 * 1. 自动查找账号下匹配的 Zone；若未添加到 CF，支持指定或自动推导 Zone 并调用 POST /zones 返回 NS 服务器地址
 * 2. 若 Zone 已激活（active），自动调用 Pages Domains API 添加自定义域 + 自动创建/更新 CNAME 指向 <project>.pages.dev
 */
export async function bindCustomDomainToPages(
  rawToken: string,
  accountId: string,
  projectName: string,
  pagesDevDomain: string,
  rawHostname: string,
  explicitZoneRoot?: string
): Promise<BindDomainResult> {
  const token = assertValidApiTokenFormat(rawToken);
  let hostname = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];

  if (!hostname || !hostname.includes('.') || /\s/.test(hostname)) {
    throw new CloudflareApiError('请输入合法的自定义次级域名（例如 node.example.com）', 400);
  }
  if (hostname.endsWith('.pages.dev') || hostname.endsWith('.workers.dev')) {
    throw new CloudflareApiError('请填写你自己的域名，无需填写 pages.dev 或 workers.dev', 400);
  }

  const zones = await cfRequest<ZoneInfo[]>(token, '/zones?per_page=50');
  const matchedZones = zones
    .filter((z) => hostname === z.name || hostname.endsWith(`.${z.name}`))
    .sort((a, b) => b.name.length - a.name.length);

  let targetZone = matchedZones[0];

  if (!targetZone) {
    const rootDomain = (explicitZoneRoot || '').trim().toLowerCase() || inferRootDomain(hostname);
    targetZone = await cfRequest<ZoneInfo>(token, '/zones', {
      method: 'POST',
      body: JSON.stringify({
        account: { id: accountId },
        name: rootDomain,
        type: 'full',
      }),
    });
  }

  if (targetZone.status !== 'active') {
    // 主动请求 Cloudflare 立即重检一次 NS 是否生效（受官方冷却限制保护，失败时忽略）
    try {
      await cfRequest<unknown>(token, `/zones/${targetZone.id}/activation_check`, {
        method: 'PUT',
      });
      const refreshed = await cfRequest<ZoneInfo>(token, `/zones/${targetZone.id}`);
      if (refreshed && refreshed.id) {
        targetZone = refreshed;
      }
    } catch {
      // 忽略激活检查频率限制报错，继续按当前状态返回提示
    }
  }

  if (targetZone.status !== 'active') {
    return {
      bound: false,
      status: 'pending_ns',
      hostname,
      zoneName: targetZone.name,
      zoneId: targetZone.id,
      nameServers: targetZone.name_servers || [],
      cnameTarget: pagesDevDomain,
      message: `已向 Cloudflare 发起检查，域名 ${targetZone.name} 的 NS 目前尚未正式生效（通常改好 NS 后需等待 1~5 分钟，请稍后再试）。`,
    };
  }

  // 若用户填写了根域名本身，自动补充 node. 次级前缀（按 edgetunnel 官方与教程推荐绑定次级域）
  if (hostname === targetZone.name) {
    hostname = `node.${targetZone.name}`;
  }

  // 1. 将自定义域添加到当前 Pages 项目（先读取本项目已有域列表，防止把“被其他项目占用”误判为幂等成功）
  let sslStatus = 'initializing';
  const existingDomains = await cfRequest<Array<{ name: string; status?: string }>>(
    token,
    `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains`
  ).catch(() => []);

  const matchedDomain = existingDomains.find(
    (d) => d.name.toLowerCase() === hostname.toLowerCase()
  );

  if (matchedDomain) {
    sslStatus = matchedDomain.status || 'active';
  } else {
    try {
      const added = await cfRequest<{ name?: string; status?: string }>(
        token,
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains`,
        {
          method: 'POST',
          body: JSON.stringify({ name: hostname }),
        }
      );
      sslStatus = added?.status || 'initializing';
    } catch (err) {
      if (err instanceof CloudflareApiError) {
        const lower = err.message.toLowerCase();
        if (lower.includes('another') || lower.includes('in use') || lower.includes('associated')) {
          throw new CloudflareApiError(
            `域名 ${hostname} 已被账号下另一个 Pages 项目占用，请先到 Cloudflare Pages 原项目里删除该域，或换一个前缀（例如 v2.${targetZone.name}）再绑！`,
            409,
            err.errors
          );
        }
      }
      throw err;
    }
  }

  // 2. 自动添加或更新 CNAME 记录指向 <project>.pages.dev
  const existingRecords = await cfRequest<
    Array<{ id: string; type: string; name: string; content: string; proxied?: boolean }>
  >(token, `/zones/${targetZone.id}/dns_records?name=${encodeURIComponent(hostname)}`);

  const cnameRecord = existingRecords.find((r) => r.type === 'CNAME');
  if (!cnameRecord) {
    await cfRequest<unknown>(token, `/zones/${targetZone.id}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'CNAME',
        name: hostname,
        content: pagesDevDomain,
        ttl: 1,
        proxied: true,
      }),
    });
  } else if (cnameRecord.content !== pagesDevDomain || !cnameRecord.proxied) {
    await cfRequest<unknown>(
      token,
      `/zones/${targetZone.id}/dns_records/${cnameRecord.id}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          type: 'CNAME',
          name: hostname,
          content: pagesDevDomain,
          ttl: 1,
          proxied: true,
        }),
      }
    );
  }

  // 3. 若刚添加且状态非 active，立即触发一次 PATCH 重试验证（此时 CNAME 已就位，可避免等轮询）
  if (sslStatus !== 'active') {
    try {
      await cfRequest<unknown>(
        token,
        `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains/${encodeURIComponent(hostname)}`,
        { method: 'PATCH', body: JSON.stringify({}) }
      );
    } catch {
      // 忽略校验冷却限制错误
    }
  }

  // 4. 自动同步新域名到 KV config.json 的 HOST/HOSTS 并默认启用 ECH
  const kvSynced = await syncPagesEdgetunnelKvConfig({
    rawToken: token,
    accountId,
    projectName,
    customHost: hostname,
    enableEch: true,
  });

  // 5. 即时诊断一次域名激活与本地 SNI 可达状态
  const domainHealth = await diagnoseCustomDomainHealth({
    host: hostname,
    rawToken: token,
    accountId,
    projectName,
    knownCfStatus: sslStatus,
  });

  return {
    bound: true,
    status: 'active',
    sslStatus: domainHealth.cfStatus,
    domainHealth,
    hostname,
    zoneName: targetZone.name,
    zoneId: targetZone.id,
    cnameTarget: pagesDevDomain,
    message: kvSynced
      ? `自定义次级域名 ${hostname} 已绑定并配置 CNAME (${pagesDevDomain})，已同步写入面板伪装域名并默认开启 ECH！`
      : domainHealth.headline,
  };
}

/**
 * 精准诊断自定义域名的 Cloudflare SSL 签发状态 + 本地明文 SNI / ECH 连通性
 */
export async function diagnoseCustomDomainHealth(params: {
  host: string;
  rawToken?: string;
  accountId?: string;
  projectName?: string;
  knownCfStatus?: string;
  retryValidation?: boolean;
}): Promise<DomainHealthReport> {
  const cleanHost = params.host.trim().toLowerCase();
  let cfStatus = params.knownCfStatus || 'unknown';

  if (params.rawToken && params.rawToken.trim() && params.accountId && params.projectName) {
    try {
      const token = assertValidApiTokenFormat(params.rawToken);
      const domainPath = `/accounts/${params.accountId}/pages/projects/${encodeURIComponent(params.projectName)}/domains/${encodeURIComponent(cleanHost)}`;
      let info = await cfRequest<{ name?: string; status?: string }>(token, domainPath);
      if (info?.status) {
        cfStatus = info.status.toLowerCase();
      }
      if (params.retryValidation && cfStatus !== 'active') {
        await cfRequest<unknown>(token, domainPath, {
          method: 'PATCH',
          body: JSON.stringify({}),
        }).catch(() => null);
        info = await cfRequest<{ name?: string; status?: string }>(token, domainPath);
        if (info?.status) {
          cfStatus = info.status.toLowerCase();
        }
      }
    } catch {
      // 无 Token 或无权查询时继续走边缘探针诊断
    }
  }

  // Cloudflare 云端边缘运行时无法调用 node:tls 指定 IP 探针，改用标准 HTTPS fetch 结合官方 cfStatus 诊断
  if (isCloudflareEdgeRuntime()) {
    if (cfStatus !== 'unknown' && cfStatus !== 'active') {
      return {
        host: cleanHost,
        cfStatus,
        tlsReachable: false,
        sniBlocked: false,
        echReady: true,
        readyState: 'ssl_pending',
        headline: '新域名 SSL 证书正在签发激活中（约需 30~90 秒）',
        detail:
          'Cloudflare 正在为你的新域名自动申请证书，在显示激活前直接打开 /admin 可能会报错，请稍候自动刷新检测。',
      };
    }

    let httpsOk = false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(`https://${cleanHost}/version`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      httpsOk = resp.ok;
    } catch {
      httpsOk = false;
    }

    if (httpsOk || cfStatus === 'active') {
      return {
        host: cleanHost,
        cfStatus: cfStatus === 'unknown' ? 'active' : cfStatus,
        tlsReachable: httpsOk,
        sniBlocked: false,
        echReady: true,
        readyState: 'ready',
        headline: '域名与 SSL 证书已完全生效',
        detail: '可直接点击打开管理后台，已默认开启 ECH 保护。',
      };
    }

    return {
      host: cleanHost,
      cfStatus,
      tlsReachable: false,
      sniBlocked: false,
      echReady: true,
      readyState: 'checking',
      headline: '正在等待域名解析与证书生效',
      detail: '若刚完成绑定，请等待 30~90 秒后再点击检测。',
    };
  }

  const [hostProbe, echProbe] = await Promise.all([
    probeTlsHttpRtt('104.17.147.22', 443, cleanHost),
    probeTlsHttpRtt('104.17.147.22', 443, 'cloudflare-ech.com'),
  ]);

  console.log(
    `[Domain Health] host=${cleanHost}, cfStatus=${cfStatus}, tlsOk=${hostProbe.ok}(${hostProbe.errorCode || 'OK'}), echOk=${echProbe.ok}`
  );

  if (hostProbe.ok) {
    return {
      host: cleanHost,
      cfStatus: cfStatus === 'unknown' ? 'active' : cfStatus,
      tlsReachable: true,
      sniBlocked: false,
      echReady: echProbe.ok,
      readyState: 'ready',
      headline: '域名与 SSL 证书已完全生效',
      detail: '可直接点击打开管理后台，下方节点支持端到端代理穿透。',
    };
  }

  if (cfStatus !== 'unknown' && cfStatus !== 'active') {
    return {
      host: cleanHost,
      cfStatus,
      tlsReachable: false,
      sniBlocked: false,
      echReady: echProbe.ok,
      readyState: 'ssl_pending',
      headline: '新域名 SSL 证书正在签发激活中（约需 30~90 秒）',
      detail:
        'Cloudflare 正在为你的新域名自动申请证书，在显示激活前直接打开 /admin 或测速会报错，请稍候自动刷新检测。',
    };
  }

  if (
    (hostProbe.errorCode === 'ECONNRESET' || hostProbe.errorCode === 'ETIMEDOUT') &&
    echProbe.ok
  ) {
    const suffix = cleanHost.split('.').slice(-2).join('.');
    return {
      host: cleanHost,
      cfStatus,
      tlsReachable: false,
      sniBlocked: true,
      echReady: true,
      readyState: 'sni_blocked',
      headline:
        cfStatus === 'active'
          ? `域名已在 Cloudflare 激活（当前网络阻断 *.${suffix} 明文 SNI）`
          : `疑似 *.${suffix} 明文 SNI 受限或新域名生效中`,
      detail:
        '本工具已自动为你开启 ECH 加密隐藏域名，支持 ECH 的客户端导入上方订阅可直接使用；浏览器直接打开管理后台前请先开启系统代理。',
    };
  }

  return {
    host: cleanHost,
    cfStatus,
    tlsReachable: false,
    sniBlocked: false,
    echReady: echProbe.ok,
    readyState: 'checking',
    headline: '正在等待域名解析与证书生效',
    detail: '若刚完成绑定，请等待 30~90 秒后再点击检测或导入客户端使用。',
  };
}
