import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileJson, Search } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type AuditLogSearchEntry,
  type AuditLogSearchResult,
} from '../lib/api';

const PAGE_SIZE = 30;

export function AdminAuditLogPanel() {
  const { dir, t } = useI18n();
  const PrevIcon = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const NextIcon = dir === 'rtl' ? ChevronLeft : ChevronRight;

  const [result, setResult] = useState<AuditLogSearchResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [searchQ, setSearchQ] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [targetFilter, setTargetFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [offset, setOffset] = useState(0);

  const [inspectedLog, setInspectedLog] = useState<AuditLogSearchEntry | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set('q', searchQ.trim());
      if (actionFilter) params.set('action', actionFilter);
      if (targetFilter) params.set('targetType', targetFilter);
      if (actorFilter) params.set('actorUserId', actorFilter);
      if (fromDate) params.set('from', `${fromDate}T00:00:00.000Z`);
      if (toDate) params.set('to', `${toDate}T23:59:59.999Z`);
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(offset));

      const res = await apiFetch<AuditLogSearchResult>(
        `/api/admin/audit-logs?${params.toString()}`
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  }, [searchQ, actionFilter, targetFilter, actorFilter, fromDate, toDate, offset]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadLogs]);

  const totalCount = result?.totalCount ?? 0;
  const shownCount = result?.logs.length ?? 0;

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
        <h2 className="text-sm font-semibold">{t('admin.auditTitle')}</h2>
        <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.auditDesc')}</p>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Filter Bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <Input
              aria-label={t('admin.auditSearchPlaceholder')}
              placeholder={t('admin.auditSearchPlaceholder')}
              value={searchQ}
              onChange={(e) => {
                setOffset(0);
                setSearchQ(e.target.value);
              }}
              className="ps-9"
            />
          </div>

          <SelectField
            aria-label={t('admin.auditAllActions')}
            value={actionFilter}
            onChange={(e) => {
              setOffset(0);
              setActionFilter(e.target.value);
            }}
          >
            <option value="">{t('admin.auditAllActions')}</option>
            {(result?.facets.actions ?? []).map((act) => (
              <option key={act} value={act}>
                {act}
              </option>
            ))}
          </SelectField>

          <SelectField
            aria-label={t('admin.auditAllTargets')}
            value={targetFilter}
            onChange={(e) => {
              setOffset(0);
              setTargetFilter(e.target.value);
            }}
          >
            <option value="">{t('admin.auditAllTargets')}</option>
            {(result?.facets.targetTypes ?? []).map((tgt) => (
              <option key={tgt} value={tgt}>
                {tgt}
              </option>
            ))}
          </SelectField>

          <SelectField
            aria-label={t('admin.auditAllActors')}
            value={actorFilter}
            onChange={(e) => {
              setOffset(0);
              setActorFilter(e.target.value);
            }}
          >
            <option value="">{t('admin.auditAllActors')}</option>
            {(result?.facets.actors ?? []).map((actor) => (
              <option key={actor.id} value={actor.id}>
                @{actor.username} ({actor.role})
              </option>
            ))}
          </SelectField>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5">
              <span className="text-[var(--ph-text-muted)]">{t('admin.auditFromDate')}</span>
              <Input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setOffset(0);
                  setFromDate(e.target.value);
                }}
                className="w-auto py-1"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="text-[var(--ph-text-muted)]">{t('admin.auditToDate')}</span>
              <Input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setOffset(0);
                  setToDate(e.target.value);
                }}
                className="w-auto py-1"
              />
            </label>
          </div>

          <span className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
            {loading
              ? t('common.loading')
              : t('admin.auditCountLabel', { shown: shownCount, total: totalCount })}
          </span>
        </div>
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-x-auto">
        <table className="w-full text-xs text-start border-collapse">
          <thead>
            <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colTimestamp')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.auditActorCol')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colAction')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colTarget')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colMetadata')}</th>
            </tr>
          </thead>
          <tbody>
            {(result?.logs ?? []).map((log) => (
              <tr
                key={log.id}
                className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/40"
              >
                <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                  {log.createdAt}
                </td>
                <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                  {log.actorUsername ? `@${log.actorUsername}` : 'system'}
                </td>
                <td className="py-2.5 px-4 font-mono-tabular text-[var(--ph-primary)]">
                  {log.action}
                </td>
                <td className="py-2.5 px-4 font-mono-tabular">
                  {log.targetType}
                  {log.targetId ? `:${log.targetId}` : ''}
                </td>
                <td className="py-2.5 px-4">
                  <div className="flex items-center justify-between gap-2 max-w-md">
                    <span className="font-mono-tabular text-[var(--ph-text-muted)] truncate">
                      {log.metadataJson}
                    </span>
                    <button
                      type="button"
                      onClick={() => setInspectedLog(log)}
                      className="inline-flex items-center gap-1 text-[var(--ph-primary)] hover:underline shrink-0 cursor-pointer"
                    >
                      <FileJson className="w-3.5 h-3.5" />
                      <span>{t('admin.auditInspectMeta')}</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <div className="md:hidden space-y-3">
        {(result?.logs ?? []).map((log) => (
          <div
            key={log.id}
            className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2 font-mono-tabular">
              <span className="font-semibold text-[var(--ph-primary)]">{log.action}</span>
              <span className="text-[var(--ph-text-subtle)]">{log.createdAt.slice(0, 19)}</span>
            </div>
            <p className="font-mono-tabular text-[var(--ph-text-muted)]">
              {log.actorUsername ? `@${log.actorUsername}` : 'system'} → {log.targetType}
              {log.targetId ? `:${log.targetId}` : ''}
            </p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="font-mono-tabular text-[var(--ph-text-subtle)] truncate">
                {log.metadataJson}
              </span>
              <Button variant="outline" size="sm" onClick={() => setInspectedLog(log)}>
                {t('admin.auditInspectMeta')}
              </Button>
            </div>
          </div>
        ))}
      </div>

      {/* Pagination */}
      {totalCount > PAGE_SIZE ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={offset === 0 || loading}
            onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
            aria-label="Previous audit page"
          >
            <PrevIcon className="w-4 h-4" />
          </Button>
          <span className="text-xs font-mono-tabular">
            {offset + 1}–{Math.min(totalCount, offset + PAGE_SIZE)} / {totalCount}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={offset + PAGE_SIZE >= totalCount || loading}
            onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
            aria-label="Next audit page"
          >
            <NextIcon className="w-4 h-4" />
          </Button>
        </div>
      ) : null}

      {/* Metadata Detail Dialog */}
      <Dialog
        open={Boolean(inspectedLog)}
        onOpenChange={(open) => {
          if (!open) setInspectedLog(null);
        }}
      >
        <DialogContent title={t('admin.auditMetaModalTitle')}>
          {inspectedLog ? (
            <div className="space-y-3 text-xs">
              <div className="font-mono-tabular space-y-1">
                <p className="font-semibold text-[var(--ph-primary)]">{inspectedLog.action}</p>
                <p className="text-[var(--ph-text-muted)]">
                  {inspectedLog.createdAt} ·{' '}
                  {inspectedLog.actorUsername ? `@${inspectedLog.actorUsername}` : 'system'}
                </p>
              </div>
              <pre
                dir="ltr"
                className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 overflow-x-auto font-mono-tabular text-xs leading-relaxed"
              >
                {JSON.stringify(inspectedLog.metadata, null, 2)}
              </pre>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
