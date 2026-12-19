/**
 * 优选 IP 池管理与多客户端订阅生成器
 * 全部采用经实测可用的纯正 Cloudflare 官方 Anycast IP + 全 TLS 加密端口（16 条，对齐 edgetunnel 原版）。
 */
import { decodeBase64Url, encodeBase64Url, encodeBase64Utf8 } from './crypto.ts';
import { isCloudflareEdgeRuntime } from './security.ts';

export interface OptimalEndpoint {
  address: string;
  port: number;
  tls: boolean;
  label: string;
}

export interface NodeOutputItem {
  label: string;
  address: string;
  port: number;
  tls: boolean;
  uri: string;
}

/**
 * 判断是否为 Cloudflare 官方公共后缀域名
 */
export function isPublicCfSubdomain(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return lower.endsWith('.workers.dev') || lower.endsWith('.pages.dev');
}

/**
 * 16 个经实测全通的纯正 Cloudflare 官方优选 IP 列表（对齐 edgetunnel 默认 16 条）
 */
const VERIFIED_CF_PAIRS: Array<[string, number]> = [
  ['104.17.147.22', 443],
  ['104.17.176.174', 2096],
  ['104.18.21.67', 2087],
  ['172.64.145.202', 2083],
  ['104.16.155.172', 2087],
  ['104.18.42.54', 443],
  ['172.67.160.1', 2053],
  ['104.21.16.1', 443],
  ['104.26.10.1', 2083],
  ['104.18.20.67', 2083],
  ['104.17.51.91', 2096],
  ['172.67.74.112', 2053],
  ['104.18.22.67', 443],
  ['104.18.42.54', 8443],
  ['104.19.50.29', 2053],
  ['172.67.73.112', 2053],
];

/**
 * 纯正 Cloudflare 官方全 TLS 节点池（16 条，443/2053/2083/2087/2096/8443）
 */
export const DEFAULT_TLS_ENDPOINTS: OptimalEndpoint[] = VERIFIED_CF_PAIRS.map(
  ([address, port], idx) => ({
    address,
    port,
    tls: true,
    label: `CF官方优选${idx + 1}`,
  })
);

/**
 * 生成写入用户 KV ADD.txt 的初始优选清单文本
 */
export function buildInitialKvAddText(): string {
  return DEFAULT_TLS_ENDPOINTS.map(
    (item) => `${item.address}:${item.port}#${item.label}`
  ).join('\n');
}

export interface StatelessSubPayload {
  /** 节点域名（如 node.example.ccwu.cc 或 xxx.pages.dev） */
  h: string;
  /** 节点 UUIDv4 */
  u: string;
  /** 传输路径（默认 /） */
  p: string;
  /** 订阅显示前缀 */
  n: string;
}

export function encodeStatelessSubConfig(payload: StatelessSubPayload): string {
  return encodeBase64Url(JSON.stringify(payload));
}

export function decodeStatelessSubConfig(encoded: string): StatelessSubPayload {
  const jsonText = decodeBase64Url(encoded);
  const parsed = JSON.parse(jsonText) as Partial<StatelessSubPayload>;
  if (!parsed.h || !parsed.u) {
    throw new Error('订阅参数不完整或已损坏');
  }
  return {
    h: String(parsed.h).trim(),
    u: String(parsed.u).trim(),
    p: parsed.p ? String(parsed.p) : '/',
    n: parsed.n ? String(parsed.n) : '',
  };
}

/**
 * 生成单条 VLESS + WS + TLS 节点链接（对齐 edgetunnel 原版格式）
 */
export function buildVlessUri(
  endpoint: OptimalEndpoint,
  host: string,
  uuid: string,
  path: string,
  prefixName: string
): string {
  const remark = encodeURIComponent(
    prefixName ? `${prefixName}-${endpoint.label}` : endpoint.label
  );
  const encodedPath = encodeURIComponent(path || '/');
  const encodedHost = encodeURIComponent(host);

  return `vless://${uuid}@${endpoint.address}:${endpoint.port}?security=tls&type=ws&host=${encodedHost}&fp=chrome&sni=${encodedHost}&path=${encodedPath}&encryption=none&alpn=#${remark}`;
}

/**
 * 生成 16 条全 TLS 节点 URI 列表
 */
export function buildNodeLinks(
  host: string,
  uuid: string,
  path = '/',
  prefixName = ''
): NodeOutputItem[] {
  return DEFAULT_TLS_ENDPOINTS.map((ep) => ({
    label: prefixName ? `${prefixName}-${ep.label}` : ep.label,
    address: ep.address,
    port: ep.port,
    tls: true,
    uri: buildVlessUri(ep, host, uuid, path, prefixName),
  }));
}

