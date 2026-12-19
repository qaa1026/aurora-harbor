/**
 * 公网安全防护模块（防 SSRF、内网探测、DNS Rebinding 与基础速率限制）
 */

/** Cloudflare 标准代理支持的安全端口白名单 */
export const ALLOWED_CF_PROXY_PORTS = new Set<number>([
  443, 2053, 2083, 2087, 2096, 8443,
  80, 8080, 8880, 2052, 2082, 2086, 2095,
]);

/**
 * 校验 IPv4 是否为公网可路由地址（屏蔽回环、私网、CGNAT、云元数据 169.254.x.x 及保留段）
 */
function isPublicIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b, c] = nums;
  if (a === 0) return false; // 0.0.0.0/8 本网络
  if (a === 10) return false; // 10.0.0.0/8 私网
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 回环
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 链路本地 / 云主机元数据
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 私网
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF 协议保留
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 6to4 中继
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 私网
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 基准测试
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 组播与未来保留段 (含 255.255.255.255)
  return true;
}

/**
 * 校验 IP 地址（IPv4 或 IPv6）是否为合法公网地址
 */
export function isPublicRoutableIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return false;

  if (ip.includes('.')) {
    // 兼容 IPv4-mapped IPv6（如 ::ffff:127.0.0.1 或 ::ffff:7f00:1）
    if (ip.startsWith('::ffff:')) {
      return isPublicIpv4(ip.slice(7));
    }
    return isPublicIpv4(ip);
  }

  // IPv6 保留地址与私网段拦截
  if (ip === '::' || ip === '::1') return false;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return false; // fc00::/7 ULA 私网
  if (/^fe[89ab][0-9a-f]/i.test(ip)) return false; // fe80::/10 链路本地
  if (ip.startsWith('ff')) return false; // ff00::/8 组播
  if (ip.startsWith('::ffff:')) {
    // 处理十六进制 IPv4-mapped IPv6（如 ::ffff:7f00:0001）
    const hexPart = ip.slice(7);
    const segs = hexPart.split(':');
    if (segs.length === 2) {
      const hi = parseInt(segs[0], 16);
      const lo = parseInt(segs[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPublicIpv4(ipv4);
      }
    }
    return false;
  }

  return /^[0-9a-f:]+$/.test(ip);
}

/**
 * 校验主机名格式与安全边界（拒绝内网域名与非法字符，若为 IP 字面量必须为公网 IP）
 */
export function isAllowedHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) return false;
  if (/[\s/@\\:?#]/.test(host)) return false;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    return false;
  }

  // 纯 IPv4 字面量或包含冒号的 IPv6 字面量直接校验公网属性
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    return isPublicRoutableIp(host);
  }

  return host.includes('.') && /^[a-z0-9.-]+$/.test(host);
}

/**
 * 校验探测目标（地址 + 端口）是否同时满足公网安全规范与 Cloudflare 支持端口白名单
 */
export function isAllowedProbeTarget(address: string, port: number): boolean {
  if (!Number.isInteger(port) || !ALLOWED_CF_PROXY_PORTS.has(port)) {
    return false;
  }
  return isAllowedHostname(address);
}

/**
 * 为 Node.js net/tls.connect 构造防 DNS Rebinding 的安全 lookup 钩子
 */
export function createSafeDnsLookup(dnsMod: typeof import('node:dns')) {
  return (
    hostname: string,
    options: unknown,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number
    ) => void
  ) => {
    const opts = (typeof options === 'object' && options !== null ? options : {}) as {
      all?: boolean;
      family?: number;
    };

    // 字面量 IP 先直接校验
    const clean = hostname.trim().replace(/^\[|\]$/g, '');
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean) || clean.includes(':')) {
      if (!isPublicRoutableIp(clean)) {
        const err = new Error(`已拦截非公网目标地址: ${hostname}`) as NodeJS.ErrnoException;
        err.code = 'ESSRF_BLOCKED';
        callback(err, '');
        return;
      }
      const fam = clean.includes(':') ? 6 : 4;
      if (opts.all) {
        callback(null, [{ address: clean, family: fam }]);
      } else {
        callback(null, clean, fam);
      }
      return;
    }

    const lookupFn = dnsMod.lookup as unknown as (
      h: string,
      o: Record<string, unknown>,
      cb: (
        err: NodeJS.ErrnoException | null,
        result: string | Array<{ address: string; family: number }>,
        family?: number
      ) => void
    ) => void;

    lookupFn(hostname, opts, (err, result, family) => {
      if (err) {
        callback(err, '');
        return;
      }
      if (Array.isArray(result)) {
        const safeList = result.filter((item) => isPublicRoutableIp(item.address));
        if (safeList.length === 0) {
          const blocked = new Error(`域名解析包含受限内网地址: ${hostname}`) as NodeJS.ErrnoException;
          blocked.code = 'ESSRF_BLOCKED';
          callback(blocked, '');
          return;
        }
        callback(null, safeList);
        return;
      }

      if (!isPublicRoutableIp(String(result))) {
        const blocked = new Error(`域名解析指向受限内网地址: ${hostname}`) as NodeJS.ErrnoException;
        blocked.code = 'ESSRF_BLOCKED';
        callback(blocked, '');
        return;
      }
      callback(null, String(result), family);
    });
  };
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

/**
 * 轻量内存滑窗限流器（防止公网部署时单 IP 恶意高频刷接口）
 */
export function checkRateLimit(bucketKey: string, limitPerMinute: number): boolean {
  const now = Date.now();

  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }

  const current = rateBuckets.get(bucketKey);
  if (!current || current.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + 60_000 });
    return true;
  }

  if (current.count >= limitPerMinute) {
    return false;
  }

  current.count += 1;
  return true;
}

/**
 * 判断当前代码是否运行在 Cloudflare Workers / Pages 边缘沙盒运行时（无完整 Node.js raw socket 能力）
 */
export function isCloudflareEdgeRuntime(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    ('WebSocketPair' in globalThis ||
      (typeof navigator !== 'undefined' &&
        navigator.userAgent === 'Cloudflare-Workers'))
  );
}
