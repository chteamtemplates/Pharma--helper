import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type ApiUser,
  type AuditLogEntry,
  type ModuleItem,
} from '../lib/api';

interface AdminConsoleProps {
  user: ApiUser;
  modules: ModuleItem[];
  onCurriculumChanged: () => Promise<void>;
}

export function AdminConsole({ user, modules, onCurriculumChanged }: AdminConsoleProps) {
  const { locale, t } = useI18n();
  const isAdmin = user.role === 'admin';

  const [tab, setTab] = useState<string>(isAdmin ? 'curriculum' : 'moderator');
  const [yearFilter, setYearFilter] = useState<number | 'all'>('all');
  const [usersList, setUsersList] = useState<ApiUser[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [moderatorSummary, setModeratorSummary] = useState<{
    reviewQueueCount: number;
    openReportsCount: number;
    notes: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Module create/edit dialog state
  const [modDialogOpen, setModDialogOpen] = useState(false);
  const [editingMod, setEditingMod] = useState<ModuleItem | null>(null);
  const [modCode, setModCode] = useState('');
  const [modYear, setModYear] = useState('1');
  const [modSemester, setModSemester] = useState('1');
  const [modCoeff, setModCoeff] = useState('2');
  const [modTitleFr, setModTitleFr] = useState('');
  const [modTitleAr, setModTitleAr] = useState('');
  const [modDescFr, setModDescFr] = useState('');
  const [modDescAr, setModDescAr] = useState('');

  // Chapter create dialog state
  const [chapDialogModuleId, setChapDialogModuleId] = useState<string | null>(null);
  const [chapSlug, setChapSlug] = useState('');
  const [chapTitleFr, setChapTitleFr] = useState('');
  const [chapTitleAr, setChapTitleAr] = useState('');
  const [chapSummaryFr, setChapSummaryFr] = useState('');
  const [chapSummaryAr, setChapSummaryAr] = useState('');

  const loadAdminData = useCallback(async () => {
    setErrorMsg(null);
    try {
      const modRes = await apiFetch<{
        reviewQueueCount: number;
        openReportsCount: number;
        notes: string;
      }>('/api/moderator/workspace');
      setModeratorSummary(modRes);

      if (isAdmin) {
        const [usersRes, logsRes] = await Promise.all([
          apiFetch<{ users: ApiUser[] }>('/api/admin/users'),
          apiFetch<{ logs: AuditLogEntry[] }>('/api/admin/audit-logs'),
        ]);
        setUsersList(usersRes.users);
        setAuditLogs(logsRes.logs);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load console data');
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  function openCreateModule() {
    setEditingMod(null);
    setModCode('');
    setModYear(yearFilter === 'all' ? '1' : String(yearFilter));
    setModSemester('1');
    setModCoeff('2');
    setModTitleFr('');
    setModTitleAr('');
    setModDescFr('');
    setModDescAr('');
    setModDialogOpen(true);
  }

  function openEditModule(mod: ModuleItem) {
    setEditingMod(mod);
    setModCode(mod.code);
    setModYear(String(mod.studyYear));
    setModSemester(String(mod.semester));
    setModCoeff(String(mod.coefficient));
    setModTitleFr(mod.titleFr);
    setModTitleAr(mod.titleAr);
    setModDescFr(mod.descriptionFr);
    setModDescAr(mod.descriptionAr);
    setModDialogOpen(true);
  }

  async function handleSaveModule(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const payload = {
        code: modCode.trim().toUpperCase(),
        studyYear: Number(modYear),
        semester: Number(modSemester),
        coefficient: Number(modCoeff),
        titleFr: modTitleFr,
        titleAr: modTitleAr,
        descriptionFr: modDescFr,
        descriptionAr: modDescAr,
      };
      if (editingMod) {
        await apiFetch(`/api/admin/modules/${editingMod.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/modules', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModDialogOpen(false);
      await onCurriculumChanged();
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Module save failed');
    }
  }

  async function handleDeleteModule(moduleId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/modules/${moduleId}`, { method: 'DELETE' });
      await onCurriculumChanged();
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Module delete failed');
    }
  }

  async function handleCreateChapter(e: React.FormEvent) {
    e.preventDefault();
    if (!chapDialogModuleId) return;
    setErrorMsg(null);
    try {
      await apiFetch('/api/admin/chapters', {
        method: 'POST',
        body: JSON.stringify({
          moduleId: chapDialogModuleId,
          slug: chapSlug.trim().toLowerCase(),
          titleFr: chapTitleFr,
          titleAr: chapTitleAr,
          summaryFr: chapSummaryFr,
          summaryAr: chapSummaryAr,
        }),
      });
      setChapDialogModuleId(null);
      setChapSlug('');
      setChapTitleFr('');
      setChapTitleAr('');
      setChapSummaryFr('');
      setChapSummaryAr('');
      await onCurriculumChanged();
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Chapter creation failed');
    }
  }

  async function handleDeleteChapter(chapterId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/chapters/${chapterId}`, { method: 'DELETE' });
      await onCurriculumChanged();
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Chapter delete failed');
    }
  }

  async function handleAssignRole(targetUserId: string, nextRole: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/users/${targetUserId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Role update failed');
    }
  }

  const visibleModules = modules.filter((m) =>
    yearFilter === 'all' ? true : m.studyYear === yearFilter
  );

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight">
          {isAdmin ? t('admin.title') : t('admin.moderatorTitle')}
        </h1>
        <p className="text-sm text-[var(--ph-text-muted)]">
          {isAdmin ? t('admin.subtitle') : t('admin.moderatorSubtitle')}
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

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {isAdmin ? (
            <>
              <TabsTrigger value="curriculum">{t('admin.tabCurriculum')}</TabsTrigger>
              <TabsTrigger value="users">{t('admin.tabUsers')}</TabsTrigger>
              <TabsTrigger value="audit">{t('admin.tabAudit')}</TabsTrigger>
            </>
          ) : null}
          <TabsTrigger value="moderator">{t('admin.tabModerator')}</TabsTrigger>
        </TabsList>

        {isAdmin ? (
          <TabsContent value="curriculum" className="mt-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                <button
                  type="button"
                  onClick={() => setYearFilter('all')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                    yearFilter === 'all'
                      ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                      : 'text-[var(--ph-text-muted)]'
                  }`}
                >
                  {t('common.allYears')}
                </button>
                {[1, 2, 3, 4, 5, 6].map((year) => (
                  <button
                    key={year}
                    type="button"
                    onClick={() => setYearFilter(year)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md tabular-nums cursor-pointer ${
                      yearFilter === year
                        ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                        : 'text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {t('common.year')} {year}
                  </button>
                ))}
              </div>

              <Button onClick={openCreateModule}>
                <Plus className="w-4 h-4" />
                <span>{t('admin.addModule')}</span>
              </Button>
            </div>

            <div className="space-y-4">
              {visibleModules.map((mod) => (
                <div
                  key={mod.id}
                  className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {mod.code}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {t('common.year')} {mod.studyYear}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {t('common.semester')} {mod.semester}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {t('common.coefficient')} {mod.coefficient}
                        </span>
                      </div>
                      <h2 className="text-base font-semibold">
                        {locale === 'ar' ? mod.titleAr : mod.titleFr}
                      </h2>
                      <p className="text-xs text-[var(--ph-text-muted)]">
                        {locale === 'ar' ? mod.titleFr : mod.titleAr}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setChapDialogModuleId(mod.id)}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('admin.addChapter')}</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditModule(mod)}
                        aria-label={`Edit ${mod.code}`}
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleDeleteModule(mod.id)}
                        aria-label={`Delete ${mod.code}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>

                  {mod.chapters.length > 0 ? (
                    <div className="border-t border-[var(--ph-border)] pt-3 space-y-2">
                      {mod.chapters.map((chap) => (
                        <div
                          key={chap.id}
                          className="flex items-center justify-between gap-4 py-1.5 text-sm"
                        >
                          <div>
                            <span className="font-medium">
                              {locale === 'ar' ? chap.titleAr : chap.titleFr}
                            </span>
                            <span className="ms-2 text-xs font-mono-tabular text-[var(--ph-text-subtle)]">
                              ({chap.slug})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteChapter(chap.id)}
                            aria-label={`Delete chapter ${chap.slug}`}
                            className="text-xs text-[var(--ph-danger)] hover:underline cursor-pointer shrink-0"
                          >
                            {t('common.delete')}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </TabsContent>
        ) : null}

        {isAdmin ? (
          <TabsContent value="users" className="mt-6 space-y-5">
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
              <h2 className="text-sm font-semibold">{t('admin.rbacTitle')}</h2>
              <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.rbacDesc')}</p>
            </div>

            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-x-auto">
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                    <th className="py-3 px-4 font-semibold text-start">{t('auth.username')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('auth.fullName')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('common.year')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('admin.colRole')}</th>
                  </tr>
                </thead>
                <tbody>
                  {usersList.map((u) => (
                    <tr
                      key={u.id}
                      className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/50"
                    >
                      <td className="py-3 px-4 font-mono-tabular">@{u.username}</td>
                      <td className="py-3 px-4">{u.fullName}</td>
                      <td className="py-3 px-4 font-mono-tabular">{u.studyYear}</td>
                      <td className="py-3 px-4">
                        <SelectField
                          aria-label={`Role for ${u.username}`}
                          value={u.role}
                          disabled={u.id === user.id}
                          onChange={(e) => handleAssignRole(u.id, e.target.value)}
                          className="max-w-[160px]"
                        >
                          <option value="student">{t('admin.roleStudent')}</option>
                          <option value="moderator">{t('admin.roleModerator')}</option>
                          <option value="admin">{t('admin.roleAdmin')}</option>
                        </SelectField>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </TabsContent>
        ) : null}

        {isAdmin ? (
          <TabsContent value="audit" className="mt-6">
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-x-auto">
              <table className="w-full text-xs text-start border-collapse">
                <thead>
                  <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
                    <th className="py-3 px-4 font-semibold text-start">{t('admin.colTimestamp')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('admin.colAction')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('admin.colTarget')}</th>
                    <th className="py-3 px-4 font-semibold text-start">{t('admin.colMetadata')}</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr
                      key={log.id}
                      className="border-b border-[var(--ph-border)] last:border-b-0"
                    >
                      <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                        {log.createdAt}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular text-[var(--ph-primary)]">
                        {log.action}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular">
                        {log.targetType}
                        {log.targetId ? `:${log.targetId}` : ''}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular text-[var(--ph-text-muted)]">
                        {log.metadataJson}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </TabsContent>
        ) : null}

        <TabsContent value="moderator" className="mt-6 space-y-4">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-3">
            <h2 className="text-base font-semibold">{t('admin.moderatorTitle')}</h2>
            <p className="text-sm text-[var(--ph-text-muted)]">
              {moderatorSummary?.notes ?? t('admin.moderatorSubtitle')}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div className="rounded-lg border border-[var(--ph-border)] p-4">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.reviewQueue')}</p>
                <p className="mt-1 text-2xl font-bold font-mono-tabular">
                  {moderatorSummary?.reviewQueueCount ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--ph-border)] p-4">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.openReports')}</p>
                <p className="mt-1 text-2xl font-bold font-mono-tabular">
                  {moderatorSummary?.openReportsCount ?? 0}
                </p>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Module Create/Edit Dialog */}
      <Dialog open={modDialogOpen} onOpenChange={setModDialogOpen}>
        <DialogContent title={editingMod ? t('admin.editModule') : t('admin.addModule')}>
          <form onSubmit={handleSaveModule} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mod-code" className="block text-xs font-medium mb-1">
                  {t('admin.moduleCode')}
                </label>
                <Input
                  id="mod-code"
                  required
                  value={modCode}
                  onChange={(e) => setModCode(e.target.value)}
                  disabled={Boolean(editingMod)}
                />
              </div>
              <div>
                <label htmlFor="mod-year" className="block text-xs font-medium mb-1">
                  {t('common.year')}
                </label>
                <SelectField
                  id="mod-year"
                  value={modYear}
                  onChange={(e) => setModYear(e.target.value)}
                >
                  {[1, 2, 3, 4, 5, 6].map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mod-sem" className="block text-xs font-medium mb-1">
                  {t('common.semester')}
                </label>
                <SelectField
                  id="mod-sem"
                  value={modSemester}
                  onChange={(e) => setModSemester(e.target.value)}
                >
                  <option value="1">1</option>
                  <option value="2">2</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="mod-coeff" className="block text-xs font-medium mb-1">
                  {t('common.coefficient')}
                </label>
                <Input
                  id="mod-coeff"
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="10"
                  required
                  value={modCoeff}
                  onChange={(e) => setModCoeff(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label htmlFor="mod-title-fr" className="block text-xs font-medium mb-1">
                {t('admin.titleFr')}
              </label>
              <Input
                id="mod-title-fr"
                required
                value={modTitleFr}
                onChange={(e) => setModTitleFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="mod-title-ar" className="block text-xs font-medium mb-1">
                {t('admin.titleAr')}
              </label>
              <Input
                id="mod-title-ar"
                dir="rtl"
                required
                value={modTitleAr}
                onChange={(e) => setModTitleAr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="mod-desc-fr" className="block text-xs font-medium mb-1">
                {t('admin.descFr')}
              </label>
              <TextArea
                id="mod-desc-fr"
                rows={2}
                value={modDescFr}
                onChange={(e) => setModDescFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="mod-desc-ar" className="block text-xs font-medium mb-1">
                {t('admin.descAr')}
              </label>
              <TextArea
                id="mod-desc-ar"
                dir="rtl"
                rows={2}
                value={modDescAr}
                onChange={(e) => setModDescAr(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setModDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Chapter Create Dialog */}
      <Dialog
        open={Boolean(chapDialogModuleId)}
        onOpenChange={(open) => {
          if (!open) setChapDialogModuleId(null);
        }}
      >
        <DialogContent title={t('admin.addChapter')}>
          <form onSubmit={handleCreateChapter} className="space-y-4">
            <div>
              <label htmlFor="chap-slug" className="block text-xs font-medium mb-1">
                {t('admin.slug')}
              </label>
              <Input
                id="chap-slug"
                required
                placeholder="cinetique-lineaire"
                value={chapSlug}
                onChange={(e) => setChapSlug(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="chap-title-fr" className="block text-xs font-medium mb-1">
                {t('admin.titleFr')}
              </label>
              <Input
                id="chap-title-fr"
                required
                value={chapTitleFr}
                onChange={(e) => setChapTitleFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="chap-title-ar" className="block text-xs font-medium mb-1">
                {t('admin.titleAr')}
              </label>
              <Input
                id="chap-title-ar"
                dir="rtl"
                required
                value={chapTitleAr}
                onChange={(e) => setChapTitleAr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="chap-sum-fr" className="block text-xs font-medium mb-1">
                {t('admin.summaryFr')}
              </label>
              <TextArea
                id="chap-sum-fr"
                rows={2}
                value={chapSummaryFr}
                onChange={(e) => setChapSummaryFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="chap-sum-ar" className="block text-xs font-medium mb-1">
                {t('admin.summaryAr')}
              </label>
              <TextArea
                id="chap-sum-ar"
                dir="rtl"
                rows={2}
                value={chapSummaryAr}
                onChange={(e) => setChapSummaryAr(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setChapDialogModuleId(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.create')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
