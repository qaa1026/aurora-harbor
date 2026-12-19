/**
 * 真实 VLESS over WebSocket (+ TLS) 端到端代理连通性测速器
 * 改进：
 * 1. 分批并发探测（每次 4 个），避免 16 个冷启动 TLS 握手同时抢占连接导致延迟虚高或误超时
 * 2. 精准计测已建立隧道后的真实代理 HTTP RTT（对齐 Clash / v2rayN URL-Test 口径）
 */

import {
  createSafeDnsLookup,
  isAllowedHostname,
  isAllowedProbeTarget,
  isCloudflareEdgeRuntime,
} from './security.ts';

export interface NodeTestTarget {
  label: string;
  address: string;
  port: number;
  tls: boolean;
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

function encodeClientBinaryFrame(payload: Uint8Array): Uint8Array {
  const maskKey = new Uint8Array(4);
  crypto.getRandomValues(maskKey);

  let headerLen = 2 + 4;
  if (payload.length >= 126 && payload.length <= 65535) {
    headerLen = 4 + 4;
  } else if (payload.length > 65535) {
    headerLen = 10 + 4;
  }

  const frame = new Uint8Array(headerLen + payload.length);
  frame[0] = 0x82;

  let offset = 2;
  if (payload.length < 126) {
    frame[1] = 0x80 | payload.length;
  } else if (payload.length <= 65535) {
    frame[1] = 0x80 | 126;
    frame[2] = (payload.length >> 8) & 0xff;
    frame[3] = payload.length & 0xff;
    offset = 4;
  } else {
    frame[1] = 0x80 | 127;
    const len = payload.length;
    frame[6] = (len >>> 24) & 0xff;
    frame[7] = (len >>> 16) & 0xff;
    frame[8] = (len >>> 8) & 0xff;
    frame[9] = len & 0xff;
    offset = 10;
  }

  frame.set(maskKey, offset);
  offset += 4;

  for (let i = 0; i < payload.length; i++) {
    frame[offset + i] = payload[i] ^ maskKey[i % 4];
  }
  return frame;
}

function tryDecodeServerFrame(buf: Uint8Array): { opcode: number; payload: Uint8Array } | null {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;

  if (len === 126) {
    if (buf.length < 4) return null;
    len = (buf[2] << 8) | buf[3];
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = (buf[6] << 24) | (buf[7] << 16) | (buf[8] << 8) | buf[9];
    offset = 10;
  }

  const maskOffset = masked ? 4 : 0;
  if (buf.length < offset + maskOffset + len) return null;
  const payload = buf.slice(offset + maskOffset, offset + maskOffset + len);
  return { opcode, payload };
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '').toLowerCase();
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function buildVlessProbePacket(uuid: string): Uint8Array {
  const encoder = new TextEncoder();
  const uuidBytes = uuidToBytes(uuid);
  const targetHost = encoder.encode('www.gstatic.com');
  const httpPayload = encoder.encode(
    'GET /generate_204 HTTP/1.1\r\nHost: www.gstatic.com\r\nConnection: close\r\n\r\n'
  );

  const packet = new Uint8Array(
    1 + 16 + 1 + 1 + 2 + 1 + 1 + targetHost.length + httpPayload.length
  );
  let pos = 0;
  packet[pos++] = 0;
  packet.set(uuidBytes, pos);
  pos += 16;
  packet[pos++] = 0;
  packet[pos++] = 1;
  packet[pos++] = 0;
  packet[pos++] = 80;
  packet[pos++] = 2;
  packet[pos++] = targetHost.length;
  packet.set(targetHost, pos);
  pos += targetHost.length;
  packet.set(httpPayload, pos);
  return packet;
}

function concatUint8(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(a.length + b.length));
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function findHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a && buf[i + 2] === 0x0d && buf[i + 3] === 0x0a) {
      return i + 4;
    }
  }
  return -1;
}

