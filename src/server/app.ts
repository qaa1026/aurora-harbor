/**
 * Hono 主应用路由（无状态，Token 仅在单次请求内存中流转）
 * 基于 Cloudflare Pages Direct Upload API 原汁原味自动部署 cmliu/edgetunnel
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  bindCustomDomainToPages,
  CloudflareApiError,
  createOrReuseKvNamespace,
  deployPagesProject,
  diagnoseCustomDomainHealth,
  generateNeutralKvTitle,
  generateNeutralProjectName,
  inspectCloudflareToken,
  inspectExistingPagesProject,
  syncPagesEdgetunnelKvConfig,
} from './cloudflare.ts';
import { md5md5, randomAlphaNum } from './crypto.ts';
import {
  buildNodeLinks,
  decodeStatelessSubConfig,
  DEFAULT_TLS_ENDPOINTS,
  encodeStatelessSubConfig,
  fetchNativePagesNodes,
  generateBase64Subscription,
  generateClashYaml,
  generateSingboxJson,
  isPublicCfSubdomain,
} from './subscription.ts';
import {
  checkRateLimit,
  isAllowedHostname,
  isAllowedProbeTarget,
  isCloudflareEdgeRuntime,
} from './security.ts';
import { EDGETUNNEL_RAW_WORKER_JS } from './templates/worker-base.ts';
import { type NodeTestTarget, testNodesWithConcurrency } from './tester.ts';

export const apiApp = new Hono();

function getClientIp(headers: Headers): string {
  return (
    headers.get('cf-connecting-ip') ||
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local'
  );
}

apiApp.use('/api/*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
});

apiApp.use(
  '/api/*',
  cors({
    origin: (reqOrigin, c) => {
      if (!reqOrigin) return '';

      const rawAllowed =
        typeof process !== 'undefined' ? process.env.ALLOWED_ORIGINS : undefined;
      if (rawAllowed && rawAllowed.trim()) {
        const allowList = rawAllowed
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        return allowList.includes(reqOrigin) ? reqOrigin : '';
      }

      // 默认仅允许同源请求与本地开发端口，拒绝未知第三方网页跨域盗刷
      try {
        const currentOrigin = resolvePublicOrigin(c.req.url, c.req.raw.headers);
        if (reqOrigin === currentOrigin) return reqOrigin;
        const parsed = new URL(reqOrigin);
        if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
          return reqOrigin;
        }
      } catch {
        // ignore invalid origin
      }
      return '';
    },
  })
);

apiApp.onError((err, c) => {
  if (err instanceof CloudflareApiError) {
    return c.json(
      {
        ok: false,
        error: err.message,
        details: err.errors,
      },
      err.status >= 400 && err.status < 600 ? (err.status as 400) : 400
    );
  }
  const message = err instanceof Error ? err.message : '服务器内部处理异常';
  return c.json({ ok: false, error: message }, 500);
});

apiApp.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'cf-node-wizard',
    mode: 'cloudflare-pages-direct-upload',
    stateless: true,
    timestamp: new Date().toISOString(),
  });
});

/**
 * 校验 API Token 有效性、账号列表、已有 Pages 项目及域名权限情况
 */
apiApp.post('/api/verify-token', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  const result = await inspectCloudflareToken(body.token || '');
  return c.json({ ok: true, data: result });
});

async function probePagesAvailability(domain: string, nodeUuid: string): Promise<boolean> {
  if (!isAllowedHostname(domain)) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(
      `https://${domain}/version?uuid=${encodeURIComponent(nodeUuid)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

function resolvePublicOrigin(reqUrl: string, headers: Headers): string {
  const forwardedHost = headers.get('x-forwarded-host');
  const forwardedProto = headers.get('x-forwarded-proto') || 'https';
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return new URL(reqUrl).origin;
}

/**
 * 统一构造节点与订阅输出包（优先拉取用户 Pages 原生 /sub 吐出的 16 条节点，拉取失败时用 16 条内置 CF IP 兜底）
 */
async function buildOutputBundles(params: {
  origin: string;
  activeHost: string;
  nodeUuid: string;
  quickSubKey: string;
  subName: string;
  nodePath?: string;
}) {
  const nodePath = params.nodePath || '/';
  const workerSubToken = md5md5(params.activeHost + params.nodeUuid);
  const statelessEncoded = encodeStatelessSubConfig({
    h: params.activeHost,
    u: params.nodeUuid,
    p: nodePath,
    n: params.subName,
  });
  const statelessSubBase = `${params.origin}/api/sub?c=${encodeURIComponent(statelessEncoded)}`;
  const nativeNodes = await fetchNativePagesNodes(params.activeHost, workerSubToken);
  const nodes =
    nativeNodes && nativeNodes.length > 0
      ? nativeNodes
      : buildNodeLinks(params.activeHost, params.nodeUuid, nodePath, params.subName);

  return {
    isPublicSubdomain: isPublicCfSubdomain(params.activeHost),
    subscriptions: {
      workerQuickUrl: params.quickSubKey
        ? `https://${params.activeHost}/${params.quickSubKey}`
        : `https://${params.activeHost}/sub?token=${workerSubToken}`,
      workerSubUrl: `https://${params.activeHost}/sub?token=${workerSubToken}`,
      statelessBase64Url: statelessSubBase,
      statelessClashUrl: `${statelessSubBase}&target=clash`,
      statelessSingboxUrl: `${statelessSubBase}&target=singbox`,
    },
    nodes,
  };
}

