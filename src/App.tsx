import React, { useCallback, useEffect, useState } from 'react';
import { ThemeProvider, useTheme } from './components/ThemeProvider';
import { I18nProvider, useI18n } from './i18n/I18nContext';
import { AuthView } from './components/AuthView';
import { AppShell, type AppRoute } from './components/AppShell';
import { StudentDashboard } from './components/StudentDashboard';
import { CurriculumBrowser } from './components/CurriculumBrowser';
import { ProfileSettings } from './components/ProfileSettings';
import { AdminConsole } from './components/AdminConsole';
import { apiFetch, type ApiUser, type ModuleItem, type UniversityItem } from './lib/api';

function PharmaHelperRoot() {
  const { setLocale } = useI18n();
  const { setTheme } = useTheme();

  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<ApiUser | null>(null);
  const [adminClaimed, setAdminClaimed] = useState(true);
  const [universities, setUniversities] = useState<UniversityItem[]>([]);
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [activeRoute, setActiveRoute] = useState<AppRoute>('home');

  const loadCurriculum = useCallback(async () => {
    const [univRes, modRes] = await Promise.all([
      apiFetch<{ universities: UniversityItem[] }>('/api/curriculum/universities'),
      apiFetch<{ modules: ModuleItem[] }>('/api/curriculum/modules'),
    ]);
    setUniversities(univRes.universities);
    setModules(modRes.modules);
  }, []);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      try {
        const [meRes, setupRes] = await Promise.all([
          apiFetch<{ user: ApiUser | null }>('/api/auth/me'),
          apiFetch<{ adminClaimed: boolean }>('/api/auth/setup-status'),
        ]);
        if (!active) return;

        setAdminClaimed(setupRes.adminClaimed);
        if (meRes.user) {
          setUser(meRes.user);
          if (meRes.user.preferredLocale === 'fr' || meRes.user.preferredLocale === 'ar') {
            setLocale(meRes.user.preferredLocale);
          }
          if (meRes.user.preferredTheme === 'light' || meRes.user.preferredTheme === 'dark') {
            setTheme(meRes.user.preferredTheme);
          }
        }
        await loadCurriculum();
      } finally {
        if (active) setBooting(false);
      }
    }
    void bootstrap();
    return () => {
      active = false;
    };
  }, [loadCurriculum, setLocale, setTheme]);

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setActiveRoute('home');
  }

  function handleAuthenticated(nextUser: ApiUser) {
    setUser(nextUser);
    setActiveRoute('home');
    void loadCurriculum();
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex items-center justify-center p-6">
        <p className="text-sm text-[var(--ph-text-muted)]">Pharma-Helper...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        adminClaimed={adminClaimed}
        universities={universities}
        onAuthenticated={handleAuthenticated}
        onAdminClaimed={() => setAdminClaimed(true)}
      />
    );
  }

  const canAccessStaffConsole = user.role === 'admin' || user.role === 'moderator';

  return (
    <AppShell
      user={user}
      activeRoute={activeRoute}
      onNavigate={setActiveRoute}
      onLogout={handleLogout}
    >
      {activeRoute === 'home' ? (
        <StudentDashboard user={user} modules={modules} onNavigate={setActiveRoute} />
      ) : null}

      {activeRoute === 'practice' ? (
        <CurriculumBrowser mode="practice" defaultYear={user.studyYear} modules={modules} />
      ) : null}

      {activeRoute === 'revise' ? (
        <CurriculumBrowser mode="revise" defaultYear={user.studyYear} modules={modules} />
      ) : null}

      {activeRoute === 'library' ? (
        <CurriculumBrowser mode="library" defaultYear={user.studyYear} modules={modules} />
      ) : null}

      {activeRoute === 'me' ? (
        <ProfileSettings
          user={user}
          universities={universities}
          onUserUpdated={setUser}
          onAccountDeleted={() => {
            setUser(null);
            setActiveRoute('home');
          }}
        />
      ) : null}

      {activeRoute === 'admin' && canAccessStaffConsole ? (
        <AdminConsole
          user={user}
          modules={modules}
          onCurriculumChanged={loadCurriculum}
        />
      ) : null}
    </AppShell>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <PharmaHelperRoot />
      </I18nProvider>
    </ThemeProvider>
  );
}
