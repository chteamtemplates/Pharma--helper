import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Flag, Search } from 'lucide-react';
import { Button } from './ui/button';
import { Input, SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type ReportEntityType,
  type ReportsListResponse,
  type ReportStatus,
  type StaffReportItem,
} from '../lib/api';

interface AdminReportsPanelProps {
  onDataChanged: () => void;
}

export function AdminReportsPanel({ onDataChanged }: AdminReportsPanelProps) {
  const { locale, t } = useI18n();
  const [data, setData] = useState<ReportsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<'all' | ReportEntityType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ReportStatus>('all');
  const [searchQ, setSearchQ] = useState('');

  // Local per-report draft edits keyed by report.id
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        status: ReportStatus;
        handledBy: string;
        resolutionNote: string;
        flagQuestion: boolean;
      }
    >
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (typeFilter !== 'all') params.set('entityType', typeFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (searchQ.trim()) params.set('q', searchQ.trim());

      const res = await apiFetch<ReportsListResponse>(`/api/staff/reports?${params.toString()}`);
      setData(res);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const r of res.reports) {
          next[r.id] = {
            status: r.status,
            handledBy: r.handledBy ?? '',
            resolutionNote: r.resolutionNote ?? '',
            flagQuestion: false,
          };
        }
        return next;
      });
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load reports');
    } finally {
      setLoading(false);
    }
  }, [typeFilter, statusFilter, searchQ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadReports();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadReports]);

  function getStatusLabel(status: ReportStatus): string {
    switch (status) {
      case 'open':
        return t('admin.reportsStatusOpen');
      case 'in_review':
        return t('admin.reportsStatusInReview');
      case 'resolved':
        return t('admin.reportsStatusResolved');
      case 'dismissed':
        return t('admin.reportsStatusDismissed');
    }
  }

  function getStatusColor(status: ReportStatus): string {
    switch (status) {
      case 'open':
        return 'text-[var(--ph-danger)]';
      case 'in_review':
        return 'text-[var(--ph-accent)]';
      case 'resolved':
        return 'text-[var(--ph-success)]';
      case 'dismissed':
        return 'text-[var(--ph-text-muted)]';
    }
  }

  function renderTargetSummary(r: StaffReportItem): string {
    const p = r.targetPreview;
    if (!p) return r.entityId;
    if (r.entityType === 'question') {
      const code = typeof p.moduleCode === 'string' ? p.moduleCode : '';
      const stem = typeof p.stem === 'string' ? p.stem : '';
      return `${code ? `[${code}] ` : ''}${stem}`;
    }
    if (r.entityType === 'document') {
      return typeof p.title === 'string' ? p.title : r.entityId;
    }
    const title =
      locale === 'ar'
        ? (typeof p.titleAr === 'string' ? p.titleAr : '')
        : (typeof p.titleFr === 'string' ? p.titleFr : '');
    return title || r.entityId;
  }

  async function handleSaveDecision(report: StaffReportItem) {
    const draft = drafts[report.id];
    if (!draft) return;
    setSavingId(report.id);
    setErrorMsg(null);
    try {
      await apiFetch(`/api/staff/reports/${report.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: draft.status,
          handledBy: draft.handledBy ? draft.handledBy : null,
          resolutionNote: draft.resolutionNote,
          ...(report.entityType === 'question' && draft.flagQuestion
            ? { flagQuestion: true }
            : {}),
        }),
      });
      await loadReports();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to update report');
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">{t('admin.reportsTitle')}</h2>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.reportsDesc')}</p>
        </div>
        {data ? (
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono-tabular">
            <span className="text-[var(--ph-danger)] font-semibold">
              {t('admin.reportsStatusOpen')}: {data.counts.open}
            </span>
            <span className="text-[var(--ph-accent)] font-semibold">
              {t('admin.reportsStatusInReview')}: {data.counts.in_review}
            </span>
            <span className="text-[var(--ph-success)] font-semibold">
              {t('admin.reportsStatusResolved')}: {data.counts.resolved}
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

      {/* Filter bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <Input
              aria-label={t('admin.reportsSearchPlaceholder')}
              placeholder={t('admin.reportsSearchPlaceholder')}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="ps-9"
            />
          </div>

          <SelectField
            aria-label={t('admin.reportsFilterTypeAll')}
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | ReportEntityType)}
          >
            <option value="all">{t('admin.reportsFilterTypeAll')}</option>
            <option value="question">{t('admin.reportsTypeQuestion')}</option>
            <option value="document">{t('admin.reportsTypeDocument')}</option>
            <option value="chapter">{t('admin.reportsTypeChapter')}</option>
          </SelectField>

          <SelectField
            aria-label={t('admin.reportsStatusAll')}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | ReportStatus)}
          >
            <option value="all">{t('admin.reportsStatusAll')}</option>
            <option value="open">{t('admin.reportsStatusOpen')}</option>
            <option value="in_review">{t('admin.reportsStatusInReview')}</option>
            <option value="resolved">{t('admin.reportsStatusResolved')}</option>
            <option value="dismissed">{t('admin.reportsStatusDismissed')}</option>
          </SelectField>
        </div>
      </div>

      {loading && !data ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
          {t('common.loading')}
        </div>
      ) : !data || data.reports.length === 0 ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
          {t('admin.reportsEmpty')}
        </div>
      ) : (
        <div className="space-y-4">
          {data.reports.map((report) => {
            const draft = drafts[report.id] ?? {
              status: report.status,
              handledBy: report.handledBy ?? '',
              resolutionNote: report.resolutionNote ?? '',
              flagQuestion: false,
            };

            return (
              <article
                key={report.id}
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[var(--ph-border)] pb-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono-tabular font-semibold text-[var(--ph-primary)] uppercase">
                        {report.entityType}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-semibold ${getStatusColor(report.status)}`}>
                        {getStatusLabel(report.status)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular text-[var(--ph-text-subtle)]">
                        {new Date(report.createdAt).toLocaleString(
                          locale === 'ar' ? 'ar-DZ' : 'fr-FR'
                        )}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold">{report.reason}</h3>
                    {report.details ? (
                      <p className="text-xs text-[var(--ph-text-muted)] whitespace-pre-wrap">
                        {report.details}
                      </p>
                    ) : null}
                  </div>

                  <div className="text-xs text-[var(--ph-text-muted)] shrink-0">
                    {t('admin.reportsReporterLabel')}:{' '}
                    <span className="font-mono-tabular font-medium text-[var(--ph-text)]">
                      {report.reporter ? `@${report.reporter.username}` : '—'}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-xs space-y-1">
                  <p className="font-mono-tabular text-[var(--ph-text-subtle)]">{report.entityId}</p>
                  <p className="text-[var(--ph-text)] line-clamp-2">{renderTargetSummary(report)}</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`rep-status-${report.id}`}
                      className="block text-xs font-medium mb-1"
                    >
                      {t('admin.colStatus')}
                    </label>
                    <SelectField
                      id={`rep-status-${report.id}`}
                      value={draft.status}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [report.id]: {
                            ...draft,
                            status: e.target.value as ReportStatus,
                          },
                        }))
                      }
                    >
                      <option value="open">{t('admin.reportsStatusOpen')}</option>
                      <option value="in_review">{t('admin.reportsStatusInReview')}</option>
                      <option value="resolved">{t('admin.reportsStatusResolved')}</option>
                      <option value="dismissed">{t('admin.reportsStatusDismissed')}</option>
                    </SelectField>
                  </div>

                  <div>
                    <label
                      htmlFor={`rep-handler-${report.id}`}
                      className="block text-xs font-medium mb-1"
                    >
                      {t('admin.reportsAssignee')}
                    </label>
                    <SelectField
                      id={`rep-handler-${report.id}`}
                      value={draft.handledBy}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [report.id]: {
                            ...draft,
                            handledBy: e.target.value,
                          },
                        }))
                      }
                    >
                      <option value="">{t('admin.reportsUnassigned')}</option>
                      {data.staffAssignees.map((staff) => (
                        <option key={staff.id} value={staff.id}>
                          @{staff.username} ({staff.role})
                        </option>
                      ))}
                    </SelectField>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`rep-note-${report.id}`}
                    className="block text-xs font-medium mb-1"
                  >
                    {t('admin.reportsResolutionNote')}
                  </label>
                  <TextArea
                    id={`rep-note-${report.id}`}
                    rows={2}
                    value={draft.resolutionNote}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [report.id]: {
                          ...draft,
                          resolutionNote: e.target.value,
                        },
                      }))
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  {report.entityType === 'question' ? (
                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.flagQuestion}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [report.id]: {
                              ...draft,
                              flagQuestion: e.target.checked,
                            },
                          }))
                        }
                        className="rounded border-[var(--ph-border-strong)]"
                      />
                      <Flag className="w-3.5 h-3.5 text-[var(--ph-accent)]" />
                      <span>{t('admin.reportsFlagQuestionCheck')}</span>
                    </label>
                  ) : (
                    <span />
                  )}

                  <Button
                    size="sm"
                    disabled={savingId === report.id}
                    onClick={() => handleSaveDecision(report)}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t('admin.reportsUpdateBtn')}</span>
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