/**
 * 与 edgetunnel 保持一致：优先使用显式 UUID，否则由 ADMIN + KEY 推导
 */
function deriveEdgetunnelUuid(envVars: Record<string, string>): string {
  const uuidRegex =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
  const explicitUuid = envVars.UUID || envVars.uuid;
  if (explicitUuid && uuidRegex.test(explicitUuid.trim())) {
    return explicitUuid.trim().toLowerCase();
  }
  const admin =
    envVars.ADMIN ||
    envVars.admin ||
    envVars.PASSWORD ||
    envVars.password ||
    envVars.pswd ||
    envVars.TOKEN ||
    envVars.KEY ||
    '';
  const key = envVars.KEY || '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
  if (!admin) {
    throw new CloudflareApiError(
      '无法从该 Pages 项目的变量中读取到 UUID 或 ADMIN（可能被设为 Secret 加密变量），请使用首页「免 Token 快速生成」填入域名和 UUID。',
      400
    );
  }
  const hash = md5md5(admin + key);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20),
  ].join('-');
}

/**
 * 一键按「Pages 上传部署方法」全自动部署原版 cmliu/edgetunnel
 */
apiApp.post('/api/deploy', async (c) => {
  const clientIp = getClientIp(c.req.raw.headers);
  if (!checkRateLimit(`deploy:${clientIp}`, 15)) {
    return c.json({ ok: false, error: '请求过于频繁，请 1 分钟后再试' }, 429);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    token?: string;
    accountId?: string;
    projectName?: string;
    adminPassword?: string;
    nodeUuid?: string;
    quickSubKey?: string;
    disguiseUrl?: string;
    proxyIp?: string;
    customDomain?: string;
    zoneRoot?: string;
  };

  const steps: Array<{ step: string; status: 'done' | 'warn'; detail: string }> = [];

  // 1. 校验 Token 并确认目标 Account
  const inspected = await inspectCloudflareToken(body.token || '');
  const rawToken = (body.token || '').trim();
  const targetAccount =
    inspected.accounts.find((a) => a.id === body.accountId) || inspected.accounts[0];
  steps.push({
    step: '校验 API Token',
    status: 'done',
    detail: `已确认账号「${targetAccount.name}」权限有效`,
  });

  // 2. 创建或复用 KV 命名空间
  const kvTitle = generateNeutralKvTitle();
  const kvInfo = await createOrReuseKvNamespace(rawToken, targetAccount.id, kvTitle);
  steps.push({
    step: '创建并绑定 KV 命名空间',
    status: 'done',
    detail: kvInfo.reused
      ? `已复用 KV「${kvInfo.title}」`
      : `已创建 KV「${kvInfo.title}」`,
  });

  // 3. 规范化 Pages 项目名与核心环境变量（ADMIN / UUID / KEY）
  let projectName = (body.projectName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!projectName || projectName.length < 3) {
    projectName = generateNeutralProjectName();
  }

  const adminPassword = (body.adminPassword || '').trim() || randomAlphaNum(12);
  const quickSubKey = (body.quickSubKey || '').trim() || randomAlphaNum(10);
  const uuidRegex =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
  const nodeUuid =
    body.nodeUuid && uuidRegex.test(body.nodeUuid.trim())
      ? body.nodeUuid.trim().toLowerCase()
      : crypto.randomUUID().toLowerCase();
  const disguiseUrl = (body.disguiseUrl || '').trim() || undefined;
  const proxyIp = (body.proxyIp || '').trim() || undefined;

  // 4. Direct Upload 部署原汁原味 cmliu/edgetunnel _worker.js 到 Pages
  const pagesRes = await deployPagesProject({
    token: rawToken,
    accountId: targetAccount.id,
    projectName,
    rawWorkerJs: EDGETUNNEL_RAW_WORKER_JS,
    kvNamespaceId: kvInfo.id,
    adminPassword,
    nodeUuid,
    quickSubKey,
    disguiseUrl,
    proxyIp,
  });

  console.log(
    `[Pages Deploy] 项目=${pagesRes.projectName} 域名=${pagesRes.pagesDevDomain} 部署ID=${pagesRes.deploymentId}`
  );

  steps.push({
    step: 'Pages 上传原版 _worker.js 并注入变量',
    status: 'done',
    detail: `已通过 Pages Direct Upload 部署原版 edgetunnel 至 ${pagesRes.pagesDevDomain}（变量 ADMIN / UUID / KEY / KV 已一次性生效）`,
  });

  // 5. 若填写了自有/免费次级域名，同步执行托管与 CNAME 绑定
  let domainResult = null;
  let activeHost = pagesRes.pagesDevDomain;
  if (body.customDomain && body.customDomain.trim()) {
    try {
      domainResult = await bindCustomDomainToPages(
        rawToken,
        targetAccount.id,
        pagesRes.projectName,
        pagesRes.pagesDevDomain,
        body.customDomain,
        body.zoneRoot
      );
      if (domainResult.bound) {
        activeHost = domainResult.hostname;
        steps.push({
          step: '绑定自定义次级域并配置 CNAME',
          status: 'done',
          detail: domainResult.message,
        });
      } else {
        steps.push({
          step: '域名等待修改 NS 生效',
          status: 'warn',
          detail: domainResult.message,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '绑定自定义域名失败';
      domainResult = {
        bound: false,
        status: 'pending_ns' as const,
        hostname: body.customDomain.trim(),
        zoneName: body.zoneRoot || '',
        zoneId: '',
        cnameTarget: pagesRes.pagesDevDomain,
        message: msg,
      };
      steps.push({
        step: '绑定自定义域名提示',
        status: 'warn',
        detail: `${msg}（可在结果页继续补充绑定）`,
      });
    }
  }

  const reachable = await probePagesAvailability(activeHost, nodeUuid);
  const origin = resolvePublicOrigin(c.req.url, c.req.raw.headers);

  let output = await buildOutputBundles({
    origin,
    activeHost,
    nodeUuid,
    quickSubKey,
    subName: '',
  });

  // 默认自动开启 ECH（并同步自定义域名到 KV config.json）；
  // 新建 Pages 项目部署上线约有 2~5 秒传播延迟，若首次未生成 config.json，最多重试 3 次用 pages.dev 唤醒原生初始化再改写 KV
  let kvSynced = await syncPagesEdgetunnelKvConfig({
    rawToken,
    accountId: targetAccount.id,
    projectName: pagesRes.projectName,
    kvNamespaceId: kvInfo.id,
    customHost: domainResult?.bound ? activeHost : undefined,
    enableEch: true,
  });

  for (let retry = 0; !kvSynced && retry < 3; retry++) {
    await new Promise((r) => setTimeout(r, 1500));
    await fetchNativePagesNodes(
      pagesRes.pagesDevDomain,
      md5md5(pagesRes.pagesDevDomain + nodeUuid)
    );
    kvSynced = await syncPagesEdgetunnelKvConfig({
      rawToken,
      accountId: targetAccount.id,
      projectName: pagesRes.projectName,
      kvNamespaceId: kvInfo.id,
      customHost: domainResult?.bound ? activeHost : undefined,
      enableEch: true,
    });
  }

  if (kvSynced) {
    output = await buildOutputBundles({
      origin,
      activeHost,
      nodeUuid,
      quickSubKey,
      subName: '',
    });
  }

  return c.json({
    ok: true,
    data: {
      accountId: targetAccount.id,
      accountName: targetAccount.name,
      projectName: pagesRes.projectName,
      pagesDevDomain: pagesRes.pagesDevDomain,
      deploymentId: pagesRes.deploymentId,
      createdOn: pagesRes.createdOn,
      kvTitle: kvInfo.title,
      activeHost,
      isPublicSubdomain: output.isPublicSubdomain,
      reachable,
      credentials: {
        uuid: nodeUuid,
        adminPassword,
        quickSubKey,
        adminUrl: `https://${activeHost}/admin`,
      },
      subscriptions: output.subscriptions,
      nodes: output.nodes,
      domainBinding: domainResult,
      steps,
    },
  });
});

/**
 * 读取并接管账号里已有的 Cloudflare Pages 项目（无需重新部署）
 */
apiApp.post('/api/recover-pages', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    token?: string;
    accountId?: string;
    projectName?: string;
  };

  if (!body.projectName) {
    return c.json({ ok: false, error: '请选择要读取的 Pages 项目名称' }, 400);
  }

  const inspected = await inspectCloudflareToken(body.token || '');
  const targetAccount =
    inspected.accounts.find((a) => a.id === body.accountId) || inspected.accounts[0];

  const details = await inspectExistingPagesProject(
    body.token || '',
    targetAccount.id,
    body.projectName
  );

  const activeHost = details.domains[0] || details.subdomain;
  const nodeUuid = deriveEdgetunnelUuid(details.envVars);
  const adminPassword = details.envVars.ADMIN || details.envVars.admin || '（未读取到明文密码）';
  const quickSubKey = details.envVars.KEY || '';

  const origin = resolvePublicOrigin(c.req.url, c.req.raw.headers);
  const output = await buildOutputBundles({
    origin,
    activeHost,
    nodeUuid,
    quickSubKey,
    subName: '',
  });
  const reachable = await probePagesAvailability(activeHost, nodeUuid);
  const existingDomainHealth = details.domains[0]
    ? await diagnoseCustomDomainHealth({
        host: details.domains[0],
        rawToken: body.token || '',
        accountId: targetAccount.id,
        projectName: details.name,
      })
    : undefined;

  return c.json({
    ok: true,
    data: {
      accountId: targetAccount.id,
      accountName: targetAccount.name,
      projectName: details.name,
      pagesDevDomain: details.subdomain,
      kvTitle: details.kvTitle,
      activeHost,
      isPublicSubdomain: output.isPublicSubdomain,
      reachable,
      credentials: {
        uuid: nodeUuid,
        adminPassword,
        quickSubKey,
        adminUrl: `https://${activeHost}/admin`,
      },
      subscriptions: output.subscriptions,
      nodes: output.nodes,
      domainBinding: details.domains[0]
        ? {
            bound: true,
            status: 'active' as const,
            sslStatus: existingDomainHealth?.cfStatus,
            domainHealth: existingDomainHealth,
            hostname: details.domains[0],
            zoneName: '',
            zoneId: '',
            cnameTarget: details.subdomain,
            message: `已检测到已绑定自定义域名：${details.domains[0]}`,
          }
        : null,
      steps: [
        {
          step: '读取已有 Pages 项目配置',
          status: 'done' as const,
          detail: `已无损接管 Pages 项目「${details.name}」（未改动原部署）`,
        },
      ],
    },
  });
});

/**
 * 为 Pages 项目绑定自定义次级域名 + 自动写 CNAME（支持返回 NS 引导）
 */
apiApp.post('/api/bind-domain', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    token?: string;
    accountId?: string;
    projectName?: string;
    pagesDevDomain?: string;
    hostname?: string;
    zoneRoot?: string;
    nodeUuid?: string;
    quickSubKey?: string;
  };

  if (!body.accountId || !body.projectName || !body.hostname) {
    return c.json({ ok: false, error: '缺少账户 ID、Pages 项目名或要绑定的域名' }, 400);
  }

  const pagesDevDomain =
    (body.pagesDevDomain || '').trim() || `${body.projectName}.pages.dev`;

  const domainResult = await bindCustomDomainToPages(
    body.token || '',
    body.accountId,
    body.projectName,
    pagesDevDomain,
    body.hostname,
    body.zoneRoot
  );

  let updatedSubscriptions = null;
  let updatedNodes = null;
  let updatedAdminUrl = null;

  if (domainResult.bound && body.nodeUuid) {
    const activeHost = domainResult.hostname;
    const nodeUuid = body.nodeUuid.trim();
    const origin = resolvePublicOrigin(c.req.url, c.req.raw.headers);

    let output = await buildOutputBundles({
      origin,
      activeHost,
      nodeUuid,
      quickSubKey: body.quickSubKey || '',
      subName: '',
    });

    // 若绑定时刚通过 /sub 初始化出 KV config.json，补同步自定义域名与默认 ECH 开关并刷新节点
    let kvSyncedAfterInit = await syncPagesEdgetunnelKvConfig({
      rawToken: body.token || '',
      accountId: body.accountId,
      projectName: body.projectName,
      customHost: activeHost,
      enableEch: true,
    });

    if (!kvSyncedAfterInit) {
      await fetchNativePagesNodes(
        pagesDevDomain,
        md5md5(pagesDevDomain + nodeUuid)
      );
      kvSyncedAfterInit = await syncPagesEdgetunnelKvConfig({
        rawToken: body.token || '',
        accountId: body.accountId,
        projectName: body.projectName,
        customHost: activeHost,
        enableEch: true,
      });
    }

    if (kvSyncedAfterInit) {
      output = await buildOutputBundles({
        origin,
        activeHost,
        nodeUuid,
        quickSubKey: body.quickSubKey || '',
        subName: '',
      });
    }

    updatedSubscriptions = output.subscriptions;
    updatedNodes = output.nodes;
    updatedAdminUrl = `https://${activeHost}/admin`;
  }

  return c.json({
    ok: true,
    data: {
      domainBinding: domainResult,
      subscriptions: updatedSubscriptions,
      nodes: updatedNodes,
      adminUrl: updatedAdminUrl,
    },
  });
});

