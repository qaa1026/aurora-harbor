/**
 * 前端 API 请求封装与 Cloudflare Pages 预填权限 Token URL 构造器
 */

export interface ExistingPagesProjectSummary {
  name: string;
  subdomain: string;
  domains: string[];
  createdOn?: string;
}

export interface VerifyTokenData {
  tokenStatus: string;
  accounts: Array<{ id: string; name: string }>;
  zonesCount: number;
  canManageZones: boolean;
  existingPagesProjects: ExistingPagesProjectSummary[];
}

export interface DeployStepLog {
  step: string;
  status: 'done' | 'warn';
  detail: string;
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

export interface DomainBindingResult {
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

export interface NodeItem {
  label: string;
  address: string;
  port: number;
  tls: boolean;
  uri: string;
}

export interface DeployResultData {
  accountId: string;
  accountName: string;
  projectName: string;
  pagesDevDomain: string;
  deploymentId?: string;
  createdOn?: string;
  kvTitle: string;
  activeHost: string;
  isPublicSubdomain: boolean;
  reachable: boolean;
  credentials: {
    uuid: string;
    adminPassword: string;
    quickSubKey: string;
    adminUrl: string;
  };
  subscriptions: {
    workerQuickUrl: string;
    workerSubUrl: string;
    statelessBase64Url: string;
    statelessClashUrl: string;
    statelessSingboxUrl: string;
  };
  nodes: NodeItem[];
  domainBinding: DomainBindingResult | null;
  steps: DeployStepLog[];
}

export interface DeployPayload {
  token: string;
  accountId?: string;
  projectName?: string;
  adminPassword?: string;
  nodeUuid?: string;
  quickSubKey?: string;
  disguiseUrl?: string;
  proxyIp?: string;
  customDomain?: string;
  zoneRoot?: string;
}

/**
 * 构造 Cloudflare 官方预填权限 API Token 跳转链接（针对 Cloudflare Pages 上传部署方法）
 * mode = 'minimal': 仅 Pages + KV + 账户读取（先用 pages.dev 跑通）
 * mode = 'full': 额外增加 Zone + DNS 权限（按教程托管免费域名并自动配 CNAME）
 */
export function buildPrefilledTokenUrl(mode: 'minimal' | 'full'): string {
  const minimalPermissions = [
    { key: 'account_settings', type: 'read' },
    { key: 'page', type: 'edit' },
    { key: 'workers_kv_storage', type: 'edit' },
  ];

  const fullPermissions = [
    ...minimalPermissions,
    { key: 'zone', type: 'edit' },
    { key: 'dns', type: 'edit' },
  ];

  const permissions = mode === 'full' ? fullPermissions : minimalPermissions;
  const tokenName =
    mode === 'full' ? 'EdgeTunnel-Pages-Full' : 'EdgeTunnel-Pages-Quick';

  const params = new URLSearchParams({
    permissionGroupKeys: JSON.stringify(permissions),
    accountId: '*',
    zoneId: 'all',
    name: tokenName,
  });

  return `https://dash.cloudflare.com/profile/api-tokens?${params.toString()}`;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await resp.json().catch(() => null)) as
    | { ok: true; data: T }
    | { ok: false; error?: string }
    | null;

  if (!resp.ok || !json || !json.ok) {
    const errMsg =
      (json && 'error' in json && json.error) ||
      `请求失败 (HTTP ${resp.status})`;
    throw new Error(errMsg);
  }
  return json.data;
}

export function verifyCloudflareToken(token: string): Promise<VerifyTokenData> {
  return postJson<VerifyTokenData>('/api/verify-token', { token });
}

export function deployPagesNode(payload: DeployPayload): Promise<DeployResultData> {
  return postJson<DeployResultData>('/api/deploy', payload);
}

export function recoverExistingPagesApi(payload: {
  token: string;
  accountId: string;
  projectName: string;
}): Promise<DeployResultData> {
  return postJson<DeployResultData>('/api/recover-pages', payload);
}

export interface BindDomainResponse {
  domainBinding: DomainBindingResult;
  subscriptions: {
    workerQuickUrl: string;
    workerSubUrl: string;
    statelessBase64Url: string;
    statelessClashUrl: string;
    statelessSingboxUrl: string;
  } | null;
  nodes: NodeItem[] | null;
  adminUrl: string | null;
}

export function bindCustomDomainApi(payload: {
  token: string;
  accountId: string;
  projectName: string;
  pagesDevDomain: string;
  hostname: string;
  zoneRoot?: string;
  nodeUuid: string;
  quickSubKey: string;
}): Promise<BindDomainResponse> {
  return postJson<BindDomainResponse>('/api/bind-domain', payload);
}

export function quickGenerateSubApi(payload: {
  host: string;
  uuid: string;
  subName?: string;
}): Promise<DeployResultData> {
  return postJson<DeployResultData>('/api/quick-sub', payload);
}

export interface NodeTestResult {
  label: string;
  address: string;
  port: number;
  tls: boolean;
  ok: boolean;
  mode?: 'direct' | 'ech';
  latencyMs: number | null;
  detail: string;
}

export function checkDomainHealthApi(payload: {
  host: string;
  token?: string;
  accountId?: string;
  projectName?: string;
  pagesDevDomain?: string;
  nodeUuid?: string;
  retryValidation?: boolean;
}): Promise<DomainHealthReport> {
  return postJson<DomainHealthReport>('/api/check-domain', payload);
}

export function testNodesConnectivityApi(payload: {
  host: string;
  uuid: string;
  nodes?: Array<{ label: string; address: string; port: number; tls: boolean }>;
}): Promise<NodeTestResult[]> {
  return postJson<NodeTestResult[]>('/api/test-nodes', payload);
}

export function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}
