import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  ExternalLink,
  FolderLock,
  FolderOpen,
  Info,
  RefreshCw,
} from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type StudentDriveYearLinkItem } from '../lib/api';
import { STUDY_YEARS, validateGoogleDriveFolderUrl } from '../lib/driveYearLinks';

interface DriveYearShortcutsProps {
  currentStudyYear: number;
  onOpenCurriculum?: () => void;
}

export function DriveYearShortcuts({
  currentStudyYear,
  onOpenCurriculum,
}: DriveYearShortcutsProps) {
  const { locale, t } = useI18n();
  const [years, setYears] = useState<StudentDriveYearLinkItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadYears = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ years: StudentDriveYearLinkItem[] }>(
        '/api/library/drive-years'
      );
      setYears(res.years);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('driveYears.loadError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadYears();
  }, [loadYears]);

  const byYear = new Map<number, StudentDriveYearLinkItem>();
  for (const item of years) {
    byYear.set(item.studyYear, item);
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-2">
        <div className="flex items-start gap-3">
          <FolderOpen className="w-5 h-5 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
          <div className="space-y-1.5 min-w-0">
            <h2 className="text-base font-semibold text-[var(--ph-text)]">
              {t('driveYears.headerTitle')}
            </h2>
            <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
              {t('driveYears.headerDesc')}
            </p>
            <p className="text-xs text-[var(--ph-text-subtle)] flex items-start gap-1.5 pt-0.5">
              <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{t('driveYears.permissionsHint')}</span>
            </p>
          </div>
        </div>
      </section>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <p className="text-sm text-[var(--ph-danger)]">{errorMsg}</p>
          <Button variant="outline" size="sm" onClick={() => void loadYears()}>
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{t('driveYears.retryBtn')}</span>
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div
          aria-busy="true"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          {STUDY_YEARS.map((year) => (
            <div
              key={year}
              className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 h-44 animate-pulse space-y-3"
            >
              <div className="h-4 w-20 rounded bg-[var(--ph-surface-subtle)]" />
              <div className="h-6 w-36 rounded bg-[var(--ph-surface-subtle)]" />
              <div className="h-4 w-full rounded bg-[var(--ph-surface-subtle)]" />
            </div>
          ))}
        </div>
      ) : (
        <div
          data-testid="drive-years-grid"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          {STUDY_YEARS.map((year) => {
            const record = byYear.get(year) ?? {
              studyYear: year,
              isAvailable: false,
              folderUrl: null,
              noteFr: '',
              noteAr: '',
              status: 'unconfigured' as const,
            };

            const isCurrentYear = year === currentStudyYear;
            const yearLabel = t(`driveYears.year${year}`);
            const note =
              locale === 'ar'
                ? record.noteAr || record.noteFr
                : record.noteFr || record.noteAr;

            const safeCheck =
              record.isAvailable && record.folderUrl
                ? validateGoogleDriveFolderUrl(record.folderUrl)
                : null;
            const safeHref =
              safeCheck?.valid && safeCheck.normalizedUrl ? safeCheck.normalizedUrl : null;

            return (
              <article
                key={year}
                data-testid={`drive-year-card-${year}`}
                data-current-year={isCurrentYear ? 'true' : 'false'}
                className={`rounded-xl border p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isCurrentYear
                    ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
                    : 'border-[var(--ph-border)] bg-[var(--ph-surface)]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-mono-tabular">
                      <span
                        className={`font-semibold ${
                          isCurrentYear
                            ? 'text-[var(--ph-primary)]'
                            : 'text-[var(--ph-text-subtle)]'
                        }`}
                      >
                        {String(year).padStart(2, '0')}
                      </span>
                      {isCurrentYear ? (
                        <>
                          <span aria-hidden="true" className="text-[var(--ph-text-subtle)]">
                            ·
                          </span>
                          <span className="font-sans font-semibold text-[var(--ph-primary)]">
                            {t('driveYears.currentYearLabel')}
                          </span>
                        </>
                      ) : null}
                    </div>

                    {safeHref ? (
                      <FolderOpen
                        aria-hidden="true"
                        className="w-5 h-5 shrink-0 text-[var(--ph-primary)]"
                      />
                    ) : (
                      <FolderLock
                        aria-hidden="true"
                        className="w-5 h-5 shrink-0 text-[var(--ph-text-subtle)]"
                      />
                    )}
                  </div>

                  <div className="space-y-1">
                    <h3 className="text-lg font-bold tracking-tight text-[var(--ph-text)]">
                      {yearLabel}
                    </h3>
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('driveYears.destinationLabel')}
                    </p>
                  </div>

                  {note ? (
                    <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                      {note}
                    </p>
                  ) : null}
                </div>

                {safeHref ? (
                  <div className="pt-1">
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t('driveYears.openFolderAria', { yearLabel })}
                      className="inline-flex w-full items-center justify-between gap-2 rounded-lg bg-[var(--ph-primary)] px-4 py-2.5 text-sm font-medium text-white hover:bg-[var(--ph-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ph-primary)] transition-colors"
                    >
                      <span>{t('driveYears.openFolderBtn')}</span>
                      <ExternalLink className="w-4 h-4 shrink-0" />
                    </a>
                  </div>
                ) : (
                  <div className="pt-2 border-t border-[var(--ph-border)] space-y-2.5">
                    <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                      {record.status === 'disabled'
                        ? t('driveYears.unavailableDisabled')
                        : t('driveYears.unavailableUnconfigured')}
                    </p>
                    {onOpenCurriculum ? (
                      <button
                        type="button"
                        onClick={onOpenCurriculum}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>{t('driveYears.browseCurriculumFallback')}</span>
                      </button>
                    ) : null}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
