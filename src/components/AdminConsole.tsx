import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  Crown,
  DatabaseBackup,
  FileCheck2,
  FileText,
  Flag,
  FolderCog,
  FolderKanban,
  FolderSearch,
  Layers,
  ScrollText,
  Users,
} from 'lucide-react';
import { SelectField } from './ui/input';
import { StaffQuestionWorkspace } from './StaffQuestionWorkspace';
import { QrocAdminWorkspace } from './QrocAdminWorkspace';
import { AdminExamManager } from './AdminExamManager';
import { AdminAnalyticsTab } from './AdminAnalyticsTab';
import { OfficialDecksManager } from './OfficialDecksManager';
import { AdminGovernancePanel } from './AdminGovernancePanel';
import { AdminUsersPanel } from './AdminUsersPanel';
import { AdminSubscriptionsPanel } from './AdminSubscriptionsPanel';
import { AdminReportsPanel } from './AdminReportsPanel';
import { AdminAuditLogPanel } from './AdminAuditLogPanel';
import { AdminBackupsPanel } from './AdminBackupsPanel';
import { AdminSystemHealthPanel } from './AdminSystemHealthPanel';
import { AdminCurriculumManager } from './AdminCurriculumManager';
import { AdminDriveYearLinksPanel } from './AdminDriveYearLinksPanel';
import { AdminDriveDiscoveryPanel } from './AdminDriveDiscoveryPanel';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type ApiUser,
  type ModuleItem,
  type UniversityItem,
} from '../lib/api';

interface AdminConsoleProps {
  user: ApiUser;
  universities: UniversityItem[];
  modules: ModuleItem[];
  onCurriculumChanged: () => Promise<void>;
}

type ControlSectionId =
  | 'governance'
  | 'reports'
  | 'analytics'
  | 'curriculum'
  | 'driveDiscovery'
  | 'driveYears'
  | 'moderator'
  | 'qroc'
  | 'exams'
  | 'officialDecks'
  | 'subscriptions'
  | 'users'
  | 'audit'
  | 'backups'
  | 'health';