/**
 * 实时检查已绑自定义域名的 Cloudflare SSL 签发状态与当前网络 SNI / ECH 可达性
 */
apiApp.post('/api/check-domain', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    host?: string;
    token?: string;
    accountId?: string;
    projectName?: string;
    pagesDevDomain?: string;
    nodeUuid?: string;
    retryValidation?: boolean;
  };

  if (!body.host || !body.host.trim()) {
    return c.json({ ok: false, error: '缺少要检测的域名' }, 400);
  }

  const host = body.host.trim().toLowerCase();
  if (!isAllowedHostname(host)) {
    return c.json({ ok: false, error: '域名格式不合法或属于受限地址' }, 400);
  }
  const health = await diagnoseCustomDomainHealth({
    host,
    rawToken: body.token,
    accountId: body.accountId,
    projectName: body.projectName,
    retryValidation: Boolean(body.retryValidation),
  });

  // 当域名刚完成签发且带有 Token 时，顺便再校验并同步一次 KV config.json 确保新域名与 ECH 已生效
  if (
    body.token &&
    body.accountId &&
    body.projectName &&
    (health.readyState === 'ready' || health.cfStatus === 'active')
  ) {
    await syncPagesEdgetunnelKvConfig({
      rawToken: body.token,
      accountId: body.accountId,
      projectName: body.projectName,
      customHost: host,
      enableEch: true,
    });
  }

  return c.json({ ok: true, data: health });
});