async function loadSafeNodeNetwork() {
  const netSpec = 'node:net';
  const tlsSpec = 'node:tls';
  const dnsSpec = 'node:dns';
  const [netMod, tlsMod, dnsMod] = (await Promise.all([
    import(/* @vite-ignore */ netSpec),
    import(/* @vite-ignore */ tlsSpec),
    import(/* @vite-ignore */ dnsSpec),
  ])) as [
    typeof import('node:net'),
    typeof import('node:tls'),
    typeof import('node:dns'),
  ];
  return { netMod, tlsMod, safeLookup: createSafeDnsLookup(dnsMod) };
}

/**
 * 纯 TLS + HTTP 探针：用于探测指定 SNI（如目标域名明文 SNI 或 cloudflare-ech.com）是否可达及真实往返 RTT
 */
export async function probeTlsHttpRtt(
  address: string,
  port: number,
  sniHost: string
): Promise<{ ok: boolean; latencyMs: number | null; errorCode?: string; errorMsg?: string }> {
  if (isCloudflareEdgeRuntime()) {
    return {
      ok: false,
      latencyMs: null,
      errorCode: 'EEDGE_UNSUPPORTED',
      errorMsg: '云端边缘环境不支持直连指定优选 IP 的原始 TLS 探测',
    };
  }

  if (!isAllowedProbeTarget(address, port) || !isAllowedHostname(sniHost)) {
    return {
      ok: false,
      latencyMs: null,
      errorCode: 'ESSRF_BLOCKED',
      errorMsg: '目标地址或端口不在允许的公网代理范围内',
    };
  }

  let tlsMod: typeof import('node:tls');
  let safeLookup: ReturnType<typeof createSafeDnsLookup>;
  try {
    ({ tlsMod, safeLookup } = await loadSafeNodeNetwork());
  } catch {
    return { ok: false, latencyMs: null, errorMsg: '当前运行环境不支持直连指定 IP 探测' };
  }

  return await new Promise((resolve) => {
    let settled = false;
    let httpStartAt = 0;

    let socket: import('node:net').Socket | null = null;
    const finish = (
      ok: boolean,
      latencyMs: number | null,
      errorCode?: string,
      errorMsg?: string
    ) => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, latencyMs, errorCode, errorMsg });
    };

    const timer = setTimeout(() => {
      finish(false, null, 'ETIMEDOUT', '连接超时');
    }, 5000);

    try {
      socket = tlsMod.connect({
        host: address,
        port,
        servername: sniHost,
        rejectUnauthorized: false,
        lookup: safeLookup as unknown as import('node:net').LookupFunction,
        timeout: 4500,
      });
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : 'TLS 建连不被当前运行时支持';
      finish(false, null, 'ERR_TLS_INIT', msg);
      return;
    }

    socket.on('secureConnect', () => {
      httpStartAt = Date.now();
      socket.write(
        `HEAD /cdn-cgi/trace HTTP/1.1\r\nHost: ${sniHost}\r\nConnection: close\r\n\r\n`
      );
    });

    socket.on('data', () => {
      clearTimeout(timer);
      const rtt = httpStartAt > 0 ? Math.max(1, Date.now() - httpStartAt) : 1;
      finish(true, rtt);
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      finish(false, null, err.code || 'ERR', err.message);
    });

    socket.on('timeout', () => {
      clearTimeout(timer);
      finish(false, null, 'ETIMEDOUT', 'TCP 连接超时');
    });
  });
}

/**
 * 限制并发执行测速任务，防止 TLS 握手并发拥堵拖慢延迟；
 * 若所有节点均因当前网络明文 SNI 被阻断 (ECONNRESET) 导致失败，自动切换为 ECH 外层通道测速，
 * 并以 mode: 'ech' 明确标注，反映支持 ECH 客户端下的真实可用节点与优选延迟。
 */