export function AdminConsole({
  user,
  universities,
  modules,
  onCurriculumChanged,
}: AdminConsoleProps) {
  const { t } = useI18n();
  const isAdmin = user.role === 'admin';

  const [activeSection, setActiveSection] = useState<ControlSectionId>('governance');
  const [moderatorSummary, setModeratorSummary] = useState<{
    reviewQueueCount: number;
    qcmQcsReviewQueueCount?: number;
    qrocReviewQueueCount?: number;
    publishedQuestionsCount: number;
    openReportsCount: number;
    notes: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setErrorMsg(null);
    try {
      const modRes = await apiFetch<{
        reviewQueueCount: number;
        qcmQcsReviewQueueCount?: number;
        qrocReviewQueueCount?: number;
        publishedQuestionsCount: number;
        openReportsCount: number;
        notes: string;
      }>('/api/moderator/workspace');
      setModeratorSummary(modRes);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load console summary');
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const navGroups = useMemo(() => {
    const groups: Array<{
      id: string;
      heading: string;
      items: Array<{
        id: ControlSectionId;
        label: string;
        icon: React.ComponentType<{ className?: string }>;
        count?: number;
      }>;
    }> = [
      {
        id: 'operations',
        heading: t('admin.navSectionOperations'),
        items: [
          { id: 'governance', label: t('admin.tabGovernance'), icon: FolderKanban },
          {
            id: 'reports',
            label: t('admin.tabReports'),
            icon: Flag,
            count: moderatorSummary?.openReportsCount,
          },
          ...(isAdmin
            ? [{ id: 'analytics' as const, label: t('admin.tabAnalytics'), icon: BarChart3 }]
            : []),
        ],
      },
      {
        id: 'content',
        heading: t('admin.navSectionContent'),
        items: [
          ...(isAdmin
            ? [
                { id: 'curriculum' as const, label: t('admin.tabCurriculum'), icon: BookOpen },
                {
                  id: 'driveDiscovery' as const,
                  label: t('admin.tabDriveDiscovery'),
                  icon: FolderSearch,
                },
                { id: 'driveYears' as const, label: t('admin.tabDriveYears'), icon: FolderCog },
              ]
            : []),
          {
            id: 'moderator',
            label: t('admin.tabModerator'),
            icon: FileCheck2,
            count: moderatorSummary?.qcmQcsReviewQueueCount ?? moderatorSummary?.reviewQueueCount,
          },
          {
            id: 'qroc',
            label: t('admin.tabQroc'),
            icon: FileText,
            count: moderatorSummary?.qrocReviewQueueCount,
          },
          ...(isAdmin
            ? [{ id: 'exams' as const, label: t('admin.tabExams'), icon: ClipboardCheck }]
            : []),
          { id: 'officialDecks', label: t('admin.tabOfficialDecks'), icon: Layers },
        ],
      },
    ];

    if (isAdmin) {
      groups.push({
        id: 'security',
        heading: t('admin.navSectionSecurity'),
        items: [
          { id: 'subscriptions', label: t('admin.tabSubscriptions'), icon: Crown },
          { id: 'users', label: t('admin.tabUsers'), icon: Users },
          { id: 'audit', label: t('admin.tabAudit'), icon: ScrollText },
          { id: 'backups', label: t('admin.tabBackups'), icon: DatabaseBackup },
          { id: 'health', label: t('admin.tabHealth'), icon: Activity },
        ],
      });
    }

    return groups;
  }, [isAdmin, moderatorSummary, t]);

  function handleNavigateSection(next: string) {
    setActiveSection(next as ControlSectionId);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-[var(--ph-border)] pb-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {isAdmin ? t('admin.controlCenterTitle') : t('admin.moderatorTitle')}
          </h1>
          <p className="text-sm text-[var(--ph-text-muted)]">
            {isAdmin ? t('admin.controlCenterSubtitle') : t('admin.moderatorSubtitle')}
          </p>
        </div>

        {moderatorSummary ? (
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono-tabular text-[var(--ph-text-muted)] shrink-0">
            <span>
              {t('admin.publishedQuestions')}:{' '}
              <strong className="text-[var(--ph-primary)]">
                {moderatorSummary.publishedQuestionsCount}
              </strong>
            </span>
            <span>
              {t('admin.reviewQueue')}:{' '}
              <strong className="text-[var(--ph-text)]">
                {moderatorSummary.reviewQueueCount}
              </strong>
            </span>
            <span>
              {t('admin.openReports')}:{' '}
              <strong className="text-[var(--ph-accent)]">
                {moderatorSummary.openReportsCount}
              </strong>
            </span>
          </div>
        ) : null}
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Mobile section selector */}
      <div className="lg:hidden">
        <label htmlFor="admin-mobile-nav" className="block text-xs font-medium mb-1">
          {t('admin.navSelectLabel')}
        </label>
        <SelectField
          id="admin-mobile-nav"
          value={activeSection}
          onChange={(e) => setActiveSection(e.target.value as ControlSectionId)}
        >
          {navGroups.map((group) => (
            <optgroup key={group.id} label={group.heading}>
              {group.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                  {typeof item.count === 'number' && item.count > 0 ? ` (${item.count})` : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </SelectField>
      </div>

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Desktop Sidebar Navigation Rail */}
        <nav
          aria-label={t('admin.navSelectLabel')}
          className="hidden lg:block w-64 shrink-0 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 space-y-5 sticky top-20"
        >
          {navGroups.map((group) => (
            <div key={group.id} className="space-y-1">
              <p className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ph-text-subtle)]">
                {group.heading}
              </p>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setActiveSection(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer text-start ${
                        active
                          ? 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] font-semibold'
                          : 'text-[var(--ph-text-muted)] hover:bg-[var(--ph-surface-subtle)] hover:text-[var(--ph-text)]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {typeof item.count === 'number' && item.count > 0 ? (
                        <span className="font-mono-tabular text-[11px] px-1.5 py-0.5 rounded bg-[var(--ph-surface)] border border-[var(--ph-border)]">
                          {item.count}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Active Control Center Workspace */}
        <div className="flex-1 min-w-0 w-full">
          {activeSection === 'governance' ? (
            <AdminGovernancePanel onNavigateTab={handleNavigateSection} />
          ) : null}

          {activeSection === 'reports' ? (
            <AdminReportsPanel onDataChanged={() => void loadSummary()} />
          ) : null}

          {isAdmin && activeSection === 'analytics' ? <AdminAnalyticsTab /> : null}

          {isAdmin && activeSection === 'curriculum' ? (
            <AdminCurriculumManager
              universities={universities}
              onCurriculumChanged={async () => {
                await onCurriculumChanged();
                await loadSummary();
              }}
              onNavigateToReviewQueue={() => setActiveSection('moderator')}
            />
          ) : null}

          {isAdmin && activeSection === 'driveDiscovery' ? (
            <AdminDriveDiscoveryPanel
              universities={universities}
              onCurriculumChanged={async () => {
                await onCurriculumChanged();
                await loadSummary();
              }}
            />
          ) : null}

          {isAdmin && activeSection === 'driveYears' ? <AdminDriveYearLinksPanel /> : null}

          {activeSection === 'moderator' ? (
            <div className="space-y-6">
              {isAdmin ? (
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                  <h2 className="text-sm font-semibold">{t('admin.moderatorTitle')}</h2>
                  <p className="text-sm text-[var(--ph-text-muted)]">
                    {t('admin.moderatorSubtitle')}
                  </p>
                </div>
              ) : null}
              <StaffQuestionWorkspace
                modules={modules}
                onStatsChanged={loadSummary}
                canAuditQuestionSources={isAdmin}
                canBulkPublish={isAdmin}
                qrocInReviewCount={moderatorSummary?.qrocReviewQueueCount ?? 0}
                onOpenQrocTab={() => setActiveSection('qroc')}
              />
            </div>
          ) : null}

          {activeSection === 'qroc' ? (
            <div className="space-y-6">
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <h2 className="text-sm font-semibold">{t('admin.qrocTitle')}</h2>
                <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.qrocSubtitle')}</p>
              </div>
              <QrocAdminWorkspace
                modules={modules}
                onStatsChanged={loadSummary}
                canRescueDriveSources={isAdmin}
                canBulkPublish={isAdmin}
              />
            </div>
          ) : null}

          {isAdmin && activeSection === 'exams' ? (
            <AdminExamManager
              universities={universities}
              modules={modules}
              onDataChanged={loadSummary}
            />
          ) : null}

          {activeSection === 'officialDecks' ? <OfficialDecksManager modules={modules} /> : null}

          {isAdmin && activeSection === 'subscriptions' ? (
            <AdminSubscriptionsPanel onDataChanged={() => void loadSummary()} />
          ) : null}

          {isAdmin && activeSection === 'users' ? (
            <AdminUsersPanel currentUser={user} onDataChanged={() => void loadSummary()} />
          ) : null}

          {isAdmin && activeSection === 'audit' ? <AdminAuditLogPanel /> : null}

          {isAdmin && activeSection === 'backups' ? (
            <AdminBackupsPanel onDataChanged={() => void loadSummary()} />
          ) : null}

          {isAdmin && activeSection === 'health' ? <AdminSystemHealthPanel /> : null}
        </div>
      </div>
    </div>
  );
}
