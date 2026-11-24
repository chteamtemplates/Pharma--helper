import React, { useState } from 'react';
import { Moon, Sun, Languages, ShieldCheck } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import { useTheme } from './ThemeProvider';
import { apiFetch, ApiClientError, type ApiUser, type UniversityItem } from '../lib/api';

interface AuthViewProps {
  adminClaimed: boolean;
  universities: UniversityItem[];
  onAuthenticated: (user: ApiUser) => void;
  onAdminClaimed: () => void;
}

export function AuthView({
  adminClaimed,
  universities,
  onAuthenticated,
  onAdminClaimed,
}: AuthViewProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();

  const [tab, setTab] = useState<'login' | 'register' | 'claim'>('login');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ user: ApiUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginUsername,
          password: loginPassword,
        }),
      });
      onAuthenticated(res.user);
    } catch (err) {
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
          preferredLocale: locale,
          password: regPassword,
        }),
      });
      onAuthenticated(res.user);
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
      onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Admin setup failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex flex-col">
      <div className="border-b border-[var(--ph-border)] bg-[var(--ph-surface)]">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark className="w-8 h-8 shrink-0" />
            <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
              {t('brand.name')}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocale(locale === 'fr' ? 'ar' : 'fr')}
              aria-label="Switch language"
            >
              <Languages className="w-4 h-4" />
              <span>{locale === 'fr' ? t('common.languageAr') : t('common.languageFr')}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={toggleTheme}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}</span>
            </Button>
          </div>
        </div>
      </div>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 lg:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        <section className="lg:col-span-6 space-y-6">
          <div className="space-y-3">
            <p className="text-xs font-semibold text-[var(--ph-primary)] tracking-wide">
              {t('common.phaseRoadmap')}
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-balance">
              {t('brand.tagline')}
            </h1>
            <p className="text-base text-[var(--ph-text-muted)] leading-relaxed max-w-xl">
              {t('home.phaseStatusBody')}
            </p>
          </div>

          <div className="border border-[var(--ph-border)] bg-[var(--ph-surface)] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ph-accent)]">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{t('common.demoBadge')}</span>
            </div>
            <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
              {t('brand.demoNotice')}
            </p>
            <div className="pt-2 border-t border-[var(--ph-border)] flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--ph-text-subtle)]">
              <span>SQLite WAL + FTS5</span>
              <span aria-hidden="true">·</span>
              <span>Argon2id + RBAC</span>
              <span aria-hidden="true">·</span>
              <span>FR / AR RTL</span>
              <span aria-hidden="true">·</span>
              <span>Years 1–6</span>
            </div>
          </div>
        </section>

        <section className="lg:col-span-6">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 sm:p-8">
            <Tabs
              value={tab}
              onValueChange={(v) => {
                setErrorMsg(null);
                setTab(v as 'login' | 'register' | 'claim');
              }}
            >
              <TabsList className="w-full justify-start mb-6">
                <TabsTrigger value="login">{t('auth.tabSignIn')}</TabsTrigger>
                <TabsTrigger value="register">{t('auth.tabRegister')}</TabsTrigger>
                {!adminClaimed ? (
                  <TabsTrigger value="claim">{t('auth.tabAdminSetup')}</TabsTrigger>
                ) : null}
              </TabsList>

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
                      placeholder="amina.pharm"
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
                        placeholder="amina.pharm"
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
                        placeholder="Amina Benali"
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
        </section>
      </main>
    </div>
  );
}
