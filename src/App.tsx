import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { ThemeProvider, useTheme } from './components/ThemeProvider';
import { I18nProvider, useI18n } from './i18n/I18nContext';
import { AuthView } from './components/AuthView';
import { AppShell, type AppRoute } from './components/AppShell';
import { StudentDashboard } from './components/StudentDashboard';
import { CurriculumBrowser } from './components/CurriculumBrowser';
import { PracticeWorkspace } from './components/PracticeWorkspace';
import { ExamSimulatorWorkspace } from './components/ExamSimulatorWorkspace';
import { RevisionWorkspace } from './components/RevisionWorkspace';
import { RevisionHub } from './components/RevisionHub';
import { StudyStudioWorkspace } from './components/StudyStudioWorkspace';
import { AnalyticsWorkspace } from './components/AnalyticsWorkspace';
import { ProfileSettings } from './components/ProfileSettings';
import { AdminConsole } from './components/AdminConsole';
import { BrandMark, BrandWordmark } from './components/BrandMark';
import {
  apiFetch,
  subscribeUnauthenticatedResponse,
  type ApiUser,
  type ExamAttemptDetail,
  type ExamAttemptSummary,
  type ModuleItem,
  type UniversityItem,
} from './lib/api';
import { disconnectAdminGoogleDrive } from './lib/adminDriveDiscoveryAuth';

const VALID_ROUTES = new Set<AppRoute>([
  'home',
  'practice',
  'exams',
  'revise',
  'studio',
  'analytics',
  'library',
  'me',
  'admin',
]);

function readRouteFromHash(): AppRoute {
  if (typeof window === 'undefined') return 'home';
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  const base = raw.split(/[/?]/)[0] as AppRoute;
  return VALID_ROUTES.has(base) ? base : 'home';
}