/**
 * 免 Token 快速合成节点与订阅（适用于已有部署域名和 UUID）
 */
apiApp.post('/api/quick-sub', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    host?: string;
    uuid?: string;
    subName?: string;
    quickSubKey?: string;
  };

  const activeHost = (body.host || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];
  const nodeUuid = (body.uuid || '').trim();

  if (!activeHost || !activeHost.includes('.')) {
    return c.json(
      { ok: false, error: '请输入合法的节点域名（如 xxx.pages.dev 或自定义次级域名）' },
      400
    );
  }
  const uuidRegex =
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  if (!uuidRegex.test(nodeUuid)) {
    return c.json(
      { ok: false, error: '请输入标准格式的 UUID（例如 d342d11e-d424-4583-b36e-524ab1f0afa4）' },
      400
    );
  }

  const subName = (body.subName || '').trim();
  const quickSubKey = (body.quickSubKey || '').trim();
  const origin = resolvePublicOrigin(c.req.url, c.req.raw.headers);
  const output = await buildOutputBundles({
    origin,
    activeHost,
    nodeUuid,
    quickSubKey,
    subName,
  });

  return c.json({
    ok: true,
    data: {
      accountId: '',
      accountName: '手动恢复模式（无需 Token）',
      projectName: '',
      pagesDevDomain: activeHost,
      kvTitle: '沿用已有 KV',
      activeHost,
      isPublicSubdomain: output.isPublicSubdomain,
      reachable: false,
      credentials: {
        uuid: nodeUuid,
        adminPassword: '（沿用你之前的管理员密码）',
        quickSubKey,
        adminUrl: `https://${activeHost}/admin`,
      },
      subscriptions: output.subscriptions,
      nodes: output.nodes,
      domainBinding: null,
      steps: [
        {
          step: '免 Token 快速合成订阅',
          status: 'done' as const,
          detail: `已针对 ${activeHost} 生成 ${output.nodes.length} 条 TLS 优选节点`,
        },
      ],
    },
  });
});

