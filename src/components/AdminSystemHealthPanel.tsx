import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Database, HardDrive, RefreshCw, Server } from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type SystemHealthData } from '../lib/api';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminSystemHealthPanel() {
  const { t } = useI18n();
  const [health, setHealth] = useState<SystemHealthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ health: SystemHealthData }>('/api/admin/system-health');
      setHealth(res.health);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load system health');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  if (loading && !health) {
    return (
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
        {t('common.loading')}
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
      >
        {errorMsg}
      </div>
    );
  }

  if (!health) return null;

  return (
    <div className="space-y-6">
      {/* Header status bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity
              className={`w-4 h-4 ${
                health.status === 'ok' ? 'text-[var(--ph-success)]' : 'text-[var(--ph-danger)]'
              }`}
            />
            <h2 className="text-sm font-semibold">{t('admin.healthTitle')}</h2>
            <span
              className={`text-xs font-mono-tabular font-semibold ${
                health.status === 'ok' ? 'text-[var(--ph-success)]' : 'text-[var(--ph-danger)]'
              }`}
            >
              · {health.status === 'ok' ? t('admin.healthStatusOk') : t('admin.healthStatusDegraded')}
            </span>
          </div>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.healthDesc')}</p>
        </div>

        <Button variant="outline" size="sm" disabled={loading} onClick={loadHealth}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{t('admin.healthRefreshBtn')}</span>
        </Button>
      </div>

      {/* 4 Diagnostic Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Database className="w-4 h-4 text-[var(--ph-primary)]" />
            <span>{t('admin.healthDatabaseCard')}</span>
          </h3>
          <dl className="grid grid-cols-2 gap-y-2 text-xs">
            <dt className="text-[var(--ph-text-muted)]">Active Provider</dt>
            <dd className="font-mono-tabular text-end uppercase">
              {health.database.provider ?? health.storage.activeProvider ?? '—'}
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Driver / Mode</dt>
            <dd className="font-mono-tabular text-end">
              {health.database.driver} ({health.database.mode})
            </dd>
            {health.database.target ? (
              <>
                <dt className="text-[var(--ph-text-muted)]">Target</dt>
                <dd className="font-mono-tabular text-end truncate" title={health.database.target}>
                  {health.database.target}
                </dd>
              </>
            ) : null}
            <dt className="text-[var(--ph-text-muted)]">WAL journal_mode</dt>
            <dd className="font-mono-tabular text-end uppercase">{health.database.walMode}</dd>
            <dt className="text-[var(--ph-text-muted)]">foreign_keys</dt>
            <dd className="font-mono-tabular text-end">
              {health.database.foreignKeysEnabled ? 'ON' : 'OFF'}
            </dd>
            <dt className="text-[var(--ph-text-muted)]">synchronous / busy_timeout</dt>
            <dd className="font-mono-tabular text-end">
              {health.database.synchronous} / {health.database.busyTimeoutMs}ms
            </dd>
            <dt className="text-[var(--ph-text-muted)]">DB Size</dt>
            <dd className="font-mono-tabular text-end">{formatBytes(health.database.sizeBytes)}</dd>
          </dl>
        </section>

        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Server className="w-4 h-4 text-[var(--ph-primary)]" />
            <span>{t('admin.healthMigrationsCard')}</span>
          </h3>
          <dl className="grid grid-cols-2 gap-y-2 text-xs">
            <dt className="text-[var(--ph-text-muted)]">Applied / Available</dt>
            <dd className="font-mono-tabular text-end">
              {health.migrations.appliedCount} / {health.migrations.availableCount}
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Pending</dt>
            <dd className="font-mono-tabular text-end">{health.migrations.pendingCount}</dd>
          </dl>
          <div className="max-h-28 overflow-y-auto rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 space-y-1 text-[11px] font-mono-tabular">
            {health.migrations.applied.map((m) => (
              <div key={m.name} className="flex items-center justify-between gap-2">
                <span className="truncate">{m.name}</span>
                <span className="text-[var(--ph-text-subtle)] shrink-0">
                  {m.appliedAt.slice(0, 10)}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-[var(--ph-accent)]" />
            <span>{t('admin.healthStorageCard')}</span>
          </h3>
          <dl className="grid grid-cols-2 gap-y-2 text-xs">
            <dt className="text-[var(--ph-text-muted)]">Sanitized backup storage</dt>
            <dd className="font-mono-tabular text-end">
              {health.storage.backupStorageWritable ? 'YES' : 'NO'}
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Verified sanitized backups</dt>
            <dd className="font-mono-tabular text-end">
              {health.storage.verifiedBackupsCount} / {health.storage.backupsCount} (
              {formatBytes(health.storage.totalBackupBytes)})
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Full DR backup storage</dt>
            <dd className="font-mono-tabular text-end">
              {health.storage.fullBackupStorageWritable ? 'YES' : 'NO'}
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Full encrypted DR backups</dt>
            <dd className="font-mono-tabular text-end">
              {health.storage.fullBackupsCount ?? 0} (
              {formatBytes(health.storage.totalFullBackupBytes ?? 0)})
            </dd>
            <dt className="text-[var(--ph-text-muted)]">Turso remote verified</dt>
            <dd className="font-mono-tabular text-end">
              {health.storage.tursoVerified ? 'YES' : health.storage.tursoConfigured ? 'FAILED' : 'NO (local SQLite)'}
            </dd>
          </dl>
        </section>

        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--ph-success)]" />
            <span>{t('admin.healthRuntimeCard')}</span>
          </h3>
          <dl className="grid grid-cols-2 gap-y-2 text-xs">
            <dt className="text-[var(--ph-text-muted)]">Node.js</dt>
            <dd className="font-mono-tabular text-end">{health.application.nodeVersion}</dd>
            <dt className="text-[var(--ph-text-muted)]">Uptime</dt>
            <dd className="font-mono-tabular text-end">{health.application.uptimeSeconds}s</dd>
            <dt className="text-[var(--ph-text-muted)]">Memory RSS</dt>
            <dd className="font-mono-tabular text-end">{health.application.memoryRssMb} MB</dd>
            <dt className="text-[var(--ph-text-muted)]">AI features active</dt>
            <dd className="font-mono-tabular text-end">
              {health.application.aiEnabled ? 'YES' : 'NO'}
            </dd>
            {health.durableJobs ? (
              <>
                <dt className="text-[var(--ph-text-muted)]">{t('admin.healthDurableJobsCard')}</dt>
                <dd className="font-mono-tabular text-end">
                  {health.durableJobs.counts.completed}/{health.durableJobs.counts.total} ·{' '}
                  {health.durableJobs.unboundedDurationEnabled ? '∞' : 'bounded'}
                </dd>
              </>
            ) : null}
          </dl>
        </section>
      </div>

      {/* Warnings & Failed Ingestion Jobs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)]" />
            <span>{t('admin.healthWarningsTitle')}</span>
          </h3>
          {health.warnings.length === 0 ? (
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.healthWarningsEmpty')}</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {health.warnings.map((w) => (
                <li
                  key={w.code}
                  className={`rounded-lg border p-3 ${
                    w.severity === 'warning'
                      ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                      : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]'
                  }`}
                >
                  <p className="font-mono-tabular font-semibold">{w.code}</p>
                  <p className="text-[var(--ph-text-muted)] mt-0.5">{w.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold">{t('admin.healthFailedJobsTitle')}</h3>
          {health.failedIngestionJobs.length === 0 ? (
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.healthFailedJobsEmpty')}</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {health.failedIngestionJobs.map((job) => (
                <li
                  key={job.id}
                  className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] p-3 font-mono-tabular"
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>{job.stage}</span>
                    <span>{job.createdAt}</span>
                  </div>
                  <p className="mt-1 break-all text-[var(--ph-text-muted)]">
                    {JSON.stringify(job.summary)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
