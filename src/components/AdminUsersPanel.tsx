import React, { useCallback, useEffect, useState } from 'react';
import { Eye, KeyRound, Search, ShieldAlert, UserCheck, UserX } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type AdminUserActivityItem,
  type AdminUserDetail,
  type ApiUser,
  type UserRole,
} from '../lib/api';

interface AdminUsersPanelProps {
  currentUser: ApiUser;
  onDataChanged: () => void;
}

export function AdminUsersPanel({ currentUser, onDataChanged }: AdminUsersPanelProps) {
  const { locale, t } = useI18n();
  const [usersList, setUsersList] = useState<AdminUserActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');

  // Detail modal
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState<AdminUserDetail | null>(null);

  // Confirmation modal (deactivate or revoke sessions)
  const [confirmAction, setConfirmAction] = useState<{
    type: 'deactivate' | 'revoke';
    user: AdminUserActivityItem;
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set('q', searchQ.trim());
      if (roleFilter !== 'all') params.set('role', roleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (yearFilter !== 'all') params.set('studyYear', yearFilter);
      const res = await apiFetch<{ users: AdminUserActivityItem[] }>(
        `/api/admin/users?${params.toString()}`
      );
      setUsersList(res.users);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, [searchQ, roleFilter, statusFilter, yearFilter]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void loadUsers();
    }, 150);
    return () => window.clearTimeout(handle);
  }, [loadUsers]);

  async function handleAssignRole(targetUserId: string, nextRole: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/users/${targetUserId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Role update failed');
    }
  }

  async function handleTogglePlan(u: AdminUserActivityItem) {
    setErrorMsg(null);
    setNoticeMsg(null);
    const nextPlan = u.plan === 'pro' ? 'free' : 'pro';
    try {
      await apiFetch(`/api/admin/users/${u.id}/plan`, {
        method: 'PATCH',
        body: JSON.stringify({ plan: nextPlan }),
      });
      setNoticeMsg(
        nextPlan === 'pro'
          ? `Plan Pro activé pour @${u.username}.`
          : `Plan Pro désactivé pour @${u.username}.`
      );
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Plan update failed');
    }
  }

  async function handleActivateUser(u: AdminUserActivityItem) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/users/${u.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: true }),
      });
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Status update failed');
    }
  }

  async function handleConfirmSecurityAction(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmAction) return;
    setActionBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (confirmAction.type === 'deactivate') {
        const res = await apiFetch<{ sessionsRevoked: number }>(
          `/api/admin/users/${confirmAction.user.id}/status`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              isActive: false,
              ...(actionReason.trim() ? { reason: actionReason.trim() } : {}),
            }),
          }
        );
        setNoticeMsg(
          t('admin.sessionsRevokedNotice', {
            count: res.sessionsRevoked,
            username: confirmAction.user.username,
          })
        );
      } else {
        const res = await apiFetch<{ sessionsRevoked: number }>(
          `/api/admin/users/${confirmAction.user.id}/revoke-sessions`,
          {
            method: 'POST',
            body: JSON.stringify({
              ...(actionReason.trim() ? { reason: actionReason.trim() } : {}),
            }),
          }
        );
        setNoticeMsg(
          t('admin.sessionsRevokedNotice', {
            count: res.sessionsRevoked,
            username: confirmAction.user.username,
          })
        );
      }
      setConfirmAction(null);
      setActionReason('');
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Action failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function openUserDetail(userId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setSelectedDetail(null);
    try {
      const detail = await apiFetch<AdminUserDetail>(`/api/admin/users/${userId}`);
      setSelectedDetail(detail);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load user details');
      setDetailOpen(false);
    } finally {
      setDetailLoading(false);
    }
  }

  const activeAdminsCount = usersList.filter((u) => u.role === 'admin' && u.isActive).length;

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-2">
        <h2 className="text-sm font-semibold">{t('admin.rbacTitle')}</h2>
        <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.rbacDesc')}</p>
        <p className="text-xs text-[var(--ph-text-subtle)] flex items-center gap-1.5">
          <ShieldAlert className="w-3.5 h-3.5 text-[var(--ph-accent)] shrink-0" />
          <span>{t('admin.lastAdminHint')}</span>
        </p>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {noticeMsg ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] px-4 py-3 text-sm text-[var(--ph-success)]"
        >
          {noticeMsg}
        </div>
      ) : null}

      {/* Filter Bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <Input
              aria-label={t('admin.usersSearchPlaceholder')}
              placeholder={t('admin.usersSearchPlaceholder')}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="ps-9"
            />
          </div>

          <SelectField
            aria-label={t('admin.usersFilterRole')}
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
          >
            <option value="all">{t('admin.usersFilterRole')}</option>
            <option value="student">{t('admin.roleStudent')}</option>
            <option value="moderator">{t('admin.roleModerator')}</option>
            <option value="admin">{t('admin.roleAdmin')}</option>
          </SelectField>

          <SelectField
            aria-label={t('admin.usersFilterStatus')}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
          >
            <option value="all">{t('admin.usersFilterStatus')}</option>
            <option value="active">{t('admin.usersStatusActive')}</option>
            <option value="inactive">{t('admin.usersStatusInactive')}</option>
          </SelectField>

          <SelectField
            aria-label={t('admin.usersFilterYear')}
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
          >
            <option value="all">{t('admin.usersFilterYear')}</option>
            {[1, 2, 3, 4, 5, 6].map((y) => (
              <option key={y} value={String(y)}>
                {t('common.year')} {y}
              </option>
            ))}
          </SelectField>
        </div>

        <div className="mt-3 flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
          <span className="font-mono-tabular">
            {t('admin.usersCountLabel', { count: usersList.length })}
          </span>
          {loading ? <span>{t('common.loading')}</span> : null}
        </div>
      </div>

      {/* Mobile stacked cards */}
      <div className="md:hidden space-y-3">
        {usersList.map((u) => {
          const isSelf = u.id === currentUser.id;
          const isProtectedLastAdmin =
            u.role === 'admin' && u.isActive && activeAdminsCount <= 1;
          return (
            <div
              key={u.id}
              className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-mono-tabular font-semibold text-sm">@{u.username}</p>
                  <p className="text-sm">{u.fullName}</p>
                  <p className="text-xs text-[var(--ph-text-muted)] tabular-nums">
                    {t('common.year')} {u.studyYear} ·{' '}
                    {u.isActive ? t('admin.usersStatusActive') : t('admin.usersStatusInactive')}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openUserDetail(u.id)}
                  aria-label={`${t('admin.inspectUser')} ${u.username}`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>{t('admin.inspectUser')}</span>
                </Button>
              </div>

              <div className="text-xs text-[var(--ph-text-muted)] font-mono-tabular flex flex-wrap gap-3">
                <span>
                  {u.plan === 'pro' ? 'Pro' : 'Free'} · IA:{' '}
                  {u.dailyAiUsed ?? 0}/{u.plan === 'pro' || u.role === 'admin' ? '∞' : u.dailyAiLimit ?? 3}
                </span>
                <span>{new Date(u.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-DZ' : 'fr-FR')}</span>
                <span>{u.attemptsCount} att.</span>
                <span>{u.flashcardsReviewedCount} FSRS</span>
                <span>{u.activeSessionsCount} sess.</span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--ph-border)]">
                <Button
                  variant={u.plan === 'pro' ? 'outline' : 'primary'}
                  size="sm"
                  onClick={() => handleTogglePlan(u)}
                >
                  <span>{u.plan === 'pro' ? 'Désactiver Pro' : 'Activer Pro'}</span>
                </Button>

                <SelectField
                  aria-label={`Role for ${u.username}`}
                  value={u.role}
                  disabled={isSelf || isProtectedLastAdmin}
                  onChange={(e) => handleAssignRole(u.id, e.target.value)}
                  className="max-w-[140px]"
                >
                  <option value="student">{t('admin.roleStudent')}</option>
                  <option value="moderator">{t('admin.roleModerator')}</option>
                  <option value="admin">{t('admin.roleAdmin')}</option>
                </SelectField>

                {u.isActive ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isSelf || isProtectedLastAdmin}
                    onClick={() => {
                      setActionReason('');
                      setConfirmAction({ type: 'deactivate', user: u });
                    }}
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>{t('admin.deactivateUser')}</span>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => handleActivateUser(u)}>
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>{t('admin.activateUser')}</span>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop table */}
      <div className="hidden md:block rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-x-auto">
        <table className="w-full text-sm text-start border-collapse">
          <thead>
            <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
              <th className="py-3 px-4 font-semibold text-start">{t('auth.username')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('auth.fullName')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('common.year')}</th>
              <th className="py-3 px-4 font-semibold text-start">Plan / IA</th>
              <th className="py-3 px-4 font-semibold text-start">Inscription</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colStatus')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colRole')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colActivity')}</th>
              <th className="py-3 px-4 font-semibold text-start">{t('admin.colActions')}</th>
            </tr>
          </thead>
          <tbody>
            {usersList.map((u) => {
              const isSelf = u.id === currentUser.id;
              const isProtectedLastAdmin =
                u.role === 'admin' && u.isActive && activeAdminsCount <= 1;

              return (
                <tr
                  key={u.id}
                  className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/50"
                >
                  <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                    @{u.username}
                  </td>
                  <td className="py-3 px-4">
                    <div>{u.fullName}</div>
                    {u.email ? (
                      <div className="text-xs text-[var(--ph-text-subtle)]">{u.email}</div>
                    ) : null}
                  </td>
                  <td className="py-3 px-4 font-mono-tabular">{u.studyYear}</td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex rounded px-2 py-0.5 text-[11px] font-semibold uppercase ${
                          u.plan === 'pro'
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                            : 'bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border border-[var(--ph-border)]'
                        }`}
                      >
                        {u.plan === 'pro' ? 'Pro' : 'Free'}
                      </span>
                      <span className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                        {u.dailyAiUsed ?? 0}/
                        {u.plan === 'pro' || u.role === 'admin' ? '∞' : u.dailyAiLimit ?? 3}
                      </span>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono-tabular text-[var(--ph-text-muted)] whitespace-nowrap">
                    {new Date(u.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-DZ' : 'fr-FR')}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span
                      className={`text-xs font-medium ${
                        u.isActive ? 'text-[var(--ph-success)]' : 'text-[var(--ph-danger)]'
                      }`}
                    >
                      {u.isActive ? t('admin.usersStatusActive') : t('admin.usersStatusInactive')}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <SelectField
                      aria-label={`Role for ${u.username}`}
                      value={u.role}
                      disabled={isSelf || isProtectedLastAdmin}
                      onChange={(e) => handleAssignRole(u.id, e.target.value)}
                      className="max-w-[150px]"
                    >
                      <option value="student">{t('admin.roleStudent')}</option>
                      <option value="moderator">{t('admin.roleModerator')}</option>
                      <option value="admin">{t('admin.roleAdmin')}</option>
                    </SelectField>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono-tabular text-[var(--ph-text-muted)] whitespace-nowrap">
                    {u.attemptsCount} / {u.flashcardsReviewedCount} / {u.activeSessionsCount}s
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant={u.plan === 'pro' ? 'outline' : 'primary'}
                        size="sm"
                        onClick={() => handleTogglePlan(u)}
                        aria-label={`${u.plan === 'pro' ? 'Désactiver Pro' : 'Activer Pro'} ${u.username}`}
                      >
                        <span>{u.plan === 'pro' ? 'Désactiver Pro' : 'Activer Pro'}</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openUserDetail(u.id)}
                        aria-label={`${t('admin.inspectUser')} ${u.username}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{t('admin.inspectUser')}</span>
                      </Button>

                      {u.isActive ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isSelf || isProtectedLastAdmin}
                          onClick={() => {
                            setActionReason('');
                            setConfirmAction({ type: 'deactivate', user: u });
                          }}
                          aria-label={`${t('admin.deactivateUser')} ${u.username}`}
                        >
                          <UserX className="w-3.5 h-3.5" />
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleActivateUser(u)}
                          aria-label={`${t('admin.activateUser')} ${u.username}`}
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                        </Button>
                      )}

                      <Button
                        variant="outline"
                        size="sm"
                        disabled={u.activeSessionsCount === 0}
                        onClick={() => {
                          setActionReason('');
                          setConfirmAction({ type: 'revoke', user: u });
                        }}
                        aria-label={`${t('admin.revokeSessions')} ${u.username}`}
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* User Detail Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent title={t('admin.userDetailTitle')}>
          {detailLoading || !selectedDetail ? (
            <p className="text-sm text-[var(--ph-text-muted)]">{t('common.loading')}</p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-1 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tabular font-semibold">
                    @{selectedDetail.user.username}
                  </span>
                  <span className="text-xs font-mono-tabular uppercase">
                    {selectedDetail.user.role}
                  </span>
                </div>
                <p>{selectedDetail.user.fullName}</p>
                <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                  {t('common.year')} {selectedDetail.user.studyYear} ·{' '}
                  {selectedDetail.user.isActive
                    ? t('admin.usersStatusActive')
                    : t('admin.usersStatusInactive')}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-[var(--ph-text-muted)]">{t('admin.userActivityAttempts')}</p>
                  <p className="mt-1 text-base font-bold font-mono-tabular">
                    {selectedDetail.activity.attemptsCount}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-[var(--ph-text-muted)]">{t('admin.userActivityReviews')}</p>
                  <p className="mt-1 text-base font-bold font-mono-tabular">
                    {selectedDetail.activity.flashcardsReviewedCount}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-[var(--ph-text-muted)]">{t('admin.userActivityReports')}</p>
                  <p className="mt-1 text-base font-bold font-mono-tabular">
                    {selectedDetail.activity.reportsSubmittedCount}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-[var(--ph-text-muted)]">{t('admin.userActivitySessions')}</p>
                  <p className="mt-1 text-base font-bold font-mono-tabular">
                    {selectedDetail.activity.activeSessionsCount}
                  </p>
                </div>
              </div>

              <div className="text-xs text-[var(--ph-text-muted)] space-y-1 font-mono-tabular">
                <p>
                  {t('admin.userActivityLastLogin')}:{' '}
                  {selectedDetail.activity.lastLoginAt
                    ? new Date(selectedDetail.activity.lastLoginAt).toLocaleString(
                        locale === 'ar' ? 'ar-DZ' : 'fr-FR'
                      )
                    : '—'}
                </p>
                <p>
                  {t('admin.userActivityLastSeen')}:{' '}
                  {selectedDetail.activity.lastSeenAt
                    ? new Date(selectedDetail.activity.lastSeenAt).toLocaleString(
                        locale === 'ar' ? 'ar-DZ' : 'fr-FR'
                      )
                    : '—'}
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold">{t('admin.userRecentAudit')}</h3>
                <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--ph-border)] divide-y divide-[var(--ph-border)]">
                  {selectedDetail.recentAuditLogs.length === 0 ? (
                    <p className="p-3 text-xs text-[var(--ph-text-muted)]">—</p>
                  ) : (
                    selectedDetail.recentAuditLogs.map((log) => (
                      <div key={log.id} className="p-2.5 text-xs space-y-0.5">
                        <div className="flex items-center justify-between gap-2 font-mono-tabular">
                          <span className="text-[var(--ph-primary)] font-medium">
                            {log.action}
                          </span>
                          <span className="text-[var(--ph-text-subtle)]">{log.createdAt}</span>
                        </div>
                        <p className="font-mono-tabular text-[var(--ph-text-muted)] break-all">
                          {log.metadataJson}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Deactivate / Revoke Sessions Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmAction)}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
      >
        <DialogContent
          title={
            confirmAction?.type === 'deactivate'
              ? t('admin.confirmDeactivateTitle')
              : t('admin.confirmRevokeTitle')
          }
        >
          {confirmAction ? (
            <form onSubmit={handleConfirmSecurityAction} className="space-y-4">
              <p className="text-sm text-[var(--ph-text-muted)]">
                {confirmAction.type === 'deactivate'
                  ? t('admin.confirmDeactivateDesc', {
                      username: confirmAction.user.username,
                      sessions: confirmAction.user.activeSessionsCount,
                    })
                  : t('admin.confirmRevokeDesc', {
                      username: confirmAction.user.username,
                    })}
              </p>

              <div>
                <label htmlFor="user-action-reason" className="block text-xs font-medium mb-1">
                  {t('admin.userStatusReasonPrompt')}
                </label>
                <Input
                  id="user-action-reason"
                  value={actionReason}
                  onChange={(e) => setActionReason(e.target.value)}
                  maxLength={300}
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfirmAction(null)}
                  disabled={actionBusy}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  type="submit"
                  variant={confirmAction.type === 'deactivate' ? 'danger' : 'primary'}
                  disabled={actionBusy}
                >
                  {t('common.save')}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