/**
 * 解析单行 vless:// 链接，用于直接展示 edgetunnel 原生订阅拉回的 16 个节点
 */
function parseVlessLine(uri: string, index: number): NodeOutputItem | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('vless://')) return null;
  try {
    const u = new URL(trimmed);
    const port = Number(u.port || 443);
    const address = u.hostname;
    const rawHash = u.hash ? u.hash.slice(1) : '';
    let label = `CF官方优选${index + 1}`;
    if (rawHash) {
      try {
        label = decodeURIComponent(rawHash);
      } catch {
        label = rawHash;
      }
    }
    const sec = (u.searchParams.get('security') || 'tls').toLowerCase();
    return {
      label,
      address,
      port,
      tls: sec !== 'none',
      uri: trimmed,
    };
  } catch {
    return null;
  }
}

/**
 * 尝试直连用户的 Pages 项目原生订阅接口，拉取原版 edgetunnel 实际输出的 16 条节点
 * （优先使用可用的 CF 官方 IP 绕过本地 DNS 污染，确保网页节点列表与客户端订阅 100% 一致）
 */
export async function fetchNativePagesNodes(
  host: string,
  subToken: string
): Promise<NodeOutputItem[] | null> {
  // 在 Cloudflare Pages / Workers 云端运行时可直接走标准 fetch 拉取，无本地 DNS 污染且不依赖 node:tls
  if (isCloudflareEdgeRuntime()) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(
        `https://${host}/sub?token=${encodeURIComponent(subToken)}&b64=1`,
        {
          headers: { 'User-Agent': 'v2rayN/6.0', Accept: '*/*' },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);
      if (resp.ok) {
        const body = (await resp.text()).trim();
        if (body) {
          const decoded = body.startsWith('vless://') ? body : decodeBase64Url(body);
          const parsed = decoded
            .split(/\r?\n/)
            .map((line, idx) => parseVlessLine(line, idx))
            .filter((item): item is NodeOutputItem => item !== null);
          if (parsed.length > 0) return parsed;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const tlsSpec = 'node:tls';
  let tlsMod: typeof import('node:tls');
  try {
    tlsMod = (await import(/* @vite-ignore */ tlsSpec)) as typeof import('node:tls');
  } catch {
    return null;
  }

  const probeIps = ['104.17.147.22', '104.17.176.174', '104.18.42.54'];

  for (const ip of probeIps) {
    try {
      const rawBody = await new Promise<string>((resolve, reject) => {
        const socket = tlsMod.connect({
          host: ip,
          port: 443,
          servername: host,
          rejectUnauthorized: false,
          timeout: 3500,
        });

        let data = '';
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error('timeout'));
        }, 4000);

        socket.on('secureConnect', () => {
          socket.write(
            [
              `GET /sub?token=${encodeURIComponent(subToken)}&b64=1 HTTP/1.1`,
              `Host: ${host}`,
              'User-Agent: v2rayN/6.0',
              'Accept: */*',
              'Connection: close',
              '',
              '',
            ].join('\r\n')
          );
        });

        socket.on('data', (chunk) => {
          data += chunk.toString('utf8');
        });

        socket.on('end', () => {
          clearTimeout(timer);
          resolve(data);
        });

        socket.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      const sepIdx = rawBody.indexOf('\r\n\r\n');
      if (sepIdx === -1) continue;
      const headers = rawBody.slice(0, sepIdx);
      if (!headers.split('\r\n')[0]?.includes('200')) continue;

      let body = rawBody.slice(sepIdx + 4);
      if (headers.toLowerCase().includes('transfer-encoding: chunked')) {
        // 标准 HTTP chunked 解码，防止订阅内容跨行导致截断
        let decodedBody = '';
        let pos = 0;
        while (pos < body.length) {
          const lineEnd = body.indexOf('\r\n', pos);
          if (lineEnd === -1) break;
          const sizeHex = body.slice(pos, lineEnd).split(';')[0].trim();
          const chunkSize = parseInt(sizeHex, 16);
          if (!Number.isFinite(chunkSize) || chunkSize <= 0) break;
          const chunkStart = lineEnd + 2;
          decodedBody += body.slice(chunkStart, chunkStart + chunkSize);
          pos = chunkStart + chunkSize + 2;
        }
        body = decodedBody.trim();
      } else {
        body = body.trim();
      }

      if (!body) continue;
      let decoded = body;
      if (!body.startsWith('vless://')) {
        decoded = decodeBase64Url(body);
      }

      const parsed = decoded
        .split(/\r?\n/)
        .map((line, idx) => parseVlessLine(line, idx))
        .filter((item): item is NodeOutputItem => item !== null);

      if (parsed.length > 0) {
        return parsed;
      }
    } catch {
      // 尝试下一个优选 IP
    }
  }

  return null;
}

/**
 * 生成 Base64 通用订阅内容（适配 v2rayN / v2rayNG / Shadowrocket / Nekobox 等）
 */
export function generateBase64Subscription(payload: StatelessSubPayload): string {
  const links = buildNodeLinks(payload.h, payload.u, payload.p, payload.n);
  return encodeBase64Utf8(links.map((item) => item.uri).join('\n'));
}

/**
 * 生成 Clash Meta / Mihomo / FlClash 兼容 YAML 配置
 */
export function generateClashYaml(payload: StatelessSubPayload): string {
  const proxies = DEFAULT_TLS_ENDPOINTS.map((ep) => {
    const nodeName = payload.n ? `${payload.n}-${ep.label}` : ep.label;
    return [
      `  - name: "${nodeName}"`,
      `    type: vless`,
      `    server: ${ep.address}`,
      `    port: ${ep.port}`,
      `    uuid: ${payload.u}`,
      `    network: ws`,
      `    tls: true`,
      `    udp: true`,
      `    servername: ${payload.h}`,
      `    client-fingerprint: chrome`,
      `    ws-opts:`,
      `      path: "${payload.p || '/'}"`,
      `      headers:`,
      `        Host: ${payload.h}`,
    ].join('\n');
  });

  const nodeNamesYaml = DEFAULT_TLS_ENDPOINTS
    .map((ep) => `      - "${payload.n ? `${payload.n}-${ep.label}` : ep.label}"`)
    .join('\n');

  return `# 由 CF Edge Wizard 自动生成的 Clash Meta (Mihomo / FlClash) 订阅配置
mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
ipv6: false

proxies:
${proxies.join('\n')}

proxy-groups:
  - name: "节点选择"
    type: select
    proxies:
      - "自动测速"
${nodeNamesYaml}
      - DIRECT

  - name: "自动测速"
    type: url-test
    url: http://www.gstatic.com/generate_204
    interval: 300
    tolerance: 50
    proxies:
${nodeNamesYaml}

rules:
  - DOMAIN-SUFFIX,local,DIRECT
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve
  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
  - MATCH,节点选择
`;
}

/**
 * 生成全版本兼容的 Sing-box 客户端标准 JSON 配置
 */
export function generateSingboxJson(payload: StatelessSubPayload): string {
  const outbounds = DEFAULT_TLS_ENDPOINTS.map((ep) => ({
    type: 'vless',
    tag: payload.n ? `${payload.n}-${ep.label}` : ep.label,
    server: ep.address,
    server_port: ep.port,
    uuid: payload.u,
    tls: {
      enabled: true,
      server_name: payload.h,
      utls: {
        enabled: true,
        fingerprint: 'chrome',
      },
    },
    transport: {
      type: 'ws',
      path: payload.p || '/',
      headers: {
        Host: payload.h,
      },
    },
  }));

  const tags = outbounds.map((o) => String(o.tag));

  const config = {
    log: { level: 'info' },
    dns: {
      servers: [
        { tag: 'dns_direct', address: '223.5.5.5', detour: 'direct' },
        { tag: 'dns_proxy', address: 'https://1.1.1.1/dns-query', detour: '节点选择' },
      ],
      final: 'dns_proxy',
    },
    inbounds: [
      {
        type: 'mixed',
        tag: 'mixed-in',
        listen: '127.0.0.1',
        listen_port: 2080,
      },
    ],
    outbounds: [
      {
        type: 'selector',
        tag: '节点选择',
        outbounds: ['自动测速', ...tags, 'direct'],
        default: '自动测速',
      },
      {
        type: 'urltest',
        tag: '自动测速',
        outbounds: tags,
        url: 'http://www.gstatic.com/generate_204',
        interval: '5m',
      },
      ...outbounds,
      { type: 'direct', tag: 'direct' },
    ],
    route: {
      rules: [
        { protocol: 'dns', action: 'hijack-dns' },
        { ip_is_private: true, outbound: 'direct' },
      ],
      final: '节点选择',
      auto_detect_interface: true,
    },
  };

  return JSON.stringify(config, null, 2);
}
