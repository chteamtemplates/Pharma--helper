import React, { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField } from './ui/input';
import { useI18n, type Locale } from '../i18n/I18nContext';
import { useTheme, type ThemeMode } from './ThemeProvider';
import { apiFetch, ApiClientError, getBrowserTimeZone, type ApiUser, type UniversityItem } from '../lib/api';

const COMMON_IANA_TIMEZONES = [
  'Africa/Algiers',
  'Europe/Paris',
  'Africa/Tunis',
  'Africa/Casablanca',
  'UTC',
  'Europe/London',
  'Asia/Riyadh',
  'America/New_York',
];

interface ProfileSettingsProps {
  user: ApiUser;
  universities: UniversityItem[];
  onUserUpdated: (user: ApiUser) => void;
  onAccountDeleted: () => void;
}

export function ProfileSettings({
  user,
  universities,
  onUserUpdated,
  onAccountDeleted,
}: ProfileSettingsProps) {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email ?? '');
  const [studyYear, setStudyYear] = useState(String(user.studyYear));
  const [universityId, setUniversityId] = useState(user.universityId ?? '');
  const [preferredTimezone, setPreferredTimezone] = useState(user.preferredTimezone ?? '');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const detectedTz = getBrowserTimeZone();
  const timezoneOptions = Array.from(
    new Set(
      [...COMMON_IANA_TIMEZONES, detectedTz, preferredTimezone].filter(
        (z): z is string => Boolean(z && z.trim())
      )
    )
  );

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ user: ApiUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName,
          email: email.trim() ? email.trim() : null,
          studyYear: Number(studyYear),
          universityId: universityId || null,
          preferredLocale: locale === 'ar' ? 'ar' : 'fr',
          preferredTheme: theme,
          preferredTimezone: preferredTimezone.trim() ? preferredTimezone.trim() : null,
        }),
      });
      onUserUpdated(res.user);
      setStatusMsg({ type: 'ok', text: t('profile.savedSuccess') });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiClientError ? err.message : 'Save failed',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleExport() {
    setStatusMsg(null);
    try {
      const data = await apiFetch<Record<string, unknown>>('/api/auth/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `pharma-helper-${user.username}-export.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiClientError ? err.message : 'Export failed',
      });
    }
  }

  async function handleConfirmDelete() {
    setDeleting(true);
    setStatusMsg(null);
    try {
      await apiFetch<{ ok: boolean }>('/api/auth/account', { method: 'DELETE' });
      setDeleteDialogOpen(false);
      onAccountDeleted();
    } catch (err) {
      setDeleteDialogOpen(false);
      setStatusMsg({
        type: 'err',
        text: err instanceof ApiClientError ? err.message : 'Delete failed',
      });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight">{t('profile.title')}</h1>
        <p className="text-sm text-[var(--ph-text-muted)]">{t('profile.subtitle')}</p>
      </div>

      {statusMsg ? (
        <div
          role={statusMsg.type === 'err' ? 'alert' : 'status'}
          className={`rounded-lg border px-4 py-3 text-sm ${
            statusMsg.type === 'ok'
              ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)] text-[var(--ph-success)]'
              : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
          }`}
        >
          {statusMsg.text}
        </div>
      ) : null}

      <form
        onSubmit={handleSave}
        className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5"
      >
        <div className="space-y-1 border-b border-[var(--ph-border)] pb-4">
          <h2 className="text-base font-semibold">{t('profile.accountInfo')}</h2>
          <p className="text-xs text-[var(--ph-text-subtle)]">
            <span dir="ltr">@{user.username}</span> ·{' '}
            {user.role === 'admin'
              ? t('common.roleAdmin')
              : user.role === 'moderator'
                ? t('common.roleModerator')
                : t('common.roleStudent')}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="prof-fullname" className="block text-sm font-medium mb-1.5">
              {t('auth.fullName')}
            </label>
            <Input
              id="prof-fullname"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="prof-email" className="block text-sm font-medium mb-1.5">
              {t('auth.emailOptional')}
            </label>
            <Input
              id="prof-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="prof-year" className="block text-sm font-medium mb-1.5">
              {t('auth.studyYear')}
            </label>
            <SelectField
              id="prof-year"
              value={studyYear}
              onChange={(e) => setStudyYear(e.target.value)}
            >
              {[1, 2, 3, 4, 5, 6].map((y) => (
                <option key={y} value={y}>
                  {t('auth.yearOption', { year: y })}
                </option>
              ))}
            </SelectField>
          </div>

          <div>
            <label htmlFor="prof-univ" className="block text-sm font-medium mb-1.5">
              {t('auth.university')}
            </label>
            <SelectField
              id="prof-univ"
              value={universityId}
              onChange={(e) => setUniversityId(e.target.value)}
            >
              <option value="">{t('auth.selectUniversity')}</option>
              {universities.map((u) => (
                <option key={u.id} value={u.id}>
                  {locale === 'ar' ? u.nameAr : u.nameFr}
                </option>
              ))}
            </SelectField>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="prof-lang" className="block text-sm font-medium mb-1.5">
              {t('common.switchLanguage')}
            </label>
            <SelectField
              id="prof-lang"
              value={locale}
              onChange={(e) => setLocale(e.target.value as Locale)}
            >
              <option value="fr">{t('common.languageFr')} (LTR)</option>
              <option value="ar">{t('common.languageAr')} (RTL)</option>
              <option value="en">{t('common.languageEn')} (LTR)</option>
            </SelectField>
          </div>

          <div>
            <label htmlFor="prof-theme" className="block text-sm font-medium mb-1.5">
              {t('common.themeLight')} / {t('common.themeDark')}
            </label>
            <SelectField
              id="prof-theme"
              value={theme}
              onChange={(e) => setTheme(e.target.value as ThemeMode)}
            >
              <option value="light">{t('common.themeLight')}</option>
              <option value="dark">{t('common.themeDark')}</option>
            </SelectField>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="prof-timezone" className="block text-sm font-medium">
              {t('profile.timezoneLabel')}
            </label>
            <button
              type="button"
              onClick={() => setPreferredTimezone(detectedTz)}
              className="text-xs font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
            >
              {t('profile.timezoneDetectBtn')} ({detectedTz})
            </button>
          </div>
          <SelectField
            id="prof-timezone"
            value={preferredTimezone}
            onChange={(e) => setPreferredTimezone(e.target.value)}
          >
            <option value="">
              {t('profile.timezoneAutoOption')} ({detectedTz})
            </option>
            {timezoneOptions.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </SelectField>
          <p className="text-xs text-[var(--ph-text-subtle)]">{t('profile.timezoneHint')}</p>
        </div>

        <div className="pt-2">
          <Button type="submit" disabled={saving}>
            {saving ? t('common.loading') : t('common.save')}
          </Button>
        </div>
      </form>

      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-4">
        <h2 className="text-base font-semibold">{t('profile.dataPrivacy')}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={handleExport}>
            <Download className="w-4 h-4" />
            <span>{t('profile.exportData')}</span>
          </Button>
          <Button variant="danger" onClick={() => setDeleteDialogOpen(true)}>
            <Trash2 className="w-4 h-4" />
            <span>{t('profile.deleteAccount')}</span>
          </Button>
        </div>
      </section>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent
          title={t('profile.deleteConfirmTitle')}
          description={t('profile.deleteConfirmDesc')}
        >
          <div className="flex items-center justify-end gap-3 pt-2">
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={handleConfirmDelete} disabled={deleting}>
              {deleting ? t('common.loading') : t('profile.deleteAccount')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