export async function testNodesWithConcurrency(
  targets: NodeTestTarget[],
  host: string,
  uuid: string,
  path = '/',
  concurrency = 4
): Promise<NodeTestResult[]> {
  const results: NodeTestResult[] = new Array(targets.length);
  let cursor = 0;

  async function directWorker() {
    while (cursor < targets.length) {
      const idx = cursor++;
      results[idx] = await testSingleNode(targets[idx], host, uuid, path);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, () => directWorker())
  );

  // 检查是否完全因明文 SNI 被网络 RST 重置或丢包超时（如部分免费后缀被阻断），且非认证失败
  const okCount = results.filter((r) => r.ok).length;
  const hasSniReset = results.some((r) => !r.ok && r.detail.includes('TLS 被阻断'));
  const hasTimeoutOnly =
    okCount === 0 &&
    results.every((r) => !r.ok && (r.detail.includes('TLS 被阻断') || r.detail.includes('超时')));

  const fallbackIndices = results
    .map((r, i) =>
      !r.ok && (r.detail.includes('TLS 被阻断') || r.detail.includes('超时')) ? i : -1
    )
    .filter((i) => i !== -1);

  if (okCount === 0 && (hasSniReset || hasTimeoutOnly) && fallbackIndices.length > 0) {
    // 验证 cloudflare-ech.com 在当前网络是否畅通；若畅通，说明是目标域名明文 SNI 受限，改测 ECH 外层优选延迟
    const firstProbe = await probeTlsHttpRtt(
      targets[fallbackIndices[0]].address,
      targets[fallbackIndices[0]].port,
      'cloudflare-ech.com'
    );
    if (firstProbe.ok) {
      const firstIdx = fallbackIndices[0];
      results[firstIdx] = {
        ...targets[firstIdx],
        ok: true,
        mode: 'ech',
        latencyMs: firstProbe.latencyMs,
        detail: 'ECH 外层通道可用（当前网络阻断明文 SNI，请使用支持 ECH 客户端）',
      };

      const remaining = fallbackIndices.slice(1);
      let echCursor = 0;
      async function echWorker() {
        while (echCursor < remaining.length) {
          const i = remaining[echCursor++];
          const t = targets[i];
          const r = await probeTlsHttpRtt(t.address, t.port, 'cloudflare-ech.com');
          if (r.ok) {
            results[i] = {
              ...t,
              ok: true,
              mode: 'ech',
              latencyMs: r.latencyMs,
              detail: 'ECH 外层通道可用（当前网络阻断明文 SNI，请使用支持 ECH 客户端）',
            };
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(concurrency, remaining.length) }, () => echWorker())
      );
    }
  }

  return results;
}

/**
 * 对单个节点执行真实 VLESS + WS (+ TLS) 代理穿透探测
 */
