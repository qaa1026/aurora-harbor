import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Link2,
  LockKeyhole,
  UserPlus,
} from 'lucide-react';
import {
  GateConfig,
  saveGateUnlocked,
  validateGatePostUrl,
} from '../lib/gate';
import { useLang } from '../lib/i18n';

interface AccessGateProps {
  config: GateConfig;
  onUnlocked: () => void;
}

/**
 * 访问门口引导页：第 1 步点击关注作者，第 2 步粘贴 X 帖子链接校验通过后进入主界面
 */
export const AccessGate: React.FC<AccessGateProps> = ({
  config,
  onUnlocked,
}) => {
  const { lang, t } = useLang();
  const [followClicked, setFollowClicked] = useState(false);
  const [postUrl, setPostUrl] = useState('');
  const [error, setError] = useState<string | null>(null);

  const followUrl = `https://x.com/intent/follow?screen_name=${encodeURIComponent(config.handle)}`;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!followClicked) {
      setError(
        t(
          `请先点击第 1 步按钮前往关注 @${config.handle}，再进入工作台`,
          `Please complete Step 1 to follow @${config.handle} first.`
        )
      );
      return;
    }

    const check = validateGatePostUrl(postUrl, config, lang);
    if (!check.valid) {
      setError(
        check.reason || t('帖子链接校验未通过', 'Post URL validation failed.')
      );
      return;
    }

    saveGateUnlocked(config);
    onUnlocked();
  }

  return (
    <div className="mx-auto max-w-xl rounded-2xl border border-white/[0.08] bg-[#0d121d] p-6 shadow-2xl sm:p-8">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500/15 text-orange-400">
          <LockKeyhole className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-lg font-bold text-white sm:text-xl">
            {t('欢迎来到 Aurora Harbor', 'Welcome to Aurora Harbor')}
          </h1>
          <p className="text-xs text-slate-400">
            {t(
              '本工具完全免费开放，完成以下两步即可进入使用',
              'Free to use — complete these 2 quick steps to enter'
            )}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-6 space-y-5">
        {/* 第 1 步：引导关注作者 */}
        <div className="rounded-xl border border-white/[0.07] bg-[#07090f] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">
                {t(
                  `1. 关注作者 X 账号 @${config.handle}`,
                  `1. Follow @${config.handle} on X`
                )}
              </p>
              <p className="mt-0.5 text-xs text-slate-400">
                {t(
                  '获取最新工具更新与可用线路动态',
                  'Get the latest updates and useful tips'
                )}
              </p>
            </div>
            <a
              href={followUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                setFollowClicked(true);
                setError(null);
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                followClicked
                  ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                  : 'bg-sky-500 text-white hover:bg-sky-400'
              }`}
            >
              {followClicked ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t('已点关注，继续下一步', 'Followed, continue')}
                </>
              ) : (
                <>
                  <UserPlus className="h-3.5 w-3.5" />
                  {t(`前往关注 @${config.handle}`, `Follow @${config.handle}`)}
                  <ExternalLink className="h-3 w-3" />
                </>
              )}
            </a>
          </div>
        </div>

        {/* 第 2 步：粘贴对应原帖链接 */}
        <div className="rounded-xl border border-white/[0.07] bg-[#07090f] p-4">
          <label className="mb-2 block text-sm font-semibold text-white">
            {t(
              '2. 粘贴介绍本工具的 X 帖子链接',
              '2. Paste the X post link about this tool'
            )}
          </label>

          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={postUrl}
              onChange={(e) => {
                setPostUrl(e.target.value);
                if (error) setError(null);
              }}
              placeholder={`https://x.com/${config.handle}/status/...`}
              className="w-full rounded-xl border border-white/10 bg-[#0d121d] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
            />
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {t(
              '在 X 帖子右下角点击「分享 → 复制链接」，粘贴到上方输入框即可通过验证。',
              'Tap Share -> Copy link on the X post and paste it above to continue.'
            )}
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-orange-500/20 transition hover:bg-orange-400"
        >
          {t('验证并进入主界面', 'Verify & Enter')}
          <ArrowRight className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
};
