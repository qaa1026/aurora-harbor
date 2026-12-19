import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import {
  bindCustomDomainApi,
  buildPrefilledTokenUrl,
  checkDomainHealthApi,
  DeployResultData,
  DomainHealthReport,
  NodeTestResult,
  testNodesConnectivityApi,
  toBase64Utf8,
} from '../lib/api';
import { useLang } from '../lib/i18n';
import { QrCodeModal } from './QrCodeModal';

interface StepResultPanelProps {
  token: string;
  canManageZones: boolean;
  initialResult: DeployResultData;
  onResultChange?: (next: DeployResultData) => void;
  onResetAll: () => void;
}

const CopyButton: React.FC<{
  text: string;
  label?: string;
  primary?: boolean;
}> = ({ text, label, primary = false }) => {
  const { t } = useLang();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
        primary
          ? 'bg-orange-500 text-white hover:bg-orange-400'
          : 'border border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/[0.1]'
      }`}
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 text-emerald-300" />
          {t('已复制', 'Copied')}
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5" />
          {label || t('复制', 'Copy')}
        </>
      )}
    </button>
  );
};

/**
 * 第三步：扫码/导入客户端 + 可选绑域名 + 节点测速（支持中英文）
 */
export const StepResultPanel: React.FC<StepResultPanelProps> = ({
  token,
  canManageZones,
  initialResult,
  onResultChange,
}) => {
  const { t } = useLang();
  const [result, setResultState] = useState<DeployResultData>(initialResult);
  const setResult = (
    updater: DeployResultData | ((prev: DeployResultData) => DeployResultData)
  ) => {
    setResultState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      onResultChange?.(next);
      return next;
    });
  };

  const [showMoreSubs, setShowMoreSubs] = useState(false);
  const [showNodes, setShowNodes] = useState(true);
  const [testingNodes, setTestingNodes] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, NodeTestResult>>({});
  const [testError, setTestError] = useState<string | null>(null);
  const [qrState, setQrState] = useState<{
    open: boolean;
    title: string;
    subtitle?: string;
    value: string;
  }>({ open: false, title: '', value: '' });

  // 域名绑定与实时激活诊断状态
  const [zoneRootInput, setZoneRootInput] = useState(
    initialResult.domainBinding?.zoneName || ''
  );
  const [bindTokenInput, setBindTokenInput] = useState(token);
  const [bindingLoading, setBindingLoading] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const [bindNotice, setBindNotice] = useState<string | null>(null);
  const [domainHealth, setDomainHealth] = useState<DomainHealthReport | null>(
    initialResult.domainBinding?.domainHealth || null
  );
  const [checkingDomain, setCheckingDomain] = useState(false);

  const runDomainHealthCheck = useCallback(
    async (retryValidation = false) => {
      const targetHost = result.domainBinding?.bound
        ? result.domainBinding.hostname
        : '';
      if (!targetHost) return null;
      setCheckingDomain(true);
      try {
        const report = await checkDomainHealthApi({
          host: targetHost,
          token: bindTokenInput || token || undefined,
          accountId: result.accountId || undefined,
          projectName: result.projectName || undefined,
          pagesDevDomain: result.pagesDevDomain || undefined,
          nodeUuid: result.credentials.uuid,
          retryValidation,
        });
        setDomainHealth(report);
        return report;
      } catch {
        return null;
      } finally {
        setCheckingDomain(false);
      }
    },
    [
      result.domainBinding,
      result.accountId,
      result.projectName,
      result.pagesDevDomain,
      result.credentials.uuid,
      bindTokenInput,
      token,
    ]
  );

  useEffect(() => {
    if (!result.domainBinding?.bound) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;

    async function poll() {
      if (cancelled) return;
      const latest = await runDomainHealthCheck(attempts % 3 === 1);
      attempts += 1;
      if (
        !cancelled &&
        latest &&
        (latest.readyState === 'ssl_pending' || latest.readyState === 'checking') &&
        attempts < 36
      ) {
        timer = setTimeout(poll, 5000);
      }
    }

    if (
      !domainHealth ||
      domainHealth.readyState === 'ssl_pending' ||
      domainHealth.readyState === 'checking'
    ) {
      poll();
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [result.domainBinding?.bound, result.domainBinding?.hostname]);

  const clashDeepLink = `clash://install-config?url=${encodeURIComponent(
    result.subscriptions.statelessClashUrl
  )}&name=${encodeURIComponent(result.projectName || 'AuroraHarbor')}`;

  const shadowrocketSubLink = `shadowrocket://add/sub://${toBase64Utf8(
    result.subscriptions.statelessBase64Url
  )}?remark=${encodeURIComponent(result.projectName || 'AuroraHarbor')}`;

  const v2rayNgDeepLink = `v2rayng://install-sub?url=${encodeURIComponent(
    result.subscriptions.statelessBase64Url
  )}&name=${encodeURIComponent(result.projectName || 'AuroraHarbor')}`;

  const sortedNodes = useMemo(() => {
    if (Object.keys(testResults).length === 0) return result.nodes;
    return [...result.nodes].sort((a, b) => {
      const ra = testResults[`${a.address}:${a.port}`];
      const rb = testResults[`${b.address}:${b.port}`];
      const la = ra?.ok && ra.latencyMs !== null ? ra.latencyMs : Number.MAX_SAFE_INTEGER;
      const lb = rb?.ok && rb.latencyMs !== null ? rb.latencyMs : Number.MAX_SAFE_INTEGER;
      return la - lb;
    });
  }, [result.nodes, testResults]);

  const okCount = useMemo(
    () => Object.values(testResults).filter((v) => v.ok).length,
    [testResults]
  );

  const echOnlyCount = useMemo(
    () => Object.values(testResults).filter((v) => v.ok && v.mode === 'ech').length,
    [testResults]
  );

  async function handleRunConnectivityTest() {
    setTestingNodes(true);
    setTestError(null);
    try {
      const list = await testNodesConnectivityApi({
        host: result.activeHost,
        uuid: result.credentials.uuid,
        nodes: result.nodes.map((n) => ({
          label: n.label,
          address: n.address,
          port: n.port,
          tls: n.tls,
        })),
      });
      const map: Record<string, NodeTestResult> = {};
      for (const item of list) {
        map[`${item.address}:${item.port}`] = item;
      }
      setTestResults(map);
    } catch (err) {
      setTestError(
        err instanceof Error
          ? err.message
          : t('测速失败', 'Connectivity test failed')
      );
    } finally {
      setTestingNodes(false);
    }
  }

  async function handleBindDomain(e: React.FormEvent) {
    e.preventDefault();
    setBindError(null);
    setBindNotice(null);
    if (!result.accountId || !result.projectName) {
      setBindError(
        t(
          '免授权模式无法修改线上域名，请点右上角「重新搭建」后验证授权码。',
          'Token is required to bind a domain. Click "Start Over" to verify your token.'
        )
      );
      return;
    }

    const cleanZone = (zoneRootInput || result.domainBinding?.zoneName || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split(':')[0];

    if (!cleanZone || !cleanZone.includes('.')) {
      setBindError(
        t(
          '请输入有效的域名，例如 myname.ccwu.cc',
          'Please enter a valid domain, e.g. myname.ccwu.cc'
        )
      );
      return;
    }

    if (!bindTokenInput.trim()) {
      setBindError(
        t(
          '请先在上方输入框粘贴含域名权限的 Cloudflare 授权码（API Token）。',
          'Please paste a Cloudflare API Token with DNS permissions above first.'
        )
      );
      return;
    }

    const freeSecondLevelSuffixes = [
      '.ccwu.cc',
      '.cc.cd',
      '.us.kg',
      '.dpdns.org',
      '.de5.net',
      '.eu.org',
      '.qzz.io',
      '.xx.kg',
    ];
    const isThreePartFreeRoot =
      cleanZone.split('.').length === 3 &&
      freeSecondLevelSuffixes.some((suffix) => cleanZone.endsWith(suffix));
    const fullHostname =
      cleanZone.split('.').length >= 3 && !isThreePartFreeRoot
        ? cleanZone
        : `node.${cleanZone}`;

    setBindingLoading(true);
    try {
      const resp = await bindCustomDomainApi({
        token: bindTokenInput,
        accountId: result.accountId,
        projectName: result.projectName,
        pagesDevDomain: result.pagesDevDomain,
        hostname: fullHostname,
        zoneRoot: cleanZone,
        nodeUuid: result.credentials.uuid,
        quickSubKey: result.credentials.quickSubKey,
      });

      if (resp.domainBinding.bound) {
        setTestResults({});
        setBindNotice(null);
        setDomainHealth(resp.domainBinding.domainHealth || null);
      } else if (resp.domainBinding.status === 'pending_ns') {
        const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        setBindNotice(
          `[${nowStr}] ${
            resp.domainBinding.message ||
            t(
              'NS 暂未生效，请确认已在域名网站保存上述两条 NS 地址后等待 1~5 分钟再重试。',
              'Nameservers are not active yet. Please wait 1–5 min after saving them and try again.'
            )
          }`
        );
      }

      setResult((prev) => ({
        ...prev,
        activeHost: resp.domainBinding.bound
          ? resp.domainBinding.hostname
          : prev.activeHost,
        isPublicSubdomain: resp.domainBinding.bound ? false : prev.isPublicSubdomain,
        domainBinding: resp.domainBinding,
        credentials: resp.adminUrl
          ? { ...prev.credentials, adminUrl: resp.adminUrl }
          : prev.credentials,
        subscriptions: resp.subscriptions || prev.subscriptions,
        nodes: resp.nodes || prev.nodes,
      }));
    } catch (err) {
      setBindError(
        err instanceof Error ? err.message : t('绑定失败', 'Binding failed')
      );
    } finally {
      setBindingLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* 1. 核心结果与客户端一键使用 */}
      <div className="rounded-2xl border border-emerald-500/30 bg-[#0d121d] p-6 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                {t('节点搭建成功', 'Deployment Ready')}
              </h2>
              <p className="text-xs text-slate-400">
                {t('当前地址：', 'Host: ')}
                <code className="text-emerald-300">{result.activeHost}</code>
              </p>
            </div>
          </div>

          <a
            href={result.credentials.adminUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/[0.08]"
          >
            {t('打开管理后台', 'Admin Panel')}
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>

        {/* 后台密码一行（UUID 已收进下方折叠区，保持首屏清爽） */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#07090f] px-4 py-2.5 text-xs text-slate-400">
          <span>
            {t('后台密码：', 'Admin Password: ')}
            <code className="font-mono text-orange-300">
              {result.credentials.adminPassword}
            </code>
          </span>
          <CopyButton
            text={result.credentials.adminPassword}
            label={t('复制密码', 'Copy Password')}
          />
        </div>

        {/* 若绑定的域名尚待证书生效或当前网络阻断明文 SNI，用极简一行提示 */}
        {result.domainBinding?.bound &&
          (domainHealth?.readyState === 'ssl_pending' ||
            domainHealth?.readyState === 'checking') && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
              <span>
                {t(
                  `${domainHealth.headline}（可先等待或点击右侧重检）`,
                  `${domainHealth.headline} (Wait briefly or re-check)`
                )}
              </span>
              <button
                type="button"
                disabled={checkingDomain}
                onClick={() => runDomainHealthCheck(true)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-100 underline disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3 w-3 ${checkingDomain ? 'animate-spin' : ''}`}
                />
                {checkingDomain
                  ? t('检测中...', 'Checking...')
                  : t('重检状态', 'Re-check')}
              </button>
            </div>
          )}

        {result.domainBinding?.bound && domainHealth?.readyState === 'sni_blocked' && (
          <p className="mt-3 text-xs text-sky-300/90">
            {t(
              '提示：当前网络拦截了该后缀明文域名，已默认开启 ECH 可直接导入客户端使用；浏览器打开「管理后台」前请先开启代理。',
              'Note: Plain SNI for this domain suffix is restricted locally. ECH is enabled for clients; turn on your proxy before opening the Admin Panel in a browser.'
            )}
          </p>
        )}

        {/* 最常用的客户端动作按钮 */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <button
            type="button"
            onClick={() =>
              setQrState({
                open: true,
                title: t('手机扫码导入订阅', 'Scan QR Code'),
                subtitle: t(
                  '使用小火箭 / v2rayNG / Nekobox 扫一扫即可导入',
                  'Scan with Shadowrocket / v2rayNG / Nekobox'
                ),
                value: result.subscriptions.workerQuickUrl,
              })
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-orange-500 px-3 py-3 text-xs font-semibold text-white shadow-lg shadow-orange-500/20 transition hover:bg-orange-400"
          >
            <QrCode className="h-4 w-4" />
            {t('扫码导入手机', 'Scan QR Code')}
          </button>
          <a
            href={clashDeepLink}
            className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-slate-200 transition hover:bg-white/[0.1]"
          >
            {t('导入 Clash', 'Import Clash')}
          </a>
          <a
            href={shadowrocketSubLink}
            className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-slate-200 transition hover:bg-white/[0.1]"
          >
            {t('导入小火箭', 'Shadowrocket')}
          </a>
          <a
            href={v2rayNgDeepLink}
            className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-slate-200 transition hover:bg-white/[0.1]"
          >
            {t('导入 v2rayNG', 'v2rayNG')}
          </a>
        </div>

        {/* 主订阅链接 */}
        <div className="mt-4 flex flex-col justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#07090f] p-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-slate-300">
              {t(
                '通用订阅地址（支持所有客户端直接添加）',
                'Universal Subscription URL (All Clients)'
              )}
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
              {result.subscriptions.workerQuickUrl}
            </p>
          </div>
          <CopyButton
            text={result.subscriptions.workerQuickUrl}
            label={t('复制订阅', 'Copy URL')}
            primary
          />
        </div>

        <button
          type="button"
          onClick={() => setShowMoreSubs(!showMoreSubs)}
          className="mt-3 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
        >
          {showMoreSubs
            ? t('收起更多订阅与节点参数', 'Hide extra formats & UUID')
            : t(
                '需要 Clash / Sing-box / Base64 或 UUID 参数？',
                'Need Clash / Sing-box / Base64 or UUID?'
              )}
          {showMoreSubs ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {showMoreSubs && (
          <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
            {[
              {
                name: t('Base64 通用订阅', 'Base64 Subscription'),
                url: result.subscriptions.statelessBase64Url,
              },
              {
                name: t('Clash 配置文件', 'Clash YAML Config'),
                url: result.subscriptions.statelessClashUrl,
              },
              {
                name: t('Sing-box 配置文件', 'Sing-box JSON Config'),
                url: result.subscriptions.statelessSingboxUrl,
              },
              {
                name: t('节点 UUID（用于恢复或手动配置）', 'UUID (Recovery / Manual)'),
                url: result.credentials.uuid,
              },
            ].map((item) => (
              <div
                key={item.name}
                className="flex items-center justify-between gap-2 rounded-lg bg-[#07090f] px-3 py-2 text-xs"
              >
                <span className="text-slate-300">{item.name}</span>
                <CopyButton text={item.url} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. 绑定自己的域名（仅在未绑定或等待改 NS 时展示） */}
      {!result.domainBinding?.bound && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#0d121d] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-white">
                {t(
                  '绑定自己的域名（让节点更稳、后台可直接打开）',
                  'Bind Custom Domain (More stable & direct Admin Panel access)'
                )}
              </h3>
            </div>
            <a
              href="https://my.dnshe.com/"
              target="_blank"
              rel="noreferrer"
              className="text-xs text-sky-400 underline hover:text-sky-300"
            >
              {t('免费领十年域名 →', 'Get free domain →')}
            </a>
          </div>

          {result.domainBinding?.status === 'pending_ns' && (
            <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs">
              <p className="font-medium text-amber-200">
                {t(
                  '请去域名网站（如 my.dnshe.com → DNS服务器）改为以下两条地址，改完点右侧检测：',
                  'Update your domain registrar Nameservers to the two addresses below, then click continue:'
                )}
              </p>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                {(result.domainBinding.nameServers || []).map((ns) => (
                  <div
                    key={ns}
                    className="flex items-center justify-between rounded-lg bg-[#07090f] px-3 py-1.5"
                  >
                    <code className="text-emerald-300">{ns}</code>
                    <CopyButton text={ns} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleBindDomain} className="mt-3 space-y-2.5">
            {!canManageZones && !bindTokenInput && (
              <div className="text-xs text-slate-400">
                <a
                  href={buildPrefilledTokenUrl('full')}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 underline"
                >
                  {t(
                    '点此获取含域名权限的授权码',
                    'Get API Token with DNS permissions'
                  )}
                </a>
                <input
                  type="password"
                  value={bindTokenInput}
                  onChange={(e) => setBindTokenInput(e.target.value)}
                  placeholder={t(
                    '在这里粘贴 Cloudflare API Token（授权码）',
                    'Paste your Cloudflare API Token here'
                  )}
                  className="mt-2 w-full rounded-xl border border-white/10 bg-[#07090f] px-3.5 py-2 text-xs text-white focus:outline-none"
                />
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={zoneRootInput}
                onChange={(e) => setZoneRootInput(e.target.value)}
                placeholder={t(
                  '输入你的域名，例如 myname.ccwu.cc',
                  'Enter your domain, e.g. myname.ccwu.cc'
                )}
                className="flex-1 rounded-xl border border-white/10 bg-[#07090f] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={bindingLoading}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-sky-400 disabled:opacity-60"
              >
                {bindingLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('检测绑定中...', 'Binding...')}
                  </>
                ) : result.domainBinding?.status === 'pending_ns' ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('我已改好，继续绑定', 'Verify NS & Bind')}
                  </>
                ) : (
                  t('一键绑定域名', 'Bind Domain')
                )}
              </button>
            </div>
            {bindNotice && (
              <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {bindNotice}
              </p>
            )}
            {bindError && <p className="text-xs text-rose-400">{bindError}</p>}
          </form>
        </div>
      )}

      {/* 3. 节点列表与一键测速 */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#0d121d] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowNodes(!showNodes)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-white"
          >
            <span>
              {t(
                `可用节点列表（${result.nodes.length} 条）`,
                `Endpoints (${result.nodes.length})`
              )}
            </span>
            {Object.keys(testResults).length > 0 && (
              <span
                className={`text-xs font-normal ${
                  echOnlyCount > 0 ? 'text-sky-400' : 'text-emerald-400'
                }`}
              >
                {t(
                  `· ${okCount} 条${echOnlyCount > 0 ? ' ECH ' : ''}可用`,
                  `· ${okCount}${echOnlyCount > 0 ? ' ECH' : ''} reachable`
                )}
              </span>
            )}
            {showNodes ? (
              <ChevronUp className="h-4 w-4 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-400" />
            )}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testingNodes}
              onClick={handleRunConnectivityTest}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-60"
            >
              {testingNodes ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('测速中...', 'Testing...')}
                </>
              ) : (
                <>
                  <Activity className="h-3.5 w-3.5" />
                  {t('一键测速', 'Speed Test')}
                </>
              )}
            </button>
            <CopyButton
              text={sortedNodes.map((n) => n.uri).join('\n')}
              label={t('复制全部', 'Copy All')}
            />
          </div>
        </div>

        {testError && (
          <p
            className={`mt-2.5 rounded-xl border px-3.5 py-2 text-xs ${
              testError.includes('云端') || testError.includes('客户端内测速')
                ? 'border-sky-500/25 bg-sky-500/10 text-sky-200'
                : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
            }`}
          >
            {testError}
          </p>
        )}

        {showNodes && (
          <div className="mt-4 divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-[#07090f]">
            {sortedNodes.map((node) => {
              const probe = testResults[`${node.address}:${node.port}`];
              return (
                <div
                  key={`${node.address}:${node.port}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-slate-200">{node.label}</span>
                    {probe && (
                      <span
                        className={`ml-2.5 font-mono text-[11px] ${
                          probe.ok
                            ? probe.mode === 'ech'
                              ? 'text-sky-400'
                              : 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {probe.ok
                          ? probe.mode === 'ech'
                            ? t(
                                `ECH 通道 ${probe.latencyMs}ms 可用`,
                                `ECH ${probe.latencyMs}ms OK`
                              )
                            : t(`${probe.latencyMs}ms 可用`, `${probe.latencyMs}ms OK`)
                          : probe.detail}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setQrState({
                          open: true,
                          title: node.label,
                          value: node.uri,
                        })
                      }
                      className="rounded-lg border border-white/10 bg-white/[0.04] p-1.5 text-slate-400 hover:text-white"
                      title={t('扫码导入', 'QR Code')}
                    >
                      <QrCode className="h-3.5 w-3.5" />
                    </button>
                    <CopyButton text={node.uri} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 极简底部安全提示 */}
      <p className="text-center text-xs text-slate-500">
        {t(
          '全部操作已完成且本站未保存你的授权码。不用了可以随时去 ',
          'All set — your token was never stored. Feel free to revoke it in your '
        )}
        <a
          href="https://dash.cloudflare.com/profile/api-tokens"
          target="_blank"
          rel="noreferrer"
          className="text-slate-300 underline hover:text-white"
        >
          {t('Cloudflare 后台删掉临时授权码', 'Cloudflare Token Dashboard')}
        </a>
        {t('，节点依然正常使用。', ' anytime; your deployment will keep running.')}
      </p>

      <QrCodeModal
        open={qrState.open}
        title={qrState.title}
        subtitle={qrState.subtitle}
        value={qrState.value}
        onClose={() => setQrState((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
};
