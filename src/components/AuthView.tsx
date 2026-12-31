import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, LifeBuoy, Mail, RotateCcw, Send, Sparkles, XCircle } from 'lucide-react';
import { BrandMark, BrandWordmark } from './BrandMark';
import { ContactSupportModal } from './ContactSupportModal';
import {
  IconAnalytics,
  IconExams,
  IconMoon,
  IconPractice,
  IconRevise,
  IconSun,
} from './icons/DuotoneIcons';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n, type Locale } from '../i18n/I18nContext';
import { useTheme } from './ThemeProvider';
import {
  apiFetch,
  ApiClientError,
  type ApiUser,
  type DevAuthLoginDiagnostics,
  type DevAuthMeDiagnostics,
  type UniversityItem,
} from '../lib/api';

function GoogleMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18A10.96 10.96 0 0 0 1 12c0 1.77.42 3.45 1.18 4.93l3.66-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z"
      />
    </svg>
  );
}

function mapGoogleAuthError(code: string, locale: Locale): string {
  const isAr = locale === 'ar';
  const isEn = locale === 'en';
  switch (code) {
    case 'google_not_configured':
      return isAr
        ? 'تسجيل الدخول عبر Google غير مُفعّل حالياً على الخادم.'
        : isEn
          ? 'Google Sign-In is not configured on this server yet.'
          : "La connexion avec Google n'est pas encore configurée sur ce serveur.";
    case 'google_cancelled':
      return isAr
        ? 'تم إلغاء تسجيل الدخول عبر Google.'
        : isEn
          ? 'Google Sign-In was cancelled.'
          : 'La connexion avec Google a été annulée.';
    case 'google_state_invalid':
      return isAr
        ? 'انتهت صلاحية جلسة التحقق لـ Google. يرجى المحاولة مجدداً.'
        : isEn
          ? 'Google verification session expired. Please try again.'
          : 'La vérification Google a expiré. Veuillez réessayer.';
    case 'google_email_unverified':
      return isAr
        ? 'يجب أن يكون بريد Google الخاص بك مُفعّلاً.'
        : isEn
          ? 'Your Google email address must be verified.'
          : 'Votre adresse e-mail Google doit être vérifiée.';
    case 'google_account_mismatch':
      return isAr
        ? 'هذا البريد الإلكتروني مرتبط بحساب Google آخر.'
        : isEn
          ? 'This email is already linked to a different Google account.'
          : 'Cet e-mail est déjà lié à un autre compte Google.';
    case 'account_inactive':
      return isAr
        ? 'هذا الحساب معطّل. يرجى التواصل مع الدعم.'
        : isEn
          ? 'This account is deactivated. Please contact support.'
          : 'Ce compte est désactivé. Veuillez contacter le support.';
    default:
      return isAr
        ? 'تعذر تسجيل الدخول عبر Google. يرجى المحاولة مرة أخرى.'
        : isEn
          ? 'Unable to sign in with Google. Please try again.'
          : 'Impossible de se connecter avec Google. Veuillez réessayer.';
  }
}

type AuthViewMode = 'welcome' | 'login' | 'register';

