import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import {
  checkDomainHealthApi,
  deployPagesNode,
  DeployResultData,
  recoverExistingPagesApi,
  VerifyTokenData,
} from '../lib/api';

interface StepDeployConfigProps {
  token: string;
  verifyData: VerifyTokenData;
  onBack: () => void;
  onDeployed: (result: DeployResultData) => void;
}

/**
 * 第二步（极简新手版）：点一下就开始部署（可选绑域名）
 */
export const StepDeployConfig: React.FC<StepDeployConfigProps> = ({
  token,
  verifyData,
  onBack,
  onDeployed,
}) => {
  const [accountId, setAccountId] = useState(verifyData.accounts[0]?.id || '');
  const [zoneRoot, setZoneRoot] = useState('');

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [nodeUuid, setNodeUuid] = useState('');
  const [proxyIp, setProxyIp] = useState('');

  const [deploying, setDeploying] = useState(false);
  const [recoveringName, setRecoveringName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 新绑定域名 SSL 证书签发等待状态（在第二步拦截等待，生效后再跳转第三步，避免用户提前拿订阅连不上）
  const [pendingSslResult, setPendingSslResult] = useState<DeployResultData | null>(
    null
  );
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [checkingSsl, setCheckingSsl] = useState(false);

  const checkPendingSsl = useCallback(
    async (targetResult: DeployResultData, retryValidation = false) => {
      const targetHost = targetResult.domainBinding?.hostname;
      if (!targetHost) return;
      setCheckingSsl(true);
      try {
        const health = await checkDomainHealthApi({
          host: targetHost,
          token,
          accountId: targetResult.accountId,
          projectName: targetResult.projectName,
          pagesDevDomain: targetResult.pagesDevDomain,
          nodeUuid: targetResult.credentials.uuid,
          retryValidation,
        });
        const updated: DeployResultData = {
          ...targetResult,
          domainBinding: targetResult.domainBinding
            ? {
                ...targetResult.domainBinding,
                sslStatus: health.cfStatus,
                domainHealth: health,
              }
            : null,
        };
        setPendingSslResult(updated);
        if (health.readyState === 'ready' || health.readyState === 'sni_blocked') {
          onDeployed(updated);
        }
      } catch {
        // 忽略单次探测波动，继续等待下一轮
      } finally {
        setCheckingSsl(false);
      }
    },
    [onDeployed, token]
  );

  useEffect(() => {
    if (!pendingSslResult) return;

    const secTimer = setInterval(() => {
      setWaitSeconds((prev) => prev + 1);
    }, 1000);

    let round = 0;
    const pollTimer = setInterval(() => {
      round += 1;
      // 每 3 轮（15 秒）附带触发一次 PATCH 校验，其余轮次只读状态
      checkPendingSsl(pendingSslResult, round % 3 === 1);
    }, 5000);

    return () => {
      clearInterval(secTimer);
      clearInterval(pollTimer);
    };
  }, [pendingSslResult, checkPendingSsl]);

  const cleanZone = zoneRoot
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];

  // 如果用户直接填了子域名（如 node.myname.ccwu.cc），自动识别；若填主域名（含常见 3 段免费二级域），自动加上 node. 前缀
  const freeSecondLevelSuffixes = ['.ccwu.cc', '.cc.cd', '.us.kg', '.dpdns.org', '.de5.net', '.eu.org', '.qzz.io', '.xx.kg'];
  const isThreePartFreeRoot =
    Boolean(cleanZone) &&
    cleanZone.split('.').length === 3 &&
    freeSecondLevelSuffixes.some((suffix) => cleanZone.endsWith(suffix));
  const customDomain = cleanZone
    ? cleanZone.split('.').length >= 3 && !isThreePartFreeRoot
      ? cleanZone
      : `node.${cleanZone}`
    : undefined;

  async function handleRecoverPages(name: string) {
    setError(null);
    setRecoveringName(name);
    try {
      const result = await recoverExistingPagesApi({
        token,
        accountId,
        projectName: name,
      });
      onDeployed(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取项目失败');
    } finally {
      setRecoveringName(null);
    }
  }

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDeploying(true);

    try {
      const result = await deployPagesNode({
        token,
        accountId,
        adminPassword: adminPassword.trim() || undefined,
        nodeUuid: nodeUuid.trim() || undefined,
        proxyIp: proxyIp.trim() || undefined,
        customDomain,
        zoneRoot: cleanZone || undefined,
      });

      const sslState = result.domainBinding?.domainHealth?.readyState;
      if (
        result.domainBinding?.bound &&
        (sslState === 'ssl_pending' || sslState === 'checking')
      ) {
        setWaitSeconds(0);
        setPendingSslResult(result);
      } else {
        onDeployed(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '部署失败，请稍后重试');
    } finally {
      setDeploying(false);
    }
  }

  // 等待新域名 SSL 证书签发完成视图（停留在第 2 步直到就绪再进第 3 步）
  if (pendingSslResult) {
    const health = pendingSslResult.domainBinding?.domainHealth;
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-[#0d121d] p-6 shadow-xl sm:p-7">
        <div className="flex items-center gap-2.5 text-emerald-400">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span className="text-sm font-semibold">
            底层节点与域名解析已配置完成（{pendingSslResult.activeHost}）
          </span>
        </div>

        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-200">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>
              {health?.headline || '新域名 SSL 证书正在签发激活中（约需 30~90 秒）'}
            </span>
          </div>
          <p className="mt-2 leading-relaxed text-amber-200/85">
            Cloudflare 正在为你的新域名自动申请证书。在证书签发生效前如果直接扫码导入客户端或打开后台会连接报错，请稍等片刻——系统每 5 秒自动检测一次，生效后将自动为你进入下一步。
          </p>
          <p className="mt-2 font-mono text-[11px] text-amber-300/90">
            已等待 {waitSeconds} 秒 · 证书状态：{health?.cfStatus || 'initializing'}
          </p>
          {waitSeconds >= 90 && (
            <p className="mt-2 text-[11px] text-amber-200/80">
              提示：若同一个域名在短时间内被反复解绑并重新添加，Cloudflare 官方证书排期可能会延长至 2~5 分钟；你可以继续等待自动检测，也可以先点右下角跳过等待。
            </p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={checkingSsl}
            onClick={() => checkPendingSsl(pendingSslResult, true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkingSsl ? 'animate-spin' : ''}`}
            />
            {checkingSsl ? '正在检测...' : '立即检测一次'}
          </button>

          <button
            type="button"
            onClick={() => onDeployed(pendingSslResult)}
            className="text-xs text-slate-400 underline hover:text-slate-200"
          >
            先跳过等待，直接进入结果页 →
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleDeploy} className="space-y-5">
      {/* 已有部署快速进入（精简为单条提示） */}
      {verifyData.existingPagesProjects &&
        verifyData.existingPagesProjects.length > 0 && (
          <div className="rounded-2xl border border-sky-500/25 bg-sky-500/[0.06] px-5 py-4">
            <p className="text-xs font-medium text-sky-200">
              检测到你账号下已有节点项目，可以直接打开不用重新部署：
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {verifyData.existingPagesProjects.slice(0, 4).map((p) => (
                <button
                  key={p.name}
                  type="button"
                  disabled={Boolean(recoveringName) || deploying}
                  onClick={() => handleRecoverPages(p.name)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-[#07090f] px-3 py-1.5 text-xs font-medium text-white transition hover:border-sky-400 disabled:opacity-60"
                >
                  {recoveringName === p.name && (
                    <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                  )}
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

      {/* 主部署卡 */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#0d121d] p-6 shadow-xl sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-white sm:text-xl">
            第 2 步：准备就绪，一键部署
          </h2>
          <span className="text-xs text-emerald-400">
            已连接：{verifyData.accounts[0]?.name}
          </span>
        </div>

        <p className="mt-1.5 text-sm text-slate-400">
          密码、UUID 和底层服务全部自动生成，你什么都不用填，直接点下方按钮即可搭建完成。
        </p>

        {verifyData.accounts.length > 1 && (
          <div className="mt-4">
            <label className="mb-1.5 block text-xs text-slate-300">
              选择账号
            </label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#07090f] px-3.5 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
            >
              {verifyData.accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 唯一的常规可选输入：绑定域名 */}
        <div className="mt-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm font-medium text-slate-200">
              绑定自己的域名（可选，没有就留空）
            </label>
            <a
              href="https://my.dnshe.com/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300"
            >
              去免费领十年域名 (ccwu.cc)
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <input
            type="text"
            value={zoneRoot}
            onChange={(e) => setZoneRoot(e.target.value)}
            disabled={!verifyData.canManageZones}
            placeholder={
              verifyData.canManageZones
                ? '例如：myname.ccwu.cc（留空将先用系统默认域名）'
                : '当前授权码不含域名权限，部署后也可随时绑定'
            }
            className="w-full rounded-xl border border-white/10 bg-[#07090f] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none disabled:opacity-50"
          />
          <p className="mt-1.5 text-xs text-slate-500">
            建议长期使用绑定自己的域名，不易被拦截；新手也可以先留空跑通后再绑。
          </p>
        </div>

        {/* 高级选项折叠（默认隐藏所有技术名词） */}
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
          >
            {showAdvanced ? '收起高级设置' : '高级设置（自定义密码 / UUID）'}
            {showAdvanced ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-3 grid gap-3 rounded-xl border border-white/[0.06] bg-[#07090f] p-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  后台密码（留空自动生成）
                </label>
                <input
                  type="text"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="自定义密码"
                  className="w-full rounded-lg border border-white/10 bg-[#0d121d] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  自定义 UUID（留空自动生成）
                </label>
                <input
                  type="text"
                  value={nodeUuid}
                  onChange={(e) => setNodeUuid(e.target.value)}
                  placeholder="标准 UUIDv4"
                  className="w-full rounded-lg border border-white/10 bg-[#0d121d] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs text-slate-400">
                  自定义 ProxyIP（一般留空即可）
                </label>
                <input
                  type="text"
                  value={proxyIp}
                  onChange={(e) => setProxyIp(e.target.value)}
                  placeholder="例如：1.2.3.4:443"
                  className="w-full rounded-lg border border-white/10 bg-[#0d121d] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            disabled={deploying}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-sm font-medium text-slate-300 transition hover:bg-white/[0.08] disabled:opacity-50"
          >
            <ArrowLeft className="h-4 w-4" />
            返回
          </button>
          <button
            type="submit"
            disabled={deploying}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-orange-500/20 transition hover:bg-orange-400 disabled:opacity-60"
          >
            {deploying ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                正在部署（约需 5~10 秒）...
              </>
            ) : (
              <>
                <Rocket className="h-4 w-4" />
                立即一键搭建
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
};
