import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type AdminSubscriptionRequestItem,
  type AdminUserPlanItem,
} from '../lib/api';

type StatusFilter = 'pending' | 'approved' | 'rejected' | 'all';

const DURATION_PRESETS: Array<{ value: string; days: number | null; key: string }> = [
  { value: '30', days: 30, key: 'adminPro.duration30' },
  { value: '90', days: 90, key: 'adminPro.duration90' },
  { value: '180', days: 180, key: 'adminPro.duration180' },
  { value: '365', days: 365, key: 'adminPro.duration365' },
  { value: 'permanent', days: null, key: 'adminPro.durationPermanent' },
];

export function AdminSubscriptionsPanel({
  onDataChanged,
}: {
  onDataChanged?: () => void;
}) {
  const { locale, t } = useI18n();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
  const [requests, setRequests] = useState<AdminSubscriptionRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [selectedDurationById, setSelectedDurationById] = useState<Record<string, string>>({});
  const [adminNoteById, setAdminNoteById] = useState<Record<string, string>>({});

  // Manual user override state
  const [userSearch, setUserSearch] = useState('');
  const [usersList, setUsersList] = useState<AdminUserPlanItem[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [userDurationById, setUserDurationById] = useState<Record<string, string>>({});
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ requests: AdminSubscriptionRequestItem[] }>(
        `/api/admin/subscription/requests?status=${encodeURIComponent(statusFilter)}`
      );
      setRequests(res.requests ?? []);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('adminPro.errLoad'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, t]);

  const loadUsers = useCallback(
    async (query: string) => {
      setLoadingUsers(true);
      try {
        const res = await apiFetch<{ users: AdminUserPlanItem[] }>(
          `/api/admin/subscription/users?search=${encodeURIComponent(query.trim())}`
        );
        setUsersList(res.users ?? []);
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : t('adminPro.errLoad'));
      } finally {
        setLoadingUsers(false);
      }
    },
    [t]
  );

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  useEffect(() => {
    void loadUsers('');
  }, [loadUsers]);

  function formatDate(iso: string | null): string {
    if (!iso) return t('adminPro.permanentLabel');
    try {
      return new Date(iso).toLocaleDateString(
        locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-FR' : 'en-US',
        { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Africa/Algiers' }
      );
    } catch {
      return iso;
    }
  }

  function resolveDurationDays(raw: string | undefined): number | null {
    if (!raw || raw === '90') return 90;
    if (raw === 'permanent') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : 90;
  }

  async function handleApprove(reqItem: AdminSubscriptionRequestItem) {
    setActingId(reqItem.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const durationKey = selectedDurationById[reqItem.id] ?? '90';
      const durationDays = resolveDurationDays(durationKey);
      const adminNote = adminNoteById[reqItem.id]?.trim() || null;

      const res = await apiFetch<{ emailSent: boolean }>(
        `/api/admin/subscription/requests/${encodeURIComponent(reqItem.id)}/approve`,
        {
          method: 'POST',
          body: JSON.stringify({ durationDays, adminNote }),
        }
      );

      setNoticeMsg(
        res.emailSent
          ? t('adminPro.msgApprovedWithEmail').replace('{ref}', reqItem.referenceCode)
          : t('adminPro.msgApproved').replace('{ref}', reqItem.referenceCode)
      );
      await loadRequests();
      await loadUsers(userSearch);
      onDataChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('adminPro.errAction'));
    } finally {
      setActingId(null);
    }
  }

  async function handleReject(reqItem: AdminSubscriptionRequestItem) {
    setActingId(reqItem.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const adminNote = adminNoteById[reqItem.id]?.trim() || null;
      await apiFetch(
        `/api/admin/subscription/requests/${encodeURIComponent(reqItem.id)}/reject`,
        {
          method: 'POST',
          body: JSON.stringify({ adminNote }),
        }
      );
      setNoticeMsg(t('adminPro.msgRejected').replace('{ref}', reqItem.referenceCode));
      await loadRequests();
      onDataChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('adminPro.errAction'));
    } finally {
      setActingId(null);
    }
  }

  async function handleDirectPlanUpdate(target: AdminUserPlanItem, planTier: 'free' | 'pro') {
    setUpdatingUserId(target.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const durationDays =
        planTier === 'pro' ? resolveDurationDays(userDurationById[target.id] ?? '90') : null;
      await apiFetch(`/api/admin/users/${encodeURIComponent(target.id)}/plan`, {
        method: 'POST',
        body: JSON.stringify({ planTier, durationDays }),
      });
      setNoticeMsg(
        t('adminPro.msgUserUpdated')
          .replace('{user}', target.username)
          .replace('{plan}', planTier === 'pro' ? 'Pro' : 'Free')
      );
      await loadUsers(userSearch);
      onDataChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('adminPro.errAction'));
    } finally {
      setUpdatingUserId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Crown className="h-4 w-4 text-amber-500" />
            <span>{t('adminPro.title')}</span>
          </h2>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('adminPro.subtitle')}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void loadRequests();
            void loadUsers(userSearch);
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{t('adminPro.refreshBtn')}</span>
        </Button>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-xs text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {noticeMsg ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300"
        >
          {noticeMsg}
        </div>
      ) : null}

      {/* Requests Filter & List */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">{t('adminPro.requestsHeading')}</h3>
          <div className="inline-flex rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
            {(
              [
                { id: 'pending' as const, label: t('adminPro.filterPending') },
                { id: 'approved' as const, label: t('adminPro.filterApproved') },
                { id: 'rejected' as const, label: t('adminPro.filterRejected') },
                { id: 'all' as const, label: t('adminPro.filterAll') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`rounded-[var(--ph-radius-badge)] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  statusFilter === opt.id
                    ? 'bg-[var(--ph-primary)] text-white'
                    : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--ph-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('common.loading')}</span>
          </div>
        ) : requests.length === 0 ? (
          <p className="py-8 text-center text-xs text-[var(--ph-text-subtle)]">
            {t('adminPro.emptyRequests')}
          </p>
        ) : (
          <div className="space-y-3">
            {requests.map((reqItem) => {
              const isPending = reqItem.status === 'pending';
              const isBusy = actingId === reqItem.id;
              return (
                <article
                  key={reqItem.id}
                  className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          dir="ltr"
                          className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-[var(--ph-surface)] border border-[var(--ph-border)] text-[var(--ph-text)]"
                        >
                          {reqItem.referenceCode}
                        </span>
                        <span className="text-sm font-semibold text-[var(--ph-text)]">
                          {reqItem.fullName}
                        </span>
                        <span dir="ltr" className="text-xs text-[var(--ph-text-subtle)]">
                          @{reqItem.username}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold border ${
                            reqItem.status === 'approved'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : reqItem.status === 'rejected'
                                ? 'border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {reqItem.status === 'approved'
                            ? t('adminPro.statusApproved')
                            : reqItem.status === 'rejected'
                              ? t('adminPro.statusRejected')
                              : t('adminPro.statusPending')}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ph-text-muted)]">
                        {reqItem.email ? (
                          <span dir="ltr">{reqItem.email}</span>
                        ) : null}
                        <span>
                          {reqItem.contactChannel.toUpperCase()}:{' '}
                          <strong dir="ltr" className="text-[var(--ph-text)]">
                            {reqItem.contactHandle}
                          </strong>
                        </span>
                        {reqItem.requestedDuration ? (
                          <span>
                            {t('adminPro.requestedDurationLabel')}:{' '}
                            <strong>{reqItem.requestedDuration}</strong>
                          </span>
                        ) : null}
                        <span>{formatDate(reqItem.createdAt)}</span>
                      </div>

                      {reqItem.message ? (
                        <p className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-xs text-[var(--ph-text-muted)]">
                          {reqItem.message}
                        </p>
                      ) : null}
                      {reqItem.adminNote ? (
                        <p className="text-[11px] text-[var(--ph-text-subtle)]">
                          {t('adminPro.adminNoteLabel')}: {reqItem.adminNote}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {isPending ? (
                    <div className="border-t border-[var(--ph-border)] pt-3 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-medium mb-1 text-[var(--ph-text-subtle)]">
                          {t('adminPro.durationSelectLabel')}
                        </label>
                        <SelectField
                          value={selectedDurationById[reqItem.id] ?? '90'}
                          onChange={(e) =>
                            setSelectedDurationById((prev) => ({
                              ...prev,
                              [reqItem.id]: e.target.value,
                            }))
                          }
                        >
                          {DURATION_PRESETS.map((p) => (
                            <option key={p.value} value={p.value}>
                              {t(p.key)}
                            </option>
                          ))}
                        </SelectField>
                      </div>
                      <div className="md:col-span-5">
                        <label className="block text-[11px] font-medium mb-1 text-[var(--ph-text-subtle)]">
                          {t('adminPro.adminNoteLabel')}
                        </label>
                        <Input
                          type="text"
                          value={adminNoteById[reqItem.id] ?? ''}
                          onChange={(e) =>
                            setAdminNoteById((prev) => ({
                              ...prev,
                              [reqItem.id]: e.target.value,
                            }))
                          }
                          placeholder={t('adminPro.adminNotePlaceholder')}
                        />
                      </div>
                      <div className="md:col-span-4 flex flex-wrap items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleReject(reqItem)}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>{t('adminPro.rejectBtn')}</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleApprove(reqItem)}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          <span>{t('adminPro.approveBtn')}</span>
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Direct manual plan override */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold">{t('adminPro.manualHeading')}</h3>
            <p className="text-xs text-[var(--ph-text-muted)]">{t('adminPro.manualSubtitle')}</p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadUsers(userSearch);
            }}
            className="flex items-center gap-2"
          >
            <Input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder={t('adminPro.searchPlaceholder')}
              className="w-56"
            />
            <Button type="submit" variant="outline" size="sm">
              <Search className="h-3.5 w-3.5" />
              <span>{t('adminPro.searchBtn')}</span>
            </Button>
          </form>
        </div>

        {loadingUsers ? (
          <div className="py-6 flex items-center justify-center gap-2 text-xs text-[var(--ph-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('common.loading')}</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start border-collapse">
              <thead>
                <tr className="border-b border-[var(--ph-border)] text-[var(--ph-text-subtle)]">
                  <th className="py-2 pe-3 text-start font-medium">{t('adminPro.colUser')}</th>
                  <th className="py-2 px-3 text-start font-medium">{t('adminPro.colPlan')}</th>
                  <th className="py-2 px-3 text-start font-medium">{t('adminPro.colExpiry')}</th>
                  <th className="py-2 ps-3 text-end font-medium">{t('adminPro.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ph-border)]">
                {usersList.map((u) => {
                  const busy = updatingUserId === u.id;
                  return (
                    <tr key={u.id}>
                      <td className="py-2.5 pe-3">
                        <p className="font-medium text-[var(--ph-text)]">{u.fullName}</p>
                        <p dir="ltr" className="text-[11px] text-[var(--ph-text-subtle)]">
                          @{u.username}
                          {u.email ? ` · ${u.email}` : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                            u.isPro
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                              : 'border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]'
                          }`}
                        >
                          {u.isPro ? 'Pro' : 'Free'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--ph-text-muted)]">
                        {u.isPro ? formatDate(u.proExpiresAt) : '—'}
                      </td>
                      <td className="py-2.5 ps-3">
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <select
                            value={userDurationById[u.id] ?? '90'}
                            onChange={(e) =>
                              setUserDurationById((prev) => ({
                                ...prev,
                                [u.id]: e.target.value,
                              }))
                            }
                            className="h-8 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-2 text-xs text-[var(--ph-text)]"
                          >
                            {DURATION_PRESETS.map((p) => (
                              <option key={p.value} value={p.value}>
                                {t(p.key)}
                              </option>
                            ))}
                          </select>
                          {u.isPro ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void handleDirectPlanUpdate(u, 'pro')}
                              >
                                {t('adminPro.updateProBtn')}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="danger"
                                disabled={busy}
                                onClick={() => void handleDirectPlanUpdate(u, 'free')}
                              >
                                {t('adminPro.setFreeBtn')}
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleDirectPlanUpdate(u, 'pro')}
                            >
                              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                              <span>{t('adminPro.activateProBtn')}</span>
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