/**
 * 实测节点真实 VLESS + WebSocket 代理连通性（分批并发，测代理往返真实延迟）
 */
apiApp.post('/api/test-nodes', async (c) => {
  if (isCloudflareEdgeRuntime()) {
    return c.json(
      {
        ok: false,
        error:
          '当前网页运行在 Cloudflare 云端，无法代替你的本地网络去测优选 IP 延迟；你的节点完全可用，请直接扫码或复制订阅到客户端内测速！',
      },
      400
    );
  }

  const clientIp = getClientIp(c.req.raw.headers);
  if (!checkRateLimit(`test-nodes:${clientIp}`, 25)) {
    return c.json({ ok: false, error: '测速请求过于频繁，请稍后再试' }, 429);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    host?: string;
    uuid?: string;
    nodes?: Array<{
      label?: string;
      address?: string;
      port?: number;
      tls?: boolean;
    }>;
  };

  if (!body.host || !body.uuid) {
    return c.json({ ok: false, error: '缺少节点域名或 UUID' }, 400);
  }

  const host = body.host.trim();
  const uuid = body.uuid.trim();

  if (!isAllowedHostname(host)) {
    return c.json({ ok: false, error: '节点域名不合法或属于受限内网地址' }, 400);
  }

  const hasCustomNodes = Array.isArray(body.nodes) && body.nodes.length > 0;

  // 优先测试前端实际展示的公网节点（严格过滤掉内网地址与非代理端口，防止 SSRF）
  const customTargets: NodeTestTarget[] = hasCustomNodes
    ? body.nodes!
        .filter(
          (n) =>
            n &&
            typeof n.address === 'string' &&
            isAllowedProbeTarget(n.address.trim(), Number(n.port))
        )
        .slice(0, 24)
        .map((n, idx) => ({
          label: (n.label || `节点 ${idx + 1}`).trim().slice(0, 48),
          address: n.address!.trim(),
          port: Number(n.port),
          tls: n.tls !== false,
        }))
    : [];

  if (hasCustomNodes && customTargets.length === 0) {
    return c.json(
      { ok: false, error: '测速目标地址或端口不在安全允许范围内' },
      400
    );
  }

  const targets: NodeTestTarget[] =
    customTargets.length > 0
      ? customTargets
      : DEFAULT_TLS_ENDPOINTS.map((ep) => ({
          label: ep.label,
          address: ep.address,
          port: ep.port,
          tls: true,
        }));

  const results = await testNodesWithConcurrency(targets, host, uuid, '/', 4);

  return c.json({ ok: true, data: results });
});