export async function testSingleNode(
  target: NodeTestTarget,
  host: string,
  uuid: string,
  path = '/'
): Promise<NodeTestResult> {
  if (isCloudflareEdgeRuntime()) {
    return {
      ...target,
      ok: false,
      latencyMs: null,
      detail: '当前网页运行在 Cloudflare 云端，请直接导入客户端后测速',
    };
  }

  if (!isAllowedProbeTarget(target.address, target.port) || !isAllowedHostname(host)) {
    return {
      ...target,
      ok: false,
      latencyMs: null,
      detail: '目标节点地址或端口不符合公网安全白名单规范',
    };
  }

  let netMod: typeof import('node:net');
  let tlsMod: typeof import('node:tls');
  let safeLookup: ReturnType<typeof createSafeDnsLookup>;
  try {
    ({ netMod, tlsMod, safeLookup } = await loadSafeNodeNetwork());
  } catch {
    return {
      ...target,
      ok: false,
      latencyMs: null,
      detail: '当前环境不支持直连指定 IP 探测，请直接导入客户端使用',
    };
  }

  return await new Promise<NodeTestResult>((resolve) => {
    let settled = false;
    let proxyStartAt = 0;

    let socket: import('node:net').Socket | null = null;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      const rtt = ok && proxyStartAt > 0 ? Math.max(1, Date.now() - proxyStartAt) : null;
      resolve({
        ...target,
        ok,
        mode: ok ? 'direct' : undefined,
        latencyMs: rtt,
        detail,
      });
    };

    let recvBuffer = new Uint8Array(0);
    let wsHandshaked = false;

    const timer = setTimeout(() => {
      finish(false, '连接超时');
    }, 6000);

    try {
      socket = target.tls
        ? tlsMod.connect({
            host: target.address,
            port: target.port,
            servername: host,
            rejectUnauthorized: false,
            lookup: safeLookup as unknown as import('node:net').LookupFunction,
            timeout: 5000,
          })
        : netMod.connect({
            host: target.address,
            port: target.port,
            lookup: safeLookup as unknown as import('node:net').LookupFunction,
            timeout: 5000,
          });
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : '当前环境不支持原始 TLS 探测';
      finish(false, `当前环境不支持网页测速（${msg}），请导入客户端使用`);
      return;
    }

    const onConnected = () => {
      const wsKey = btoa(
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          String.fromCharCode(b)
        ).join('')
      );
      const req = [
        `GET ${path || '/'} HTTP/1.1`,
        `Host: ${host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    };

    socket.on(target.tls ? 'secureConnect' : 'connect', onConnected);

    socket.on('data', (chunk: Uint8Array) => {
      recvBuffer = concatUint8(recvBuffer, new Uint8Array(chunk));

      if (!wsHandshaked) {
        const headerEnd = findHeaderEnd(recvBuffer);
        if (headerEnd === -1) return;

        const headerText = new TextDecoder().decode(recvBuffer.slice(0, headerEnd));
        const statusLine = headerText.split('\r\n')[0] || '';

        if (!statusLine.includes('101')) {
          clearTimeout(timer);
          const bodyPreview = new TextDecoder()
            .decode(recvBuffer.slice(headerEnd, headerEnd + 200))
            .trim();
          if (statusLine.includes('404')) {
            finish(false, `节点域名未就绪 (${statusLine})`);
          } else if (statusLine.includes('403')) {
            finish(false, `优选 IP 受限 (${statusLine})`);
          } else if (statusLine.includes('500') || bodyPreview.includes('1101')) {
            finish(false, `线上报错 (${statusLine})`);
          } else {
            finish(false, `握手被拒 (${statusLine})`);
          }
          return;
        }

        wsHandshaked = true;
        recvBuffer = recvBuffer.slice(headerEnd);

        // 从发送代理探测包那一刻开始计测真实代理往返延迟（与客户端 URL-Test 口径一致）
        proxyStartAt = Date.now();
        const vlessPacket = buildVlessProbePacket(uuid);
        socket.write(encodeClientBinaryFrame(vlessPacket));
      }

      if (wsHandshaked && recvBuffer.length > 0) {
        const frame = tryDecodeServerFrame(recvBuffer);
        if (!frame) return;

        if (frame.opcode === 0x08) {
          clearTimeout(timer);
          finish(false, 'UUID 不匹配');
          return;
        }

        if (frame.opcode === 0x02 && frame.payload.length >= 2) {
          clearTimeout(timer);
          const text = new TextDecoder().decode(frame.payload.slice(2));
          if (text.includes('204') || text.includes('HTTP/1.1')) {
            finish(true, `代理穿透正常 (${text.split('\r\n')[0]})`);
          } else {
            finish(true, '已收到代理响应');
          }
        }
      }
    });

    socket.on('error', (err: Error) => {
      clearTimeout(timer);
      if (err.message.includes('ECONNRESET')) {
        finish(
          false,
          target.tls
            ? 'TLS 被阻断（若刚绑域名请等证书生效，或客户端开启 ECH）'
            : '连接被重置'
        );
      } else {
        finish(false, `连接异常 (${err.message})`);
      }
    });

    socket.on('timeout', () => {
      clearTimeout(timer);
      finish(false, 'TCP 连接超时');
    });
  });
}
