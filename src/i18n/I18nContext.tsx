import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import frMessages from './messages/fr.json';
import arMessages from './messages/ar.json';

export type Locale = 'fr' | 'ar';

type Messages = typeof frMessages;

const CATALOGS: Record<Locale, Messages> = {
  fr: frMessages,
  ar: arMessages,
};

interface I18nContextValue {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  setLocale: (next: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function resolvePath(obj: unknown, path: string): string {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return path;
    }
  }
  return typeof current === 'string' ? current : path;
}

export function I18nProvider({
  initialLocale = 'fr',
  children,
}: {
  initialLocale?: Locale;
  children: React.ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('ph_locale');
      if (saved === 'fr' || saved === 'ar') return saved;
    }
    return initialLocale;
  });

  const dir: 'ltr' | 'rtl' = locale === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
    window.localStorage.setItem('ph_locale', locale);
  }, [locale, dir]);

  const value = useMemo<I18nContextValue>(() => {
    const messages = CATALOGS[locale];
    return {
      locale,
      dir,
      setLocale: setLocaleState,
      t: (key: string, params?: Record<string, string | number>) => {
        let text = resolvePath(messages, key);
        if (params) {
          for (const [paramKey, paramVal] of Object.entries(params)) {
            text = text.replaceAll(`{${paramKey}}`, String(paramVal));
          }
        }
        return text;
      },
    };
  }, [locale, dir]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
