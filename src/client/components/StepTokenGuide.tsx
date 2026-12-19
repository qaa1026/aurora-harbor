import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import {
  buildPrefilledTokenUrl,
  DeployResultData,
  quickGenerateSubApi,
  verifyCloudflareToken,
  VerifyTokenData,
} from '../lib/api';
import { useLang } from '../lib/i18n';

interface StepTokenGuideProps {
  token: string;
  onTokenChange: (val: string) => void;
  onVerified: (data: VerifyTokenData) => void;
  onQuickRecovered: (result: DeployResultData) => void;
}

/**
 * 第一步：点链接拿授权码 → 粘贴 → 下一步（支持中英文）
 */
export const StepTokenGuide: React.FC<StepTokenGuideProps> = ({
  token,
  onTokenChange,
  onVerified,
  onQuickRecovered,
}) => {
  const { t } = useLang();
  const [showToken, setShowToken] = useState(false);
  const [showQuick, setShowQuick] = useState(false);
  const [quickHost, setQuickHost] = useState('');
  const [quickUuid, setQuickUuid] = useState('');
  const [quickLoading, setQuickLoading] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tokenUrl = buildPrefilledTokenUrl('full');

  const isGlobalKey = useMemo(
    () => /^[a-f0-9]{37}$/.test(token.trim()),
    [token]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const cleaned = token.trim();
    if (!cleaned) {
      setError(t('请先粘贴授权码', 'Please paste your API Token first'));
      return;
    }

    setLoading(true);
    try {
      const data = await verifyCloudflareToken(cleaned);
      onTokenChange(cleaned);
      onVerified(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('验证失败，请检查授权码', 'Verification failed, check your token')
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleQuickSubmit(e: React.FormEvent) {
    e.preventDefault();
    setQuickError(null);
    setQuickLoading(true);
    try {
      const data = await quickGenerateSubApi({
        host: quickHost,
        uuid: quickUuid,
      });
      onQuickRecovered(data);
    } catch (err) {
      setQuickError(
        err instanceof Error ? err.message : t('生成失败', 'Generation failed')
      );
    } finally {
      setQuickLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-white/[0.08] bg-[#0d121d] p-6 shadow-xl sm:p-7">
        <h1 className="text-lg font-bold text-white sm:text-xl">
          {t('第 1 步：获取 Cloudflare 授权码', 'Step 1: Get Cloudflare API Token')}
        </h1>
        <p className="mt-1.5 text-sm text-slate-400">
          {t(
            '节点完全搭在你自己的免费账号下，本站不保存任何授权码。',
            'Deployed directly under your own free Cloudflare account — tokens are never stored.'
          )}
        </p>

        {/* 简单直观的两步拿码引导：先确认登录，再点按钮 100% 稳定直达预填表单 */}
        <div className="mt-5 rounded-xl border border-orange-500/30 bg-orange-500/[0.07] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-orange-500/20 pb-2.5 text-xs">
            <span className="text-amber-200">
              {t(
                '① 请先确保当前浏览器已登录 Cloudflare（否则登录后会丢掉预填权限）',
                '① Make sure you are signed in to Cloudflare first (otherwise parameters reset after login)'
              )}
            </span>
            <a
              href="https://dash.cloudflare.com/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-sky-400 underline hover:text-sky-300"
            >
              {t('去登录 / 检查登录状态', 'Open Dashboard to Sign In')}
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="space-y-1 text-xs leading-relaxed text-slate-300">
              <p className="text-sm font-semibold text-white">
                {t(
                  '② 已登录后点右侧按钮，按这 3 下就行：',
                  '② Click the button and follow 3 steps:'
                )}
              </p>
              <p>
                {t('• 打开后滑到网页最底部点 ', '• Scroll down and click ')}
                <strong className="text-white">Continue to summary</strong>
              </p>
              <p>
                {t('• 再点一次蓝色按钮 ', '• Then click ')}
                <strong className="text-white">Create Token</strong>
              </p>
              <p>
                {t('• 点 ', '• Click ')}
                <strong className="text-white">Copy</strong>
                {t(' 复制，贴回下面输入框', ' and paste it below')}
              </p>
            </div>
            <a
              href={tokenUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-orange-500 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-orange-500/20 transition hover:bg-orange-400"
            >
              {t('打开 Cloudflare 获取', 'Open Cloudflare')}
              <ExternalLink className="h-4 w-4" />
            </a>
          </div>

          <p className="mt-3 text-[11px] text-slate-400">
            {t(
              '提示：若打开后停在空白列表页（刚登录跳转常见），回到这里再点一次上方橙色按钮即可直接弹出勾选好权限的界面。',
              'Tip: If you land on an empty tokens list after signing in, return here and click the orange button once more to open the pre-filled form.'
            )}
          </p>
        </div>

        {/* 粘贴授权码表单 */}
        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label
                htmlFor="cf-api-token"
                className="text-sm font-medium text-slate-200"
              >
                {t('粘贴授权码（API Token）', 'Paste API Token')}
              </label>
              <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                {t('用完即弃不保存', 'Stateless · Never Stored')}
              </span>
            </div>

            <div className="relative">
              <input
                id="cf-api-token"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => {
                  onTokenChange(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={t(
                  '把刚才复制的 Token 粘贴到这里',
                  'Paste your Cloudflare API Token here'
                )}
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-white/10 bg-[#07090f] py-3.5 pl-4 pr-11 font-mono text-sm text-white placeholder-slate-500 transition focus:border-orange-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowToken(!showToken)}
                className="absolute inset-y-0 right-0 flex items-center pr-3.5 text-slate-400 hover:text-white"
              >
                {showToken ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {isGlobalKey && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t(
                  '你粘贴的是全局密码（Global API Key），请点击上方橙色按钮生成专用授权码。',
                  'Global API Key is rejected for security. Please create a scoped API Token above.'
                )}
              </span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || isGlobalKey}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('正在验证...', 'Verifying...')}
              </>
            ) : (
              <>
                {t('下一步', 'Next')}
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>
        </form>
      </div>

      {/* 底部极简辅助小字 */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-500">
        <span>
          {t('还没有 Cloudflare 账号？', 'No Cloudflare account yet?')}
          <a
            href="https://dash.cloudflare.com/sign-up"
            target="_blank"
            rel="noreferrer"
            className="ml-1 text-slate-300 underline hover:text-white"
          >
            {t('免费注册（无需绑卡）', 'Sign up free (No card needed)')}
          </a>
        </span>
        <button
          type="button"
          onClick={() => setShowQuick(!showQuick)}
          className="text-slate-400 underline hover:text-white"
        >
          {showQuick
            ? t('收起快速导出', 'Hide quick export')
            : t('已经有节点，仅生成订阅 →', 'Already deployed? Generate links →')}
        </button>
      </div>

      {showQuick && (
        <form
          onSubmit={handleQuickSubmit}
          className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0d121d] p-5"
        >
          <p className="text-xs font-medium text-slate-300">
            {t(
              '输入你已有的节点域名与 UUID，免授权直接生成订阅：',
              'Enter your existing domain and UUID to generate links without a token:'
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              value={quickHost}
              onChange={(e) => setQuickHost(e.target.value)}
              placeholder={t(
                '节点域名（如 node.xxx.ccwu.cc）',
                'Domain (e.g. node.example.com)'
              )}
              className="w-full rounded-xl border border-white/10 bg-[#07090f] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <input
              type="text"
              value={quickUuid}
              onChange={(e) => setQuickUuid(e.target.value)}
              placeholder={t('UUID（如 d342d11e-...）', 'UUID (e.g. d342d11e-...)')}
              className="w-full rounded-xl border border-white/10 bg-[#07090f] px-3.5 py-2.5 font-mono text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>
          {quickError && <p className="text-xs text-rose-400">{quickError}</p>}
          <button
            type="submit"
            disabled={quickLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-60"
          >
            {quickLoading
              ? t('生成中...', 'Generating...')
              : t('生成订阅', 'Generate')}
          </button>
        </form>
      )}
    </div>
  );
};
