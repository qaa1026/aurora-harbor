import React, { createContext, useContext, useState } from 'react';

export type Lang = 'zh' | 'en';

interface LangContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  toggleLang: () => void;
  t: (zh: string, en: string) => string;
}

const LANG_STORAGE_KEY = 'aurora_harbor_lang_v1';

function loadInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // ignore
  }
  return 'zh';
}

const LangContext = createContext<LangContextValue>({
  lang: 'zh',
  setLang: () => {},
  toggleLang: () => {},
  t: (zh) => zh,
});

/**
 * 全局轻量双语上下文（支持中/英文实时切换并保存至 localStorage）
 */
export const LangProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [lang, setLangState] = useState<Lang>(loadInitialLang);

  function setLang(next: Lang) {
    setLangState(next);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }

  function toggleLang() {
    setLang(lang === 'zh' ? 'en' : 'zh');
  }

  function t(zh: string, en: string): string {
    return lang === 'zh' ? zh : en;
  }

  return (
    <LangContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </LangContext.Provider>
  );
};

export function useLang(): LangContextValue {
  return useContext(LangContext);
}