function PharmaHelperRoot() {
  const { setLocale, t } = useI18n();
  const { setTheme } = useTheme();

  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<ApiUser | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [adminClaimed, setAdminClaimed] = useState(true);
  const [universities, setUniversities] = useState<UniversityItem[]>([]);
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [activeRoute, setActiveRoute] = useState<AppRoute>(() => readRouteFromHash());
  const [activeExamAttempt, setActiveExamAttempt] = useState<ExamAttemptSummary | null>(null);
  const revalidatingRef = useRef(false);
  const lastRevalidatedAtRef = useRef(0);
  const [pendingPracticeRetry, setPendingPracticeRetry] = useState<{
    questionIds: string[];
    nonce: number;
  } | null>(null);
  const [pendingPracticeTarget, setPendingPracticeTarget] = useState<{
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
    nonce: number;
  } | null>(null);
  const [pendingExamTarget, setPendingExamTarget] = useState<{
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    nonce: number;
  } | null>(null);
  const [libraryTabRequest, setLibraryTabRequest] = useState<{
    tab: 'drive' | 'curriculum';
    nonce: number;
  } | null>(null);
  const [showClassicRevisionSrs, setShowClassicRevisionSrs] = useState(false);

  const navigate = useCallback(
    (nextRoute: AppRoute, opts?: { libraryTab?: 'drive' | 'curriculum'; resourceId?: string }) => {
      if (nextRoute === 'library' && opts?.libraryTab) {
        setLibraryTabRequest({ tab: opts.libraryTab, nonce: Date.now() });
      }
      if (nextRoute !== 'revise') {
        setShowClassicRevisionSrs(false);
      }
      setActiveRoute(nextRoute);
      if (typeof window !== 'undefined') {
        const targetHash =
          nextRoute === 'studio' && opts?.resourceId
            ? `#studio?resourceId=${encodeURIComponent(opts.resourceId)}`
            : `#${nextRoute}`;
        if (window.location.hash !== targetHash) {
          window.history.pushState(null, '', targetHash);
        }
      }
    },
    []
  );

  useEffect(() => {
    function onHashChange() {
      setActiveRoute(readRouteFromHash());
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const loadCurriculum = useCallback(async () => {
    const [univRes, modRes] = await Promise.all([
      apiFetch<{ universities: UniversityItem[] }>('/api/curriculum/universities'),
      apiFetch<{ modules: ModuleItem[] }>('/api/curriculum/modules'),
    ]);
    setUniversities(univRes.universities);
    setModules(modRes.modules);
  }, []);

  const refreshActiveExam = useCallback(async () => {
    try {
      const res = await apiFetch<{ activeAttempt: ExamAttemptDetail | null }>(
        '/api/exams/attempts/active'
      );
      setActiveExamAttempt(res.activeAttempt ? res.activeAttempt.attempt : null);
    } catch {
      setActiveExamAttempt(null);
    }
  }, []);

  const revalidateSession = useCallback(
    async (opts?: { fromUnauthorized?: boolean }) => {
      if (revalidatingRef.current) return;
      revalidatingRef.current = true;
      try {
        const [meRes, setupRes] = await Promise.all([
          apiFetch<{ user: ApiUser | null }>('/api/auth/me'),
          apiFetch<{ adminClaimed: boolean }>('/api/auth/setup-status'),
        ]);
        lastRevalidatedAtRef.current = Date.now();
        setAdminClaimed(setupRes.adminClaimed);

        if (meRes.user) {
          setUser(meRes.user);
          setAuthNotice(null);
        } else {
          setUser(null);
          setActiveExamAttempt(null);
          if (opts?.fromUnauthorized) {
            setAuthNotice(t('auth.sessionExpiredNotice'));
          }
        }
      } catch {
        // Preserve current state on transient network failure during background revalidation
      } finally {
        revalidatingRef.current = false;
      }
    },
    [t]
  );

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      try {
        const [meRes, setupRes] = await Promise.all([
          apiFetch<{ user: ApiUser | null }>('/api/auth/me'),
          apiFetch<{ adminClaimed: boolean }>('/api/auth/setup-status'),
        ]);
        if (!active) return;

        lastRevalidatedAtRef.current = Date.now();
        setAdminClaimed(setupRes.adminClaimed);
        if (meRes.user) {
          setUser(meRes.user);
          setAuthNotice(null);
          const savedLocalLocale =
            typeof window !== 'undefined' ? window.localStorage.getItem('ph_locale') : null;
          if (
            !savedLocalLocale &&
            (meRes.user.preferredLocale === 'fr' || meRes.user.preferredLocale === 'ar')
          ) {
            setLocale(meRes.user.preferredLocale);
          }
          const savedLocalTheme =
            typeof window !== 'undefined' ? window.localStorage.getItem('ph_theme') : null;
          if (
            !savedLocalTheme &&
            (meRes.user.preferredTheme === 'light' || meRes.user.preferredTheme === 'dark')
          ) {
            setTheme(meRes.user.preferredTheme);
          }
          await refreshActiveExam();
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
  }, [loadCurriculum, refreshActiveExam, setLocale, setTheme]);

  useEffect(() => {
    if (!user) return;
    const unsubscribe = subscribeUnauthenticatedResponse(() => {
      void revalidateSession({ fromUnauthorized: true });
    });
    function maybeRevalidateOnFocus() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - lastRevalidatedAtRef.current < 15_000) return;
      void revalidateSession({ fromUnauthorized: true });
    }
    window.addEventListener('focus', maybeRevalidateOnFocus);
    document.addEventListener('visibilitychange', maybeRevalidateOnFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', maybeRevalidateOnFocus);
      document.removeEventListener('visibilitychange', maybeRevalidateOnFocus);
    };
  }, [revalidateSession, user]);

  async function handleLogout() {
    try {
      await disconnectAdminGoogleDrive();
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Always clear local session state even if server session was already invalidated
    } finally {
      setUser(null);
      setActiveExamAttempt(null);
      setAuthNotice(null);
      setActiveRoute('home');
      if (typeof window !== 'undefined' && window.location.hash !== '#welcome') {
        window.history.pushState(null, '', '#welcome');
      }
      try {
        const setupRes = await apiFetch<{ adminClaimed: boolean }>('/api/auth/setup-status');
        setAdminClaimed(setupRes.adminClaimed);
      } catch {
        // Ignore transient error refreshing setup status on logout
      }
    }
  }

  function handleAuthenticated(nextUser: ApiUser) {
    lastRevalidatedAtRef.current = Date.now();
    setAuthNotice(null);
    setUser(nextUser);
    const savedLocalLocale =
      typeof window !== 'undefined' ? window.localStorage.getItem('ph_locale') : null;
    if (
      !savedLocalLocale &&
      (nextUser.preferredLocale === 'fr' || nextUser.preferredLocale === 'ar')
    ) {
      setLocale(nextUser.preferredLocale);
    }
    const savedLocalTheme =
      typeof window !== 'undefined' ? window.localStorage.getItem('ph_theme') : null;
    if (
      !savedLocalTheme &&
      (nextUser.preferredTheme === 'light' || nextUser.preferredTheme === 'dark')
    ) {
      setTheme(nextUser.preferredTheme);
    }
    navigate('home');
    void loadCurriculum();
    void refreshActiveExam();
  }

  function handleRetryIncorrectFromExam(questionIds: string[]) {
    if (questionIds.length === 0) return;
    setPendingPracticeRetry({ questionIds, nonce: Date.now() });
    navigate('practice');
  }

  function handlePracticeTargetFromAnalytics(target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) {
    setPendingPracticeTarget({ ...target, nonce: Date.now() });
    navigate('practice');
  }

  function handleExamTarget(target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
  }) {
    setPendingExamTarget({ ...target, nonce: Date.now() });
    navigate('exams');
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-[var(--ph-bg)] text-[var(--ph-text)] flex flex-col items-center justify-center gap-3 p-6">
        <BrandMark className="h-10 w-10" />
        <BrandWordmark className="text-lg" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        adminClaimed={adminClaimed}
        universities={universities}
        sessionNotice={authNotice}
        onAuthenticated={handleAuthenticated}
        onAdminClaimed={() => setAdminClaimed(true)}
      />
    );
  }

  const canAccessStaffConsole = user.role === 'admin' || user.role === 'moderator';
  const defaultContentYear = modules.some(
    (m) => m.studyYear === user.studyYear && !m.isDemoSeed
  )
    ? user.studyYear
    : modules.some((m) => m.studyYear === 2 && !m.isDemoSeed)
      ? 2
      : ([2, 1, 3, 4, 5, 6].find((y) => modules.some((m) => m.studyYear === y)) ?? user.studyYear);

  return (
    <AppShell
      user={user}
      modules={modules}
      activeRoute={activeRoute}
      onNavigate={navigate}
      onOpenPracticeTarget={handlePracticeTargetFromAnalytics}
      onLogout={handleLogout}
    >
      {activeRoute === 'home' ? (
        <StudentDashboard
          user={user}
          universities={universities}
          modules={modules}
          activeExamAttempt={activeExamAttempt}
          onNavigate={navigate}
          onOpenPracticeTarget={handlePracticeTargetFromAnalytics}
          onOpenExamTarget={handleExamTarget}
        />
      ) : null}

      {activeRoute === 'practice' ? (
        <PracticeWorkspace
          defaultYear={defaultContentYear}
          userUniversityId={user.universityId}
          universities={universities}
          modules={modules}
          pendingRetryRequest={pendingPracticeRetry}
          onRetryConsumed={() => setPendingPracticeRetry(null)}
          pendingTargetFilter={pendingPracticeTarget}
          onTargetFilterConsumed={() => setPendingPracticeTarget(null)}
          onOpenAnalytics={() => navigate('analytics')}
        />
      ) : null}

      {activeRoute === 'exams' ? (
        <ExamSimulatorWorkspace
          defaultYear={defaultContentYear}
          userUniversityId={user.universityId}
          universities={universities}
          modules={modules}
          pendingExamTarget={pendingExamTarget}
          onExamTargetConsumed={() => setPendingExamTarget(null)}
          onRetryIncorrectQuestions={handleRetryIncorrectFromExam}
          onActiveAttemptChange={setActiveExamAttempt}
        />
      ) : null}

      {activeRoute === 'revise' ? (
        showClassicRevisionSrs ? (
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => setShowClassicRevisionSrs(false)}
              className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface-elevated)] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" />
              <span>{t('revisionHub.backToHub')}</span>
            </button>
            <RevisionWorkspace
              defaultYear={user.studyYear}
              modules={modules}
              onNavigate={navigate}
            />
          </div>
        ) : (
          <RevisionHub
            user={user}
            defaultYear={user.studyYear}
            onNavigate={navigate}
            onOpenPracticeTarget={handlePracticeTargetFromAnalytics}
            onOpenExamTarget={(target) => handleExamTarget({ ...target, chapterId: null })}
            onStartPracticeQuestions={handleRetryIncorrectFromExam}
            onOpenClassicSrs={() => setShowClassicRevisionSrs(true)}
          />
        )
      ) : null}

      {activeRoute === 'studio' ? <StudyStudioWorkspace user={user} /> : null}

      {activeRoute === 'analytics' ? (
        <AnalyticsWorkspace
          defaultYear={defaultContentYear}
          userPreferredTimezone={user.preferredTimezone}
          onPracticeTarget={handlePracticeTargetFromAnalytics}
          onOpenRevision={() => navigate('revise')}
        />
      ) : null}

      {activeRoute === 'library' ? (
        <CurriculumBrowser
          mode="library"
          defaultYear={defaultContentYear}
          userUniversityId={user.universityId}
          universities={universities}
          modules={modules}
          libraryTabRequest={libraryTabRequest}
          onOpenPracticeTarget={handlePracticeTargetFromAnalytics}
          onOpenExamTarget={handleExamTarget}
          onOpenRevision={() => navigate('revise')}
        />
      ) : null}

      {activeRoute === 'me' ? (
        <ProfileSettings
          user={user}
          universities={universities}
          onUserUpdated={setUser}
          onAccountDeleted={() => {
            setUser(null);
            setActiveExamAttempt(null);
            navigate('home');
          }}
        />
      ) : null}

      {activeRoute === 'admin' && canAccessStaffConsole ? (
        <AdminConsole
          user={user}
          universities={universities}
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
