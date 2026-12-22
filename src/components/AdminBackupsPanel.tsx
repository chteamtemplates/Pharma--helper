import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileSpreadsheet,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  ALL_EXPORT_DATASETS,
  apiFetch,
  ApiClientError,
  downloadAuthenticatedFile,
  type BackupRecordItem,
  type ExportDatasetName,
  type FullBackupRecordItem,
  type FullBackupVerificationResult,
} from '../lib/api';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminBackupsPanel({ onDataChanged }: { onDataChanged: () => void }) {
  const { locale, t } = useI18n();
  const [fullBackups, setFullBackups] = useState<FullBackupRecordItem[]>([]);
  const [backups, setBackups] = useState<BackupRecordItem[]>([]);
  const [sanitizedWarningLabel, setSanitizedWarningLabel] = useState(
    'Sanitized Export — Not Suitable for Full System Restoration.'
  );
  const [loading, setLoading] = useState(true);

  // Full disaster recovery backup creation state
  const [fullPassword, setFullPassword] = useState('');
  const [fullPasswordConfirm, setFullPasswordConfirm] = useState('');
  const [fullNote, setFullNote] = useState('');
  const [creatingFull, setCreatingFull] = useState(false);

  // Full backup verification state
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyPassword, setVerifyPassword] = useState('');
  const [verifyingSubmit, setVerifyingSubmit] = useState(false);

  // Sanitized backup + export state
  const [creating, setCreating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [selectedDatasets, setSelectedDatasets] = useState<ExportDatasetName[]>([
    'curriculum',
    'questions',
    'exams',
    'flashcards_official',
  ]);
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json');

  const loadAllBackups = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [fullRes, sanitizedRes] = await Promise.all([
        apiFetch<{ backups: FullBackupRecordItem[] }>('/api/admin/full-backups'),
        apiFetch<{ backups: BackupRecordItem[]; sanitizedWarningLabel?: string }>(
          '/api/admin/backups'
        ),
      ]);
      setFullBackups(fullRes.backups);
      setBackups(sanitizedRes.backups);
      if (sanitizedRes.sanitizedWarningLabel) {
        setSanitizedWarningLabel(sanitizedRes.sanitizedWarningLabel);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load backups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllBackups();
  }, [loadAllBackups]);

  const passwordTooShort = fullPassword.length > 0 && fullPassword.length < 12;
  const passwordMismatch =
    fullPasswordConfirm.length > 0 && fullPassword !== fullPasswordConfirm;
  const canSubmitFullBackup =
    !creatingFull &&
    fullPassword.length >= 12 &&
    fullPassword === fullPasswordConfirm;

  async function handleCreateFullBackup(e: React.FormEvent) {
    e.preventDefault();
    if (fullPassword.length < 12) {
      setErrorMsg(t('admin.fullBackupsPasswordTooShort'));
      return;
    }
    if (fullPassword !== fullPasswordConfirm) {
      setErrorMsg(t('admin.fullBackupsPasswordMismatch'));
      return;
    }

    setCreatingFull(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<{ backup: FullBackupRecordItem }>('/api/admin/full-backups', {
        method: 'POST',
        body: JSON.stringify({
          password: fullPassword,
          ...(fullNote.trim() ? { note: fullNote.trim() } : {}),
        }),
      });
      setFullPassword('');
      setFullPasswordConfirm('');
      setFullNote('');
      setNoticeMsg(
        `${res.backup.filename} · AES-256-GCM · ${res.backup.storageFilesCount} files`
      );
      await loadAllBackups();
      onDataChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Encrypted full backup failed'
      );
    } finally {
      setCreatingFull(false);
    }
  }

  async function handleVerifyFullBackup(e: React.FormEvent, backupId: string) {
    e.preventDefault();
    if (!verifyPassword) return;
    setVerifyingSubmit(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<{ verification: FullBackupVerificationResult }>(
        `/api/admin/full-backups/${backupId}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({ password: verifyPassword }),
        }
      );
      setVerifyPassword('');
      setVerifyingId(null);
      setNoticeMsg(
        t('admin.fullBackupsVerifiedNotice').replace(
          '{files}',
          String(res.verification.storageFilesCount)
        )
      );
      await loadAllBackups();
      onDataChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Full backup verification failed'
      );
    } finally {
      setVerifyingSubmit(false);
    }
  }

  async function handleDownloadFullBackup(b: FullBackupRecordItem) {
    setErrorMsg(null);
    try {
      await downloadAuthenticatedFile(`/api/admin/full-backups/${b.id}/download`, b.filename);
      onDataChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Full backup download failed'
      );
    }
  }

  async function handleCreateBackup(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<{ backup: BackupRecordItem }>('/api/admin/backups', {
        method: 'POST',
        body: JSON.stringify(note.trim() ? { note: note.trim() } : {}),
      });
      setNote('');
      setNoticeMsg(`${res.backup.filename} (${t('admin.backupsIntegrityOk')})`);
      await loadAllBackups();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Backup creation failed');
    } finally {
      setCreating(false);
    }
  }

  async function handleDownloadBackup(b: BackupRecordItem) {
    setErrorMsg(null);
    try {
      await downloadAuthenticatedFile(`/api/admin/backups/${b.id}/download`, b.filename);
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Backup download failed');
    }
  }

  async function handleExportData() {
    if (selectedDatasets.length === 0) return;
    setExporting(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      params.set('datasets', selectedDatasets.join(','));
      params.set('format', exportFormat);
      await downloadAuthenticatedFile(
        `/api/admin/exports?${params.toString()}`,
        `pharma-helper-export.${exportFormat}`
      );
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  function getDatasetLabel(ds: ExportDatasetName): string {
    switch (ds) {
      case 'curriculum':
        return t('admin.datasetCurriculum');
      case 'questions':
        return t('admin.datasetQuestions');
      case 'exams':
        return t('admin.datasetExams');
      case 'flashcards_official':
        return t('admin.datasetFlashcardsOfficial');
      case 'reports':
        return t('admin.datasetReports');
      case 'audit_logs':
        return t('admin.datasetAuditLogs');
      case 'users_summary':
        return t('admin.datasetUsersSummary');
    }
  }

  function toggleDataset(ds: ExportDatasetName) {
    setSelectedDatasets((prev) =>
      prev.includes(ds) ? prev.filter((item) => item !== ds) : [...prev, ds]
    );
  }

  return (
    <div className="space-y-6">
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

      {/* Section A: Full Encrypted Disaster Recovery Backups (.phbkp) */}
      <section className="rounded-xl border border-[var(--ph-primary)]/40 bg-[var(--ph-surface)] p-5 space-y-5">
        <div className="space-y-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Lock className="w-4 h-4 text-[var(--ph-primary)]" />
            <span>{t('admin.fullBackupsTitle')}</span>
          </h2>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.fullBackupsDesc')}</p>
          <div className="rounded-lg border border-[var(--ph-accent)]/60 bg-[var(--ph-accent-soft)] px-3.5 py-2.5 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)] shrink-0 mt-0.5" />
            <span>{t('admin.fullBackupsPasswordWarning')}</span>
          </div>
        </div>

        <form onSubmit={handleCreateFullBackup} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="full-backup-password" className="block text-xs font-medium mb-1">
                {t('admin.fullBackupsPasswordLabel')}
              </label>
              <Input
                id="full-backup-password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                required
                value={fullPassword}
                onChange={(e) => setFullPassword(e.target.value)}
              />
              {passwordTooShort ? (
                <p className="text-[11px] text-[var(--ph-danger)] mt-1">
                  {t('admin.fullBackupsPasswordTooShort')}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="full-backup-password-confirm"
                className="block text-xs font-medium mb-1"
              >
                {t('admin.fullBackupsConfirmPasswordLabel')}
              </label>
              <Input
                id="full-backup-password-confirm"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                required
                value={fullPasswordConfirm}
                onChange={(e) => setFullPasswordConfirm(e.target.value)}
              />
              {passwordMismatch ? (
                <p className="text-[11px] text-[var(--ph-danger)] mt-1">
                  {t('admin.fullBackupsPasswordMismatch')}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1">
              <label htmlFor="full-backup-note" className="block text-xs font-medium mb-1">
                {t('admin.backupsNoteLabel')}
              </label>
              <Input
                id="full-backup-note"
                value={fullNote}
                onChange={(e) => setFullNote(e.target.value)}
                placeholder={t('admin.backupsNotePlaceholder')}
                maxLength={240}
              />
            </div>
            <Button type="submit" disabled={!canSubmitFullBackup}>
              <KeyRound className="w-4 h-4" />
              <span>{creatingFull ? t('common.loading') : t('admin.fullBackupsCreateBtn')}</span>
            </Button>
          </div>
        </form>

        {loading && fullBackups.length === 0 ? (
          <p className="text-xs text-[var(--ph-text-muted)]">{t('common.loading')}</p>
        ) : fullBackups.length === 0 ? (
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.fullBackupsEmpty')}</p>
        ) : (
          <div className="space-y-3">
            {fullBackups.map((fb) => (
              <div
                key={fb.id}
                className="rounded-lg border border-[var(--ph-border)] p-4 space-y-3"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span dir="ltr" className="font-mono-tabular font-semibold">
                        {fb.filename}
                      </span>
                      <span className="border border-[var(--ph-primary)]/40 bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] px-2 py-0.5 rounded font-mono-tabular text-[11px] uppercase">
                        {fb.encryptionAlg} · {fb.kdfAlg}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          fb.integrityOk && fb.foreignKeysOk
                            ? 'text-[var(--ph-success)]'
                            : 'text-[var(--ph-danger)]'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {fb.integrityOk && fb.foreignKeysOk
                          ? t('admin.backupsIntegrityOk')
                          : t('admin.backupsIntegrityFailed')}
                      </span>
                    </div>

                    <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                      {formatBytes(fb.sizeBytes)} · {fb.tablesCount} tables ·{' '}
                      {fb.migrationsCount} migrations · {fb.storageFilesCount} storage files (
                      {formatBytes(fb.storageTotalBytes)}) ·{' '}
                      {new Date(fb.createdAt).toLocaleString(locale === 'ar' ? 'ar-DZ' : 'fr-FR')}
                      {fb.creatorUsername ? ` · @${fb.creatorUsername}` : ''}
                    </p>

                    <p
                      dir="ltr"
                      className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)] break-all"
                    >
                      Archive SHA-256: {fb.archiveSha256}
                    </p>
                    <p
                      dir="ltr"
                      className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)] break-all"
                    >
                      DB SHA-256: {fb.dbSha256}
                    </p>
                    {fb.note ? <p className="text-xs text-[var(--ph-text)]">{fb.note}</p> : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!fb.filePresent}
                      onClick={() => {
                        setVerifyPassword('');
                        setVerifyingId((prev) => (prev === fb.id ? null : fb.id));
                      }}
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>{t('admin.fullBackupsVerifyBtn')}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!fb.filePresent || !fb.integrityOk}
                      onClick={() => handleDownloadFullBackup(fb)}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{t('admin.fullBackupsDownloadBtn')}</span>
                    </Button>
                  </div>
                </div>

                {verifyingId === fb.id ? (
                  <form
                    onSubmit={(e) => handleVerifyFullBackup(e, fb.id)}
                    className="pt-3 border-t border-[var(--ph-border)] flex flex-col sm:flex-row sm:items-end gap-2.5"
                  >
                    <div className="flex-1">
                      <label
                        htmlFor={`verify-pass-${fb.id}`}
                        className="block text-xs font-medium mb-1"
                      >
                        {t('admin.fullBackupsVerifyPrompt')}
                      </label>
                      <Input
                        id={`verify-pass-${fb.id}`}
                        type="password"
                        autoComplete="off"
                        required
                        value={verifyPassword}
                        onChange={(e) => setVerifyPassword(e.target.value)}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Button type="submit" size="sm" disabled={verifyingSubmit || !verifyPassword}>
                        <span>
                          {verifyingSubmit
                            ? t('common.loading')
                            : t('admin.fullBackupsVerifyConfirmBtn')}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setVerifyingId(null);
                          setVerifyPassword('');
                        }}
                      >
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
        )}

        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-2">
          <p className="text-xs font-semibold flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-[var(--ph-primary)] shrink-0" />
            <span>{t('admin.fullBackupsCliTitle')}</span>
          </p>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.fullBackupsCliDesc')}</p>
          <pre
            dir="ltr"
            className="text-[11px] font-mono-tabular bg-[var(--ph-surface)] border border-[var(--ph-border)] rounded p-2.5 overflow-x-auto"
          >
            {`npm run backup:verify -- ./data/full-backups/<archive>.phbkp
npm run backup:restore -- ./data/full-backups/<archive>.phbkp --dry-run
npm run backup:restore -- ./data/full-backups/<archive>.phbkp --confirm`}
          </pre>
        </div>
      </section>

      {/* Section B: Sanitized SQLite Snapshots (NOT for full restoration) */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-5">
        <div className="space-y-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <DatabaseBackup className="w-4 h-4 text-[var(--ph-accent)]" />
            <span>{t('admin.backupsTitle')}</span>
          </h2>
          <div className="rounded-lg border border-[var(--ph-accent)] bg-[var(--ph-accent-soft)] px-3.5 py-2.5 space-y-1">
            <p className="text-xs font-semibold flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />
              <span>{sanitizedWarningLabel}</span>
            </p>
            <p className="text-xs text-[var(--ph-text-muted)]">
              {t('admin.backupsSanitizedExplain')}
            </p>
          </div>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.backupsDesc')}</p>
        </div>

        <form
          onSubmit={handleCreateBackup}
          className="flex flex-col sm:flex-row sm:items-end gap-3"
        >
          <div className="flex-1">
            <label htmlFor="backup-note" className="block text-xs font-medium mb-1">
              {t('admin.backupsNoteLabel')}
            </label>
            <Input
              id="backup-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('admin.backupsNotePlaceholder')}
              maxLength={240}
            />
          </div>
          <Button type="submit" variant="outline" disabled={creating}>
            <DatabaseBackup className="w-4 h-4" />
            <span>{creating ? t('common.loading') : t('admin.backupsCreateBtn')}</span>
          </Button>
        </form>

        {loading && backups.length === 0 ? (
          <p className="text-xs text-[var(--ph-text-muted)]">{t('common.loading')}</p>
        ) : backups.length === 0 ? (
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.backupsEmpty')}</p>
        ) : (
          <div className="space-y-3">
            {backups.map((b) => (
              <div
                key={b.id}
                className="rounded-lg border border-[var(--ph-border)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span dir="ltr" className="font-mono-tabular font-semibold">
                      {b.filename}
                    </span>
                    <span className="border border-[var(--ph-accent)]/50 bg-[var(--ph-accent-soft)] px-2 py-0.5 rounded text-[11px] font-medium">
                      {b.warningLabel ?? sanitizedWarningLabel}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        b.integrityOk && b.foreignKeysOk
                          ? 'text-[var(--ph-success)]'
                          : 'text-[var(--ph-danger)]'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {b.integrityOk && b.foreignKeysOk
                        ? t('admin.backupsIntegrityOk')
                        : t('admin.backupsIntegrityFailed')}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                    {formatBytes(b.sizeBytes)} · {b.tablesCount} tables · WAL {b.walCheckpointMode} ·{' '}
                    {new Date(b.createdAt).toLocaleString(locale === 'ar' ? 'ar-DZ' : 'fr-FR')}
                    {b.creatorUsername ? ` · @${b.creatorUsername}` : ''}
                  </p>
                  <p
                    dir="ltr"
                    className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)] break-all"
                  >
                    {t('admin.backupsShaLabel')}: {b.sha256Hash}
                  </p>
                  {b.note ? <p className="text-xs text-[var(--ph-text)]">{b.note}</p> : null}
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  disabled={!b.filePresent || !b.integrityOk}
                  onClick={() => handleDownloadBackup(b)}
                  className="shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('admin.backupsDownloadBtn')}</span>
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section C: Structured JSON / CSV Exports */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[var(--ph-accent)]" />
              <span>{t('admin.exportsTitle')}</span>
            </h2>
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.exportsDesc')}</p>
            <p className="text-[11px] font-medium text-[var(--ph-text-subtle)]">
              {sanitizedWarningLabel}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setSelectedDatasets((prev) =>
                prev.length === ALL_EXPORT_DATASETS.length ? [] : [...ALL_EXPORT_DATASETS]
              )
            }
          >
            {t('admin.exportsSelectAll')}
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {ALL_EXPORT_DATASETS.map((ds) => {
            const checked = selectedDatasets.includes(ds);
            return (
              <label
                key={ds}
                className={`rounded-lg border px-3 py-2.5 text-xs flex items-center gap-2.5 cursor-pointer transition-colors ${
                  checked
                    ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
                    : 'border-[var(--ph-border)] bg-[var(--ph-surface)]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleDataset(ds)}
                />
                <span>{getDatasetLabel(ds)}</span>
              </label>
            );
          })}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 pt-2 border-t border-[var(--ph-border)]">
          <div className="w-40">
            <label htmlFor="export-format" className="block text-xs font-medium mb-1">
              {t('admin.exportsFormatLabel')}
            </label>
            <SelectField
              id="export-format"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as 'json' | 'csv')}
            >
              <option value="json">JSON (.json)</option>
              <option value="csv">CSV (.csv)</option>
            </SelectField>
          </div>

          <Button
            disabled={exporting || selectedDatasets.length === 0}
            onClick={handleExportData}
          >
            <Download className="w-4 h-4" />
            <span>{exporting ? t('common.loading') : t('admin.exportsDownloadBtn')}</span>
          </Button>
        </div>
      </section>
    </div>
  );
}
