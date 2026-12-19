/**
 * 入口门槛配置解析与 X 帖子链接字段校验（纯前端引导，不触发 X 平台接口抓取）
 */

export interface GateConfig {
  enabled: boolean;
  handle: string;
  allowedPostIds: string[];
  versionKey: string;
}

const GATE_STORAGE_KEY = 'aurora_harbor_gate_v1';

const ALLOWED_X_DOMAINS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
]);

/** 默认启用的引导 X 账号（可通过环境变量 VITE_GATE_HANDLE 覆盖，或设为 off 关闭） */
export const DEFAULT_GATE_HANDLE = 'GaryLee1314';

/**
 * 解析环境变量构造门禁配置（默认启用 DEFAULT_GATE_HANDLE；设为 off / false / none 可关闭）
 */
export function parseGateConfig(
  rawHandle?: string,
  rawPostIds?: string
): GateConfig {
  const cleanedRaw = (rawHandle || '').trim();
  const lowerRaw = cleanedRaw.toLowerCase();
  if (lowerRaw === 'off' || lowerRaw === 'false' || lowerRaw === 'none') {
    return { enabled: false, handle: '', allowedPostIds: [], versionKey: '' };
  }

  const handle = (cleanedRaw || DEFAULT_GATE_HANDLE).replace(/^@+/, '');
  const allowedPostIds = (rawPostIds || '')
    .split(/[,，\s]+/)
    .map((id) => id.trim())
    .filter((id) => /^\d{10,25}$/.test(id));

  const versionKey = `${handle.toLowerCase()}:${allowedPostIds.join(',')}`;
  return {
    enabled: true,
    handle,
    allowedPostIds,
    versionKey,
  };
}

export interface GateValidationResult {
  valid: boolean;
  reason?: string;
  matchedPostId?: string;
}

/**
 * 严格校验用户粘贴的 X 帖子分享链接字段：
 * 1. 域名必须为合法 X / Twitter 域名
 * 2. 路径必须包含 /status/<数字帖子ID>（兼容 /<handle>/status/<id> 与 /i/status/<id>、/i/web/status/<id>）
 * 3. 若配置了指定帖子 ID，必须精确命中其中之一；且若链接带用户名，必须匹配作者账号
 */
export function validateGatePostUrl(
  rawInput: string,
  config: Pick<GateConfig, 'handle' | 'allowedPostIds'>,
  lang: 'zh' | 'en' = 'zh'
): GateValidationResult {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      reason: t('请粘贴原帖子的完整分享链接', 'Please paste the post share URL'),
    };
  }

  const normalizedUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return {
      valid: false,
      reason: t(
        '链接格式不正确，请从 X 帖子点击「分享 → 复制链接」后再粘贴',
        'Invalid URL format. Please copy the link directly from the X post.'
      ),
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_DOMAINS.has(hostname)) {
    return {
      valid: false,
      reason: t(
        '请粘贴 x.com 或 twitter.com 的帖子链接',
        'Please paste a valid x.com or twitter.com post URL.'
      ),
    };
  }

  // 兼容 /GaryLee1314/status/123456、/i/status/123456、/i/web/status/123456
  const match = parsed.pathname.match(
    /^\/(?:(i\/web|i)|([A-Za-z0-9_]{1,30}))\/status\/(\d{10,25})(?:\/|$)/i
  );

  if (!match) {
    return {
      valid: false,
      reason: t(
        '未识别到有效的帖子 ID，请复制包含 /status/数字 的完整帖子链接',
        'Post ID not found. Make sure the URL contains /status/<post_id>.'
      ),
    };
  }

  const isGenericPath = Boolean(match[1]);
  const pathHandle = (match[2] || '').toLowerCase();
  const postId = match[3];
  const requiredHandle = config.handle.trim().toLowerCase();

  if (!isGenericPath && requiredHandle && pathHandle !== requiredHandle) {
    return {
      valid: false,
      reason: t(
        `请粘贴作者 @${config.handle} 发布的对应帖子链接`,
        `Please paste a post link from @${config.handle}.`
      ),
    };
  }

  if (
    config.allowedPostIds.length > 0 &&
    !config.allowedPostIds.includes(postId)
  ) {
    return {
      valid: false,
      reason: t(
        '该链接不是指定的介绍原帖，请复制对应介绍帖子的链接再试',
        'This post does not match the required announcement post ID.'
      ),
    };
  }

  // 若未指定固定帖子 ID，但用户粘贴的是通用 /i/status/... 链接且无法判断作者时，仍要求包含作者用户名
  if (config.allowedPostIds.length === 0 && isGenericPath && requiredHandle) {
    return {
      valid: false,
      reason: t(
        `请直接从 @${config.handle} 的帖子页复制包含作者用户名的帖子链接`,
        `Please copy the post link containing @${config.handle} from the post page.`
      ),
    };
  }

  return { valid: true, matchedPostId: postId };
}

export function isGateUnlocked(config: GateConfig): boolean {
  if (!config.enabled) return true;
  try {
    const raw = localStorage.getItem(GATE_STORAGE_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { versionKey?: string };
    return saved.versionKey === config.versionKey;
  } catch {
    return false;
  }
}

export function saveGateUnlocked(config: GateConfig): void {
  try {
    localStorage.setItem(
      GATE_STORAGE_KEY,
      JSON.stringify({
        versionKey: config.versionKey,
        unlockedAt: Date.now(),
      })
    );
  } catch {
    // ignore
  }
}