function readAuthModeFromHash(): AuthViewMode {
  if (typeof window === 'undefined') return 'welcome';
  const raw = window.location.hash.replace(/^#\/?/, '').trim().split(/[/?]/)[0];
  if (raw === 'login') return 'login';
  if (raw === 'register') return 'register';
  return 'welcome';
}

interface AuthViewProps {
  adminClaimed: boolean;
  universities: UniversityItem[];
  sessionNotice?: string | null;
  onAuthenticated: (user: ApiUser) => void;
  onAdminClaimed: () => void;
}

export function AuthView({
  adminClaimed,
  universities,
  sessionNotice,
  onAuthenticated,
  onAdminClaimed,
}: AuthViewProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();

  const [authMode, setAuthMode] = useState<AuthViewMode>(() =>
    sessionNotice ? 'login' : readAuthModeFromHash()
  );
  const [tab, setTab] = useState<'login' | 'register' | 'claim'>(() => {
    const initial = readAuthModeFromHash();
    return initial === 'register' ? 'register' : 'login';
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [contactOpen, setContactOpen] = useState(false);
  const [contactEmail, setContactEmail] = useState<string | null>(null);

  // Interactive landing preview QCM state
  const [previewAnswer, setPreviewAnswer] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [previewExpLang, setPreviewExpLang] = useState<'mix' | 'fr'>('mix');

  // Login form
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register form
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regFullName, setRegFullName] = useState('');
  const [regYear, setRegYear] = useState('1');
  const [regUniversityId, setRegUniversityId] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // Claim Admin form
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminFullName, setAdminFullName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  // Development-only safe auth diagnostics (no tokens, cookies, passwords, hashes, or DB secrets)
  const isDevDiag = import.meta.env.DEV;
  const [loginDiag, setLoginDiag] = useState<DevAuthLoginDiagnostics | null>(null);
  const [meDiag, setMeDiag] = useState<DevAuthMeDiagnostics | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagChecking, setDiagChecking] = useState(false);

  async function refreshMeDiagnostics() {
    if (!isDevDiag) return;
    setDiagChecking(true);
    setDiagError(null);
    try {
      const meRes = await apiFetch<{
        user: ApiUser | null;
        devAuthDiagnostics?: DevAuthMeDiagnostics;
      }>('/api/auth/me');
      if (meRes.devAuthDiagnostics) {
        setMeDiag(meRes.devAuthDiagnostics);
      }
    } catch (err) {
      setDiagError(err instanceof ApiClientError ? `HTTP ${err.status}: ${err.message}` : 'Diagnostics check failed');
    } finally {
      setDiagChecking(false);
    }
  }

  useEffect(() => {
    if (isDevDiag) {
      void refreshMeDiagnostics();
    }
  }, [isDevDiag]);

  useEffect(() => {
    function syncModeFromHash() {
      const next = readAuthModeFromHash();
      setAuthMode(next);
      if (next === 'login' || next === 'register') {
        setTab(next);
      }
      setErrorMsg(null);
    }
    window.addEventListener('hashchange', syncModeFromHash);
    window.addEventListener('popstate', syncModeFromHash);
    return () => {
      window.removeEventListener('hashchange', syncModeFromHash);
      window.removeEventListener('popstate', syncModeFromHash);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ contactEmail?: string | null }>('/api/contact/info')
      .then((res) => {
        if (!cancelled && res.contactEmail) {
          setContactEmail(res.contactEmail);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (sessionNotice) {
      setAuthMode('login');
      setTab('login');
    }
  }, [sessionNotice]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('authError');
    if (authError) {
      setAuthMode('login');
      setTab('login');
      setErrorMsg(mapGoogleAuthError(authError, locale));
      params.delete('authError');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [locale]);

  function navigateAuthMode(next: AuthViewMode) {
    setErrorMsg(null);
    setAuthMode(next);
    if (next === 'login' || next === 'register') {
      setTab(next);
    }
    if (typeof window !== 'undefined') {
      const targetHash = next === 'welcome' ? '#welcome' : `#${next}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetHash);
      }
    }
  }

  function handleGoogleSignIn() {
    setErrorMsg(null);
    window.location.assign('/api/auth/google');
  }

  async function verifyPersistedSession(fallbackUser: ApiUser): Promise<ApiUser> {
    const meRes = await apiFetch<{
      user: ApiUser | null;
      devAuthDiagnostics?: DevAuthMeDiagnostics;
    }>('/api/auth/me');
    if (isDevDiag && meRes.devAuthDiagnostics) {
      setMeDiag(meRes.devAuthDiagnostics);
    }
    if (!meRes.user) {
      throw new ApiClientError(t('auth.sessionCookieError'), 401, 'SESSION_COOKIE_BLOCKED');
    }
    return meRes.user ?? fallbackUser;
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setDiagError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        user: ApiUser;
        devAuthDiagnostics?: DevAuthLoginDiagnostics;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginUsername,
          password: loginPassword,
        }),
      });
      if (isDevDiag && res.devAuthDiagnostics) {
        setLoginDiag(res.devAuthDiagnostics);
      }
      const verifiedUser = await verifyPersistedSession(res.user);
      onAuthenticated(verifiedUser);
    } catch (err) {
      if (isDevDiag && err instanceof ApiClientError) {
        const serverDiag = err.data?.devAuthDiagnostics as DevAuthLoginDiagnostics | undefined;
        if (serverDiag) {
          setLoginDiag(serverDiag);
        } else if (err.code !== 'SESSION_COOKIE_BLOCKED') {
          setLoginDiag({
            at: new Date().toISOString(),
            loginHttpStatus: err.status,
            cookieIssued: false,
            cookieAttributes: null,
            sessionInsertedInDb: false,
            requestOrigin: typeof window !== 'undefined' ? window.location.origin : null,
            requestHost: typeof window !== 'undefined' ? window.location.host : null,
            forwardedHost: null,
            xForwardedProto: null,
            isHttpsRequest: typeof window !== 'undefined' ? window.location.protocol === 'https:' : false,
            errorCode: err.code ?? 'HTTP_ERROR',
          });
        }
      }
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: ApiUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username: regUsername,
          email: regEmail || undefined,
          fullName: regFullName,
          studyYear: Number(regYear),
          universityId: regUniversityId || null,
          preferredLocale: locale === 'ar' ? 'ar' : 'fr',
          password: regPassword,
        }),
      });
      const verifiedUser = await verifyPersistedSession(res.user);
      onAuthenticated(verifiedUser);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClaimAdmin(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: ApiUser }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({
          username: adminUsername,
          fullName: adminFullName || 'Platform Administrator',
          email: adminEmail || undefined,
          password: adminPassword,
        }),
      });
      onAdminClaimed();
      const verifiedUser = await verifyPersistedSession(res.user);
      onAuthenticated(verifiedUser);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Admin setup failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex flex-col">
      <header className="sticky top-0 z-20 border-b border-[var(--ph-border)] ph-header-glass">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => navigateAuthMode('welcome')}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer rounded-[var(--ph-radius-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ph-primary)]"
          >
            <BrandMark className="h-7 w-7 shrink-0" />
            <BrandWordmark className="text-base truncate" />
          </button>
          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              translate="no"
              aria-label={t('common.switchLanguage')}
              className="notranslate inline-flex rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5"
            >
              {(
                [
                  { value: 'fr', label: 'FR', dir: 'ltr' },
                  { value: 'ar', label: 'ع', dir: 'rtl' },
                  { value: 'en', label: 'EN', dir: 'ltr' },
                ] as Array<{ value: Locale; label: string; dir: 'ltr' | 'rtl' }>
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  translate="no"
                  dir={opt.dir}
                  onClick={() => setLocale(opt.value)}
                  className={`notranslate rounded-[var(--ph-radius-badge)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    locale === opt.value
                      ? 'bg-[var(--ph-primary)] text-white'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)] transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <IconSun className="h-4 w-4" /> : <IconMoon className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </header>

      {authMode === 'welcome' ? (
        <>
          <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 sm:py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start ph-view-enter">
            <section className="lg:col-span-6 space-y-6 pt-1">
              <div className="space-y-3">
                <p className="inline-flex items-center rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 py-1 text-[11px] font-semibold tracking-wide text-[var(--ph-primary-text)]">
                  {t('auth.academicScopeBadge')}
                </p>
                <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight leading-[1.15] text-balance">
                  {t('brand.tagline')}
                </h1>
                <p className="text-sm sm:text-[15px] text-[var(--ph-text-muted)] leading-relaxed max-w-lg">
                  {t('home.phaseStatusBody')}
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
                <Button
                  type="button"
                  size="lg"
                  className="w-full sm:w-auto min-h-[44px]"
                  onClick={() => navigateAuthMode('login')}
                >
                  {t('landingPreview.signInCta')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="w-full sm:w-auto min-h-[44px] gap-2.5"
                  onClick={handleGoogleSignIn}
                >
                  <GoogleMark className="h-4 w-4 shrink-0" />
                  <span>{t('landingPreview.googleBtn')}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  className="w-full sm:w-auto min-h-[44px]"
                  onClick={() => navigateAuthMode('register')}
                >
                  {t('landingPreview.registerCta')}
                </Button>
              </div>

              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[var(--ph-border)] pt-5">
            <li className="flex items-start gap-2.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                <IconPractice className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('landingPreview.pillarUbmaTitle')}
                </p>
                <p className="text-[11px] text-[var(--ph-text-muted)] leading-snug mt-0.5">
                  {t('landingPreview.pillarUbmaDesc')}
                </p>
              </div>
            </li>
            <li className="flex items-start gap-2.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                <IconExams className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('landingPreview.pillarExamTitle')}
                </p>
                <p className="text-[11px] text-[var(--ph-text-muted)] leading-snug mt-0.5">
                  {t('landingPreview.pillarExamDesc')}
                </p>
              </div>
            </li>
            <li className="flex items-start gap-2.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                <IconRevise className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('landingPreview.pillarErrorsTitle')}
                </p>
                <p className="text-[11px] text-[var(--ph-text-muted)] leading-snug mt-0.5">
                  {t('landingPreview.pillarErrorsDesc')}
                </p>
              </div>
            </li>
            <li className="flex items-start gap-2.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ph-radius-control)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                <IconAnalytics className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('landingPreview.pillarFreeTitle')}
                </p>
                <p className="text-[11px] text-[var(--ph-text-muted)] leading-snug mt-0.5">
                  {t('landingPreview.pillarFreeDesc')}
                </p>
              </div>
            </li>
          </ul>

          {/* Compact interactive 1-question pharmacy QCM preview */}
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ph-primary-text)]">
                <Sparkles className="h-3 w-3" />
                <span>{t('landingPreview.cardBadge')}</span>
              </span>
              <span className="text-[11px] font-medium text-[var(--ph-text-subtle)]">
                {t('landingPreview.cardModule')}
              </span>
            </div>

            <p dir="auto" className="text-sm font-semibold text-[var(--ph-text)] leading-snug">
              {t('landingPreview.cardQuestion')}
            </p>

            <div className="space-y-1.5">
              {(
                [
                  { id: 'A' as const, label: t('landingPreview.optionA') },
                  { id: 'B' as const, label: t('landingPreview.optionB') },
                  { id: 'C' as const, label: t('landingPreview.optionC') },
                  { id: 'D' as const, label: t('landingPreview.optionD') },
                ] as const
              ).map((opt) => {
                const isSelected = previewAnswer === opt.id;
                const isRight = opt.id === 'C';
                let cls =
                  'border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text)] hover:border-[var(--ph-primary-border)]';
                if (previewAnswer) {
                  if (isRight) {
                    cls = 'border-[var(--ph-success)]/60 bg-[var(--ph-success)]/10 text-[var(--ph-text)]';
                  } else if (isSelected) {
                    cls = 'border-[var(--ph-danger)]/60 bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]';
                  } else {
                    cls = 'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] opacity-75';
                  }
                }
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPreviewAnswer(opt.id)}
                    className={`w-full flex items-start gap-2 rounded-lg border px-3 py-2 text-xs text-start transition-colors cursor-pointer ${cls}`}
                  >
                    <span dir="ltr" className="font-semibold shrink-0">
                      {opt.id}.
                    </span>
                    <span className="flex-1 leading-snug">{opt.label}</span>
                    {previewAnswer && isRight ? (
                      <CheckCircle2 className="h-4 w-4 text-[var(--ph-success)] shrink-0 mt-0.5" />
                    ) : previewAnswer && isSelected && !isRight ? (
                      <XCircle className="h-4 w-4 text-[var(--ph-danger)] shrink-0 mt-0.5" />
                    ) : null}
                  </button>
                );
              })}
            </div>

            {previewAnswer ? (
              <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`text-xs font-semibold ${
                      previewAnswer === 'C'
                        ? 'text-[var(--ph-success)]'
                        : 'text-[var(--ph-danger)]'
                    }`}
                  >
                    {previewAnswer === 'C'
                      ? t('landingPreview.correctFeedback')
                      : t('landingPreview.wrongFeedback')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <div
                      dir="ltr"
                      translate="no"
                      className="notranslate inline-flex rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewExpLang('mix')}
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                          previewExpLang === 'mix'
                            ? 'bg-[var(--ph-primary)] text-white'
                            : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                        }`}
                      >
                        {t('landingPreview.toggleMix')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewExpLang('fr')}
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                          previewExpLang === 'fr'
                            ? 'bg-[var(--ph-primary)] text-white'
                            : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                        }`}
                      >
                        {t('landingPreview.toggleFr')}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPreviewAnswer(null)}
                      className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
                      aria-label={t('landingPreview.resetBtn')}
                      title={t('landingPreview.resetBtn')}
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {previewExpLang === 'mix' ? (
                  <p dir="rtl" className="text-xs leading-relaxed text-[var(--ph-text-muted)] text-start">
                    {t('landingPreview.explanationMixLead')}
                    <span dir="ltr" className="font-semibold text-[var(--ph-text)]">
                      {t('landingPreview.explanationMixTerm1')}
                    </span>
                    {t('landingPreview.explanationMixMid1')}
                    <span dir="ltr" className="font-semibold text-[var(--ph-text)]">
                      {t('landingPreview.explanationMixTerm2')}
                    </span>
                    {t('landingPreview.explanationMixMid2')}
                    <span dir="ltr" className="font-semibold text-[var(--ph-text)]">
                      {t('landingPreview.explanationMixTerm3')}
                    </span>
                    {t('landingPreview.explanationMixMid3')}
                    <span dir="ltr" className="font-semibold text-[var(--ph-text)]">
                      {t('landingPreview.explanationMixTerm4')}
                    </span>
                    {t('landingPreview.explanationMixEnd')}
                  </p>
                ) : (
                  <p dir="ltr" className="text-xs leading-relaxed text-[var(--ph-text-muted)] text-start">
                    {t('landingPreview.explanationFr')}
                  </p>
                )}
              </div>
            ) : null}
          </div>
            </section>
          </main>

          <footer className="border-t border-[var(--ph-border)]/70 py-4 px-4 sm:px-6">
            <div className="mx-auto max-w-6xl flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--ph-text-muted)]">
              <span className="font-medium text-[var(--ph-text-subtle)]">{t('brand.name')}</span>
              <div className="flex flex-wrap items-center gap-4">
                <a
                  href="https://t.me/Chahine00"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors"
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  <span dir="ltr">@Chahine00</span>
                </a>
                {contactEmail ? (
                  <a
                    href={`mailto:${contactEmail}`}
                    className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors"
                  >
                    <Mail className="h-3.5 w-3.5 shrink-0" />
                    <span dir="ltr">{contactEmail}</span>
                  </a>
                ) : null}
                <button
                  type="button"
                  onClick={() => setContactOpen(true)}
                  className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors cursor-pointer"
                >
                  <LifeBuoy className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('landingPreview.contactLabel')}</span>
                </button>
              </div>
            </div>
          </footer>
        </>
      ) : (
        <main className="flex-1 mx-auto w-full max-w-md px-4 sm:px-6 py-8 sm:py-12 ph-view-enter">
          <button
            type="button"
            onClick={() => navigateAuthMode('welcome')}
            className="mb-4 inline-flex min-h-[40px] items-center gap-1.5 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
            <span>{t('landingPreview.backToHome')}</span>
          </button>

          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 sm:p-8">
            <Tabs
              value={tab}
              onValueChange={(v) => {
                setErrorMsg(null);
                const nextTab = v as 'login' | 'register' | 'claim';
                setTab(nextTab);
                if (nextTab === 'login' || nextTab === 'register') {
                  navigateAuthMode(nextTab);
                }
              }}
            >
              <TabsList className="w-full justify-start mb-6">
                <TabsTrigger value="login">{t('auth.tabSignIn')}</TabsTrigger>
                <TabsTrigger value="register">{t('auth.tabRegister')}</TabsTrigger>
                {!adminClaimed ? (
                  <TabsTrigger value="claim">{t('auth.tabAdminSetup')}</TabsTrigger>
                ) : null}
              </TabsList>

              {!errorMsg && sessionNotice ? (
                <div
                  role="status"
                  className="mb-5 rounded-lg border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] px-4 py-3 text-sm text-[var(--ph-text)]"
                >
                  {sessionNotice}
                </div>
              ) : null}

              {errorMsg ? (
                <div
                  role="alert"
                  className="mb-5 rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
                >
                  {errorMsg}
                </div>
              ) : null}

              <TabsContent value="login">
                <form onSubmit={handleLogin} className="space-y-4">
                  <h2 className="text-xl font-semibold">{t('auth.signInTitle')}</h2>
                  <div>
                    <label htmlFor="login-username" className="block text-sm font-medium mb-1.5">
                      {t('auth.username')}
                    </label>
                    <Input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      required
                      value={loginUsername}
                      onChange={(e) => setLoginUsername(e.target.value)}
                      placeholder="user.pharm"
                    />
                  </div>
                  <div>
                    <label htmlFor="login-password" className="block text-sm font-medium mb-1.5">
                      {t('auth.password')}
                    </label>
                    <Input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                    {submitting ? t('common.loading') : t('auth.signInButton')}
                  </Button>
                </form>
                <div className="my-5 flex items-center gap-3">
                  <div className="h-px flex-1 bg-[var(--ph-border)]" />
                  <span className="text-xs uppercase tracking-wider text-[var(--ph-text-subtle)]">
                    {t('landingPreview.orLabel')}
                  </span>
                  <div className="h-px flex-1 bg-[var(--ph-border)]" />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="w-full gap-2.5"
                  onClick={handleGoogleSignIn}
                  disabled={submitting}
                >
                  <GoogleMark className="h-4 w-4 shrink-0" />
                  <span>{t('landingPreview.googleBtn')}</span>
                </Button>
              </TabsContent>

              <TabsContent value="register">
                <form onSubmit={handleRegister} className="space-y-4">
                  <h2 className="text-xl font-semibold">{t('auth.registerTitle')}</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-username" className="block text-sm font-medium mb-1.5">
                        {t('auth.username')}
                      </label>
                      <Input
                        id="reg-username"
                        type="text"
                        autoComplete="username"
                        required
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value)}
                        placeholder="user.pharm"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-fullname" className="block text-sm font-medium mb-1.5">
                        {t('auth.fullName')}
                      </label>
                      <Input
                        id="reg-fullname"
                        type="text"
                        required
                        value={regFullName}
                        onChange={(e) => setRegFullName(e.target.value)}
                        placeholder="User"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-year" className="block text-sm font-medium mb-1.5">
                        {t('auth.studyYear')}
                      </label>
                      <SelectField
                        id="reg-year"
                        value={regYear}
                        onChange={(e) => setRegYear(e.target.value)}
                      >
                        {[1, 2, 3, 4, 5, 6].map((y) => (
                          <option key={y} value={y}>
                            {t('auth.yearOption', { year: y })}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                    <div>
                      <label htmlFor="reg-univ" className="block text-sm font-medium mb-1.5">
                        {t('auth.university')}
                      </label>
                      <SelectField
                        id="reg-univ"
                        value={regUniversityId}
                        onChange={(e) => setRegUniversityId(e.target.value)}
                      >
                        <option value="">{t('auth.selectUniversity')}</option>
                        {universities.map((u) => (
                          <option key={u.id} value={u.id}>
                            {locale === 'ar' ? u.nameAr : u.nameFr}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reg-email" className="block text-sm font-medium mb-1.5">
                      {t('auth.emailOptional')}
                    </label>
                    <Input
                      id="reg-email"
                      type="email"
                      autoComplete="email"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="student@univ-alger.dz"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-password" className="block text-sm font-medium mb-1.5">
                      {t('auth.password')}
                    </label>
                    <Input
                      id="reg-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                    {submitting ? t('common.loading') : t('auth.registerButton')}
                  </Button>
                </form>
                <div className="my-5 flex items-center gap-3">
                  <div className="h-px flex-1 bg-[var(--ph-border)]" />
                  <span className="text-xs uppercase tracking-wider text-[var(--ph-text-subtle)]">
                    {t('landingPreview.orLabel')}
                  </span>
                  <div className="h-px flex-1 bg-[var(--ph-border)]" />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="w-full gap-2.5"
                  onClick={handleGoogleSignIn}
                  disabled={submitting}
                >
                  <GoogleMark className="h-4 w-4 shrink-0" />
                  <span>{t('landingPreview.googleBtn')}</span>
                </Button>
              </TabsContent>

              {!adminClaimed ? (
                <TabsContent value="claim">
                  <form onSubmit={handleClaimAdmin} className="space-y-4">
                    <div>
                      <h2 className="text-xl font-semibold">{t('auth.claimAdminTitle')}</h2>
                      <p className="mt-1 text-sm text-[var(--ph-text-muted)]">
                        {t('auth.claimAdminDesc')}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="claim-username" className="block text-sm font-medium mb-1.5">
                          {t('auth.username')}
                        </label>
                        <Input
                          id="claim-username"
                          type="text"
                          required
                          value={adminUsername}
                          onChange={(e) => setAdminUsername(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="claim-fullname" className="block text-sm font-medium mb-1.5">
                          {t('auth.fullName')}
                        </label>
                        <Input
                          id="claim-fullname"
                          type="text"
                          required
                          value={adminFullName}
                          onChange={(e) => setAdminFullName(e.target.value)}
                          placeholder="Dr. Karim Admin"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="claim-email" className="block text-sm font-medium mb-1.5">
                        {t('auth.emailOptional')}
                      </label>
                      <Input
                        id="claim-email"
                        type="email"
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                      />
                    </div>
                    <div>
                      <label htmlFor="claim-password" className="block text-sm font-medium mb-1.5">
                        {t('auth.password')}
                      </label>
                      <Input
                        id="claim-password"
                        type="password"
                        required
                        minLength={10}
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                      />
                    </div>
                    <Button type="submit" size="lg" className="w-full" disabled={submitting}>
                      {submitting ? t('common.loading') : t('auth.claimAdminButton')}
                    </Button>
                  </form>
                </TabsContent>
              ) : null}
            </Tabs>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-4 text-xs text-[var(--ph-text-muted)]">
            <a
              href="https://t.me/Chahine00"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors"
            >
              <Send className="h-3.5 w-3.5" />
              <span dir="ltr">@Chahine00</span>
            </a>
            <button
              type="button"
              onClick={() => setContactOpen(true)}
              className="inline-flex items-center gap-1.5 hover:text-[var(--ph-text)] transition-colors cursor-pointer"
            >
              <LifeBuoy className="h-3.5 w-3.5" />
              <span>{t('landingPreview.contactLabel')}</span>
            </button>
          </div>

          {isDevDiag ? (
            <div
              data-testid="dev-auth-diagnostics"
              className="mt-5 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 text-xs space-y-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--ph-border)] pb-2">
                <span className="font-semibold text-sm">Auth Cookie Diagnostics (Dev Only)</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refreshMeDiagnostics()}
                  disabled={diagChecking}
                >
                  {diagChecking ? 'Checking...' : 'Check /api/auth/me'}
                </Button>
              </div>

              {diagError ? (
                <div className="text-[var(--ph-danger)] font-medium">{diagError}</div>
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 font-mono">
                <div>
                  <span className="text-[var(--ph-text-muted)]">Browser Origin: </span>
                  <span>{typeof window !== 'undefined' ? window.location.origin : 'n/a'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Embedded in iframe: </span>
                  <span>{typeof window !== 'undefined' ? String(window.self !== window.top) : 'n/a'}</span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Login HTTP Status: </span>
                  <span>{(loginDiag ?? meDiag?.lastLoginTrace)?.loginHttpStatus ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Server Issued Cookie: </span>
                  <span>
                    {(loginDiag ?? meDiag?.lastLoginTrace)
                      ? String((loginDiag ?? meDiag?.lastLoginTrace)!.cookieIssued)
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Session Inserted In Turso: </span>
                  <span>
                    {(loginDiag ?? meDiag?.lastLoginTrace)
                      ? String((loginDiag ?? meDiag?.lastLoginTrace)!.sessionInsertedInDb)
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Cookie Path: </span>
                  <span>{(loginDiag ?? meDiag?.lastLoginTrace)?.cookieAttributes?.path ?? '—'}</span>
                </div>

                <div className="sm:col-span-2">
                  <span className="text-[var(--ph-text-muted)]">Cookie Attributes: </span>
                  <span>
                    {(loginDiag ?? meDiag?.lastLoginTrace)?.cookieAttributes
                      ? `HttpOnly=${(loginDiag ?? meDiag?.lastLoginTrace)!.cookieAttributes!.httpOnly}, Secure=${(loginDiag ?? meDiag?.lastLoginTrace)!.cookieAttributes!.secure}, SameSite=${(loginDiag ?? meDiag?.lastLoginTrace)!.cookieAttributes!.sameSite}, Partitioned=${(loginDiag ?? meDiag?.lastLoginTrace)!.cookieAttributes!.partitioned}, Path=${(loginDiag ?? meDiag?.lastLoginTrace)!.cookieAttributes!.path}`
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">GET /api/auth/me Status: </span>
                  <span>{meDiag?.meHttpStatus ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">ph_session Present On /me: </span>
                  <span>
                    {meDiag
                      ? `${meDiag.phSessionCookiePresent} (rawHeader=${meDiag.rawCookieHeaderHasPhSession}, count=${meDiag.phSessionCookieCount})`
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Stored Hash Exists / Len: </span>
                  <span>
                    {meDiag
                      ? `${meDiag.storedHashExists} (len=${meDiag.storedHashLength ?? 'null'})`
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Cookie Hash Exists / Len: </span>
                  <span>
                    {meDiag
                      ? `${meDiag.cookieDerivedHashExists} (len=${meDiag.cookieDerivedHashLength ?? 'null'}, tokenLen=${meDiag.cookieTokenLength ?? 'null'})`
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Encoding / Hash Equal: </span>
                  <span>
                    {meDiag
                      ? `${meDiag.encodingType} / equal=${String(meDiag.hashEqualityResult)} (idx=${String(meDiag.matchedCandidateIndex)})`
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Session Hash In Turso: </span>
                  <span>{meDiag ? String(meDiag.sessionHashExistsInDb) : '—'}</span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Session Expired: </span>
                  <span>{meDiag ? String(meDiag.sessionExpired) : '—'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Authentication Succeeded: </span>
                  <span>{meDiag ? String(meDiag.authenticationSucceeded) : '—'}</span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Failure Reason: </span>
                  <span>{meDiag?.failureReason ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">DB Hostname Match: </span>
                  <span>
                    {meDiag
                      ? `${String(meDiag.databaseHostnameMatch)} (${meDiag.dbHostname})`
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">Server Origin Header: </span>
                  <span>{meDiag?.requestOrigin ?? (loginDiag ?? meDiag?.lastLoginTrace)?.requestOrigin ?? 'null'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Server Host / Forwarded: </span>
                  <span>
                    {meDiag
                      ? `${meDiag.requestHost ?? 'null'} / ${meDiag.forwardedHost ?? 'null'}`
                      : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">X-Forwarded-Proto: </span>
                  <span>{meDiag?.xForwardedProto ?? (loginDiag ?? meDiag?.lastLoginTrace)?.xForwardedProto ?? 'null'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Server isHttpsRequest(): </span>
                  <span>
                    {meDiag
                      ? String(meDiag.isHttpsRequest)
                      : loginDiag
                        ? String(loginDiag.isHttpsRequest)
                        : '—'}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ph-text-muted)]">DB Provider / Mode: </span>
                  <span>{meDiag ? `${meDiag.dbProvider} (${meDiag.dbMode})` : '—'}</span>
                </div>
                <div>
                  <span className="text-[var(--ph-text-muted)]">Last Login Row Still In DB: </span>
                  <span>
                    {meDiag
                      ? `exists=${meDiag.lastLoginSessionStillInDb}, expired=${meDiag.lastLoginSessionExpired}`
                      : '—'}
                  </span>
                </div>
              </div>
            </div>
          ) : null}
        </main>
      )}
      <ContactSupportModal open={contactOpen} onOpenChange={setContactOpen} />
    </div>
  );
}