/**
 * 无状态防污染优选订阅输出接口
 */
apiApp.get('/api/sub', (c) => {
  const encoded = c.req.query('c');
  if (!encoded) {
    return c.text('缺少订阅参数 c', 400);
  }

  let payload;
  try {
    payload = decodeStatelessSubConfig(encoded);
  } catch (err) {
    return c.text(err instanceof Error ? err.message : '订阅参数无效', 400);
  }

  const targetParam = (c.req.query('target') || '').toLowerCase();
  const ua = (c.req.header('User-Agent') || '').toLowerCase();

  let target: 'clash' | 'singbox' | 'mixed' = 'mixed';
  if (
    targetParam === 'clash' ||
    (!targetParam && (ua.includes('clash') || ua.includes('mihomo') || ua.includes('meta')))
  ) {
    target = 'clash';
  } else if (
    targetParam === 'singbox' ||
    targetParam === 'sb' ||
    (!targetParam && (ua.includes('sing-box') || ua.includes('singbox')))
  ) {
    target = 'singbox';
  }

  const commonHeaders = {
    'Cache-Control': 'no-store',
    'Profile-Update-Interval': '6',
    'Profile-Title': payload.n || 'EdgeTunnel',
  };

  if (target === 'clash') {
    return new Response(generateClashYaml(payload), {
      status: 200,
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/x-yaml; charset=utf-8',
        'Content-Disposition': `attachment; filename*=utf-8''${encodeURIComponent(payload.n || 'EdgeTunnel')}.yaml`,
      },
    });
  }

  if (target === 'singbox') {
    return new Response(generateSingboxJson(payload), {
      status: 200,
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename*=utf-8''${encodeURIComponent(payload.n || 'EdgeTunnel')}.json`,
      },
    });
  }

  return new Response(generateBase64Subscription(payload), {
    status: 200,
    headers: {
      ...commonHeaders,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
});
