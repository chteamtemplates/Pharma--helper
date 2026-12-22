import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderCog,
  Info,
  Link2,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type AdminDriveYearLinkItem,
  type DriveLinkDiagnosticResult,
  type DriveLinkTestStatus,
} from '../lib/api';
import { validateGoogleDriveFolderUrl } from '../lib/driveYearLinks';

interface DraftYearState {
  folderUrl: string;
  isEnabled: boolean;
  noteFr: string;
  noteAr: string;
}

export function AdminDriveYearLinksPanel() {
  const { t } = useI18n();
  const [items, setItems] = useState<AdminDriveYearLinkItem[]>([]);
  const [drafts, setDrafts] = useState<Record<number, DraftYearState>>({});
  const [loading, setLoading] = useState(true);
  const [savingYear, setSavingYear] = useState<number | null>(null);
  const [testingYear, setTestingYear] = useState<number | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [yearFeedback, setYearFeedback] = useState<
    Record<number, { type: 'success' | 'error' | 'diagnostic'; message: string }>
  >({});

  const syncDrafts = useCallback((rows: AdminDriveYearLinkItem[]) => {
    const next: Record<number, DraftYearState> = {};
    for (const row of rows) {
      next[row.studyYear] = {
        folderUrl: row.folderUrl ?? '',
        isEnabled: row.isEnabled,
        noteFr: row.noteFr,
        noteAr: row.noteAr,
      };
    }
    setDrafts(next);
  }, []);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setGlobalError(null);
    try {
      const res = await apiFetch<{ years: AdminDriveYearLinkItem[] }>(
        '/api/admin/drive-year-links'
      );
      setItems(res.years);
      syncDrafts(res.years);
    } catch (err) {
      setGlobalError(
        err instanceof ApiClientError ? err.message : 'Failed to load Drive folder settings'
      );
    } finally {
      setLoading(false);
    }
  }, [syncDrafts]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  function updateDraft(year: number, patch: Partial<DraftYearState>) {
    setDrafts((prev) => {
      const current = prev[year] ?? {
        folderUrl: '',
        isEnabled: false,
        noteFr: '',
        noteAr: '',
      };
      return {
        ...prev,
        [year]: { ...current, ...patch },
      };
    });
    setYearFeedback((prev) => {
      if (!prev[year]) return prev;
      const copy = { ...prev };
      delete copy[year];
      return copy;
    });
  }

  function formatDiagnosticLabel(status: DriveLinkTestStatus): string {
    switch (status) {
      case 'reachable':
        return t('admin.driveDiagReachable');
      case 'restricted':
        return t('admin.driveDiagRestricted');
      case 'not_found':
        return t('admin.driveDiagNotFound');
      case 'invalid':
        return t('admin.driveDiagInvalid');
      case 'unreachable':
        return t('admin.driveDiagUnreachable');
      default:
        return t('admin.driveDiagUntested');
    }
  }

  async function handleSaveYear(year: number) {
    const draft = drafts[year];
    if (!draft) return;

    const trimmedUrl = draft.folderUrl.trim();
    if (trimmedUrl) {
      const check = validateGoogleDriveFolderUrl(trimmedUrl);
      if (!check.valid) {
        setYearFeedback((prev) => ({
          ...prev,
          [year]: { type: 'error', message: t('admin.driveUrlInvalidHint') },
        }));
        return;
      }
    }

    if (draft.isEnabled && !trimmedUrl) {
      setYearFeedback((prev) => ({
        ...prev,
        [year]: { type: 'error', message: t('admin.driveUrlRequiredEnable') },
      }));
      return;
    }

    setSavingYear(year);
    try {
      const res = await apiFetch<{ link: AdminDriveYearLinkItem }>(
        `/api/admin/drive-year-links/${year}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            folderUrl: trimmedUrl || null,
            isEnabled: draft.isEnabled,
            noteFr: draft.noteFr.trim(),
            noteAr: draft.noteAr.trim(),
          }),
        }
      );
      setItems((prev) => prev.map((it) => (it.studyYear === year ? res.link : it)));
      setDrafts((prev) => ({
        ...prev,
        [year]: {
          folderUrl: res.link.folderUrl ?? '',
          isEnabled: res.link.isEnabled,
          noteFr: res.link.noteFr,
          noteAr: res.link.noteAr,
        },
      }));
      setYearFeedback((prev) => ({
        ...prev,
        [year]: {
          type: 'success',
          message: t('admin.driveSavedNotice', {
            yearLabel: t(`driveYears.year${year}`),
          }),
        },
      }));
    } catch (err) {
      setYearFeedback((prev) => ({
        ...prev,
        [year]: {
          type: 'error',
          message: err instanceof ApiClientError ? err.message : 'Save failed',
        },
      }));
    } finally {
      setSavingYear(null);
    }
  }

  async function handleTestYear(year: number) {
    const draft = drafts[year];
    const trimmedUrl = draft?.folderUrl.trim() ?? '';
    const check = validateGoogleDriveFolderUrl(trimmedUrl);
    if (!check.valid) {
      setYearFeedback((prev) => ({
        ...prev,
        [year]: { type: 'error', message: t('admin.driveUrlInvalidHint') },
      }));
      return;
    }

    setTestingYear(year);
    try {
      const res = await apiFetch<{
        link: AdminDriveYearLinkItem;
        diagnostic: DriveLinkDiagnosticResult;
      }>(`/api/admin/drive-year-links/${year}/test`, {
        method: 'POST',
        body: JSON.stringify({ folderUrl: check.normalizedUrl }),
      });
      setItems((prev) => prev.map((it) => (it.studyYear === year ? res.link : it)));
      const diagText = `${formatDiagnosticLabel(res.diagnostic.status)}${
        res.diagnostic.httpStatus ? ` (HTTP ${res.diagnostic.httpStatus})` : ''
      }`;
      setYearFeedback((prev) => ({
        ...prev,
        [year]: { type: 'diagnostic', message: diagText },
      }));
    } catch (err) {
      setYearFeedback((prev) => ({
        ...prev,
        [year]: {
          type: 'error',
          message: err instanceof ApiClientError ? err.message : 'Diagnostic check failed',
        },
      }));
    } finally {
      setTestingYear(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <FolderCog className="w-5 h-5 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
            <div className="space-y-1 min-w-0">
              <h2 className="text-base font-semibold text-[var(--ph-text)]">
                {t('admin.driveYearsTitle')}
              </h2>
              <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
                {t('admin.driveYearsDesc')}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadLinks()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        <p className="text-xs text-[var(--ph-text-subtle)] flex items-start gap-1.5 pt-1 border-t border-[var(--ph-border)]">
          <Info className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ph-accent)]" />
          <span>{t('admin.driveYearsDiagnosticNote')}</span>
        </p>
      </div>

      {globalError ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {globalError}
        </div>
      ) : null}

      <div className="space-y-4">
        {items.map((item) => {
          const year = item.studyYear;
          const draft = drafts[year] ?? {
            folderUrl: item.folderUrl ?? '',
            isEnabled: item.isEnabled,
            noteFr: item.noteFr,
            noteAr: item.noteAr,
          };

          const trimmedUrl = draft.folderUrl.trim();
          const urlValidation = trimmedUrl ? validateGoogleDriveFolderUrl(trimmedUrl) : null;
          const urlInvalid = Boolean(trimmedUrl && urlValidation && !urlValidation.valid);
          const previewHref =
            urlValidation?.valid && urlValidation.normalizedUrl
              ? urlValidation.normalizedUrl
              : null;

          const isDirty =
            trimmedUrl !== (item.folderUrl ?? '') ||
            draft.isEnabled !== item.isEnabled ||
            draft.noteFr.trim() !== item.noteFr ||
            draft.noteAr.trim() !== item.noteAr;

          const feedback = yearFeedback[year];
          const yearLabel = t(`driveYears.year${year}`);

          return (
            <section
              key={year}
              data-testid={`admin-drive-year-row-${year}`}
              className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-tabular text-sm font-bold text-[var(--ph-primary)]">
                    {String(year).padStart(2, '0')}
                  </span>
                  <span aria-hidden="true" className="text-[var(--ph-text-subtle)]">
                    ·
                  </span>
                  <h3 className="text-base font-semibold text-[var(--ph-text)]">{yearLabel}</h3>
                  <span aria-hidden="true" className="text-[var(--ph-text-subtle)]">
                    ·
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      draft.isEnabled
                        ? 'text-[var(--ph-primary)]'
                        : 'text-[var(--ph-text-subtle)]'
                    }`}
                  >
                    {draft.isEnabled ? t('admin.driveStatusEnabled') : t('admin.driveStatusDisabled')}
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('admin.driveEnableToggle')}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.isEnabled}
                    aria-label={`${t('admin.driveEnableToggle')} — ${yearLabel}`}
                    onClick={() => {
                      const nextEnabled = !draft.isEnabled;
                      if (nextEnabled && !trimmedUrl) {
                        setYearFeedback((prev) => ({
                          ...prev,
                          [year]: { type: 'error', message: t('admin.driveUrlRequiredEnable') },
                        }));
                        return;
                      }
                      updateDraft(year, { isEnabled: nextEnabled });
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                      draft.isEnabled
                        ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)]'
                        : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)]'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                        draft.isEnabled
                          ? 'ltr:translate-x-6 rtl:-translate-x-6'
                          : 'ltr:translate-x-1 rtl:-translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor={`drive-url-${year}`}
                    className="block text-xs font-medium text-[var(--ph-text)] mb-1"
                  >
                    {t('admin.driveUrlLabel')}
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Link2 className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                      <Input
                        id={`drive-url-${year}`}
                        type="url"
                        dir="ltr"
                        value={draft.folderUrl}
                        onChange={(e) => updateDraft(year, { folderUrl: e.target.value })}
                        placeholder={t('admin.driveUrlPlaceholder')}
                        className="ps-9 font-mono-tabular text-xs"
                        aria-invalid={urlInvalid}
                      />
                    </div>
                    {(trimmedUrl || previewHref) ? (
                      <div className="flex items-center gap-2 shrink-0">
                        {trimmedUrl ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`${t('admin.driveClearUrlBtn')} — ${yearLabel}`}
                            onClick={() => updateDraft(year, { folderUrl: '', isEnabled: false })}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{t('admin.driveClearUrlBtn')}</span>
                          </Button>
                        ) : null}
                        {previewHref ? (
                          <a
                            href={previewHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 text-xs font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface-subtle)] transition-colors"
                          >
                            <span>{t('admin.driveOpenPreviewBtn')}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {urlInvalid ? (
                    <p className="mt-1 text-xs text-[var(--ph-danger)]">
                      {t('admin.driveUrlInvalidHint')}
                    </p>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`drive-note-fr-${year}`}
                      className="block text-xs font-medium text-[var(--ph-text-muted)] mb-1"
                    >
                      {t('admin.driveNoteFrLabel')}
                    </label>
                    <Input
                      id={`drive-note-fr-${year}`}
                      value={draft.noteFr}
                      onChange={(e) => updateDraft(year, { noteFr: e.target.value })}
                      placeholder={t('admin.driveNotePlaceholderFr')}
                      maxLength={240}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`drive-note-ar-${year}`}
                      className="block text-xs font-medium text-[var(--ph-text-muted)] mb-1"
                    >
                      {t('admin.driveNoteArLabel')}
                    </label>
                    <Input
                      id={`drive-note-ar-${year}`}
                      dir="rtl"
                      value={draft.noteAr}
                      onChange={(e) => updateDraft(year, { noteAr: e.target.value })}
                      placeholder={t('admin.driveNotePlaceholderAr')}
                      maxLength={240}
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--ph-border)]">
                <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                  <span>
                    {t('admin.driveLastTested')}:{' '}
                    <strong className="text-[var(--ph-text)]">
                      {formatDiagnosticLabel(item.lastTestStatus)}
                    </strong>
                    {item.lastTestHttpStatus ? (
                      <span className="font-mono-tabular"> · HTTP {item.lastTestHttpStatus}</span>
                    ) : null}
                  </span>
                  {item.lastTestedAt ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{item.lastTestedAt.slice(0, 16).replace('T', ' ')} UTC</span>
                    </>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!previewHref || testingYear === year}
                    onClick={() => void handleTestYear(year)}
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${testingYear === year ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {testingYear === year
                        ? t('admin.driveTestingBtn')
                        : t('admin.driveTestBtn')}
                    </span>
                  </Button>

                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={savingYear === year || urlInvalid || !isDirty}
                    onClick={() => void handleSaveYear(year)}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{t('admin.driveSaveBtn')}</span>
                  </Button>
                </div>
              </div>

              {feedback ? (
                <div
                  role={feedback.type === 'error' ? 'alert' : 'status'}
                  className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                    feedback.type === 'error'
                      ? 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                      : feedback.type === 'success'
                        ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]'
                        : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text)]'
                  }`}
                >
                  {feedback.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : feedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <Info className="w-4 h-4 shrink-0 mt-0.5 text-[var(--ph-primary)]" />
                  )}
                  <span>{feedback.message}</span>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
