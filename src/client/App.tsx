import React, { useEffect, useState } from 'react';
import { Check, Cloud, Languages, RotateCcw } from 'lucide-react';
import { AccessGate } from './components/AccessGate';
import { StepDeployConfig } from './components/StepDeployConfig';
import { StepResultPanel } from './components/StepResultPanel';
import { StepTokenGuide } from './components/StepTokenGuide';
import { DeployResultData, VerifyTokenData } from './lib/api';
import { isGateUnlocked, parseGateConfig } from './lib/gate';
import { LangProvider, useLang } from './lib/i18n';

type WizardStep = 1 | 2 | 3;

const STORAGE_KEY = 'cf_edge_wizard_last_result_v1';
const GATE_CONFIG = parseGateConfig(
  import.meta.env.VITE_GATE_HANDLE,
  import.meta.env.VITE_GATE_POST_ID
);

function loadSavedResult(): DeployResultData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DeployResultData;
    if (parsed && parsed.activeHost && parsed.credentials?.uuid) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

const AppShell: React.FC = () => {
  const { lang, toggleLang, t } = useLang();
  const [gatePassed, setGatePassed] = useState<boolean>(() =>
    isGateUnlocked(GATE_CONFIG)
  );
  const [savedResult] = useState<DeployResultData | null>(() => loadSavedResult());
  const [step, setStep] = useState<WizardStep>(() => (savedResult ? 3 : 1));
  const [token, setToken] = useState('');
  const [verifyData, setVerifyData] = useState<VerifyTokenData | null>(null);
  const [deployResult, setDeployResult] = useState<DeployResultData | null>(
    savedResult
  );

  useEffect(() => {
    if (deployResult) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(deployResult));
      } catch {
        // ignore
      }
    }
  }, [deployResult]);

  function handleResetAll() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setStep(1);
    setToken('');
    setVerifyData(null);
    setDeployResult(null);
  }

  return (
    <div className="min-h-screen bg-[#07090f] text-slate-100">
      <div className="pointer-events-none fixed inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_70%_50%_at_50%_-20%,rgba(249,115,22,0.14),transparent)]" />

      {/* 极简顶栏 */}
      <header className="border-b border-white/[0.06] bg-[#07090f]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500 text-white">
              <Cloud className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold text-white sm:text-base">
              {t('Aurora Harbor · 一键搭建', 'Aurora Harbor')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleLang}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              title={t('切换为英文', 'Switch to Chinese')}
            >
              <Languages className="h-3.5 w-3.5 text-orange-400" />
              <span>{lang === 'zh' ? 'EN' : '中文'}</span>
            </button>

            {gatePassed && step === 3 && deployResult && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('重新搭建', 'Start Over')}
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="relative mx-auto max-w-3xl px-4 py-7 sm:px-6 sm:py-10">
        {!gatePassed ? (
          <AccessGate
            config={GATE_CONFIG}
            onUnlocked={() => setGatePassed(true)}
          />
        ) : (
          <>
            {/* 极简 3 步导航 */}
            <nav className="mb-7 grid grid-cols-3 gap-2 rounded-xl border border-white/[0.07] bg-[#0d121d] p-1.5">
              {[
                { num: 1, title: t('获取授权码', 'Get Token') },
                { num: 2, title: t('一键部署', 'Deploy') },
                { num: 3, title: t('扫码使用', 'Connect') },
              ].map((item) => {
                const active = step === item.num;
                const passed = step > item.num;
                return (
                  <div
                    key={item.num}
                    className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition sm:text-sm ${
                      active
                        ? 'bg-orange-500 text-import React, { useEffect, useState } from 'react';
import { Check, Cloud, Languages, RotateCcw } from 'lucide-react';
import { AccessGate } from './components/AccessGate';
import { StepDeployConfig } from './components/StepDeployConfig';
import { StepResultPanel } from './components/StepResultPanel';
import { StepTokenGuide } from './components/StepTokenGuide';
import { DeployResultData, VerifyTokenData } from './lib/api';
import { isGateUnlocked, parseGateConfig } from './lib/gate';
import { LangProvider, useLang } from './lib/i18n';

type WizardStep = 1 | 2 | 3;

const STORAGE_KEY = 'cf_edge_wizard_last_result_v1';
const GATE_CONFIG = parseGateConfig(
  import.meta.env.VITE_GATE_HANDLE,
  import.meta.env.VITE_GATE_POST_ID
);

function loadSavedResult(): DeployResultData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DeployResultData;
    if (parsed && parsed.activeHost && parsed.credentials?.uuid) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

const AppShell: React.FC = () => {
  const { lang, toggleLang, t } = useLang();
  // 这里修改：直接固定为 true，跳过门禁
  const gatePassed = true;
  const [savedResult] = useState<DeployResultData | null>(() => loadSavedResult());
  const [step, setStep] = useState<WizardStep>(() => (savedResult ? 3 : 1));
  const [token, setToken] = useState('');
  const [verifyData, setVerifyData] = useState<VerifyTokenData | null>(null);
  const [deployResult, setDeployResult] = useState<DeployResultData | null>(
    savedResult
  );

  useEffect(() => {
    if (deployResult) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(deployResult));
      } catch {
        // ignore
      }
    }
  }, [deployResult]);

  function handleResetAll() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setStep(1);
    setToken('');
    setVerifyData(null);
    setDeployResult(null);
  }

  return (
    <div className="min-h-screen bg-[#07090f] text-slate-100">
      <div className="pointer-events-none fixed inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_70%_50%_at_50%_-20%,rgba(249,115,22,0.14),transparent)]" />

      {/* 极简顶栏 */}
      <header className="border-b border-white/[0.06] bg-[#07090f]/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500 text-white">
              <Cloud className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold text-white sm:text-base">
              {t('Aurora Harbor · 一键搭建', 'Aurora Harbor')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleLang}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              title={t('切换为英文', 'Switch to Chinese')}
            >
              <Languages className="h-3.5 w-3.5 text-orange-400" />
              <span>{lang === 'zh' ? 'EN' : '中文'}</span>
            </button>

            {gatePassed && step === 3 && deployResult && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('重新搭建', 'Start Over')}
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="relative mx-auto max-w-3xl px-4 py-7 sm:px-6 sm:py-10">
        {!gatePassed ? (
          <AccessGate
            config={GATE_CONFIG}
            onUnlocked={() => setGatePassed(true)}
          />
        ) : (
          <>
            {/* 极简 3 步导航 */}
            <nav className="mb-7 grid grid-cols-3 gap-2 rounded-xl border border-white/[0.07] bg-[#0d121d] p-1.5">
              {[
                { num: 1, title: t('获取授权码', 'Get Token') },
                { num: 2, title: t('一键部署', 'Deploy') },
                { num: 3, title: t('扫码使用', 'Connect') },
              ].map((item) => {
                const active = step === item.num;
                const passed = step > item.num;
                return (
                  <div
                    key={item.num}
                    className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition sm:text-sm ${
                      active
                        ? 'bg-orange-500 text-white'
                        : passed
                          ? 'bg-emerald-500/10 text-emerald-300'
                          : 'text-slate-500'
                    }`}
                  >
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${
                        active
                          ? 'bg-white/20 text-white'
                          : passed
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-white/[0.06] text-slate-400'
                      }`}
                    >
                      {passed ? <Check className="h-3 w-3" /> : item.num}
                    </span>
                    <span>{item.title}</span>
                  </div>
                );
              })}
            </nav>

            <main>
              {step === 1 && (
                <StepTokenGuide
                  token={token}
                  onTokenChange={setToken}
                  onVerified={(data) => {
                    setVerifyData(data);
                    setStep(2);
                  }}
                  onQuickRecovered={(res) => {
                    setDeployResult(res);
                    setStep(3);
                  }}
                />
              )}

              {step === 2 && verifyData && (
                <StepDeployConfig
                  token={token}
                  verifyData={verifyData}
                  onBack={() => setStep(1)}
                  onDeployed={(res) => {
                    setDeployResult(res);
                    setStep(3);
                  }}
                />
              )}

              {step === 3 && deployResult && (
                <StepResultPanel
                  token={token}
                  canManageZones={Boolean(verifyData?.canManageZones)}
                  initialResult={deployResult}
                  onResultChange={setDeployResult}
                  onResetAll={handleResetAll}
                />
              )}
            </main>
          </>
        )}
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <LangProvider>
      <AppShell />
    </LangProvider>
  );
};

export default App;