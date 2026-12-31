import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Crown,
  ExternalLink,
  Loader2,
  Mail,
  Send,
  Sparkles,
} from 'lucide-react';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type ApiUser,
  type SubscriptionRequestItem,
  type SubscriptionStatusResponse,
} from '../lib/api';
import type { PublicSupportConfig } from './ContactSupportModal';

const DEFAULT_TELEGRAM_URL = 'https://t.me/Chahine00';
const DEFAULT_TELEGRAM_HANDLE = '@Chahine00';

type ContactChannel = 'telegram' | 'email' | 'phone' | 'other';
type DurationOption = '1m' | '3m' | 'semester' | 'year' | 'custom';

interface ProUpgradeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user?: ApiUser | null;
  quotaReason?: boolean;
  onStatusUpdated?: (status: SubscriptionStatusResponse) => void;
}

export function ProUpgradeModal({
  open,
  onOpenChange,
  user,
  quotaReason = false,
  onStatusUpdated,
}: ProUpgradeModalProps) {
  const { locale, dir, t } = useI18n();

  const [loading, setLoading] = useState(false);
  const [supportConfig, setSupportConfig] = useState<PublicSupportConfig | null>(null);
  const [status, setStatus] = useState<SubscriptionStatusResponse | null>(null);
  const [activeRequest, setActiveRequest] = useState<SubscriptionRequestItem | null>(null);
  const [showFormOverride, setShowFormOverride] = useState(false);

  // Form fields
  const [contactChannel, setContactChannel] = useState<ContactChannel>('telegram');
  const [contactHandle, setContactHandle] = useState('');
  const [requestedDuration, setRequestedDuration] = useState<DurationOption>('semester');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Copy states
  const [copiedKey, setCopiedKey] = useState<'message' | 'email' | 'ref' | null>(null);

  const telegramUrl = supportConfig?.telegramUrl ?? DEFAULT_TELEGRAM_URL;
  const telegramHandle = supportConfig?.telegramHandle ?? DEFAULT_TELEGRAM_HANDLE;
  const contactEmail = supportConfig?.contactEmail ?? null;

  useEffect(() => {
    if (!open) {
      setErrorMsg(null);
      setCopiedKey(null);
      setShowFormOverride(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    Promise.all([
      apiFetch<PublicSupportConfig>('/api/contact/info').catch(() => null),
      apiFetch<SubscriptionStatusResponse>('/api/subscription/status').catch(() => null),
    ])
      .then(([cfg, subStatus]) => {
        if (cancelled) return;
        if (cfg) setSupportConfig(cfg);
        if (subStatus) {
          setStatus(subStatus);
          setActiveRequest(subStatus.pendingRequest ?? null);
          onStatusUpdated?.(subStatus);
          if (subStatus.pendingRequest) {
            setContactChannel(subStatus.pendingRequest.contactChannel);
            setContactHandle(subStatus.pendingRequest.contactHandle);
            if (
              subStatus.pendingRequest.requestedDuration === '1m' ||
              subStatus.pendingRequest.requestedDuration === '3m' ||
              subStatus.pendingRequest.requestedDuration === 'semester' ||
              subStatus.pendingRequest.requestedDuration === 'year' ||
              subStatus.pendingRequest.requestedDuration === 'custom'
            ) {
              setRequestedDuration(subStatus.pendingRequest.requestedDuration);
            }
            setMessage(subStatus.pendingRequest.message ?? '');
          } else if (user?.email && !contactHandle && contactChannel === 'email') {
            setContactHandle(user.email);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  function getDurationLabel(value: string | null | undefined): string {
    switch (value) {
      case '1m':
        return t('pro.duration1m');
      case '3m':
        return t('pro.duration3m');
      case 'semester':
        return t('pro.durationSemester');
      case 'year':
        return t('pro.durationYear');
      case 'custom':
        return t('pro.durationCustom');
      default:
        return t('pro.durationSemester');
    }
  }

  const prefilledTelegramMessage = useMemo(() => {
    if (!activeRequest) return '';
    const identifier = user?.email ? `${user.username} (${user.email})` : (user?.username ?? '');
    return t('pro.prefilledMessageTemplate')
      .replace('{ref}', activeRequest.referenceCode)
      .replace('{account}', identifier || 'student')
      .replace('{duration}', getDurationLabel(activeRequest.requestedDuration));
  }, [activeRequest, locale, t, user?.email, user?.username]);

  async function copyToClipboard(text: string, key: 'message' | 'email' | 'ref') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      // Fallback ignored silently if clipboard denied
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    const trimmedHandle = contactHandle.trim();
    if (trimmedHandle.length < 2) {
      setErrorMsg(t('pro.errHandleRequired'));
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{
        request: SubscriptionRequestItem;
        updatedExisting: boolean;
      }>('/api/subscription/requests', {
        method: 'POST',
        body: JSON.stringify({
          contactChannel,
          contactHandle: trimmedHandle,
          requestedDuration,
          message: message.trim() || null,
        }),
      });
      setActiveRequest(res.request);
      setShowFormOverride(false);
      if (status) {
        const nextStatus: SubscriptionStatusResponse = {
          ...status,
          pendingRequest: res.request,
          latestRequest: res.request,
        };
        setStatus(nextStatus);
        onStatusUpdated?.(nextStatus);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('pro.errSubmitFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  const showSuccessHandoff = Boolean(activeRequest) && !showFormOverride;
  const alreadyPro = Boolean(status?.isPro || status?.isAdmin);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('pro.modalTitle')}
        description={quotaReason ? t('pro.quotaReachedDesc') : t('pro.modalSubtitle')}
        className="max-w-2xl p-4 sm:p-5"
      >
        <div dir={dir} className="space-y-3">
          {quotaReason ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <Sparkles className="h-4 w-4 shrink-0 mt-0.5" />
              <p className="leading-relaxed">{t('pro.quotaReachedBanner')}</p>
            </div>
          ) : null}

          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-sm text-[var(--ph-text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>{t('common.loading')}</span>
            </div>
          ) : alreadyPro ? (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-5 text-center space-y-2.5">
              <Crown className="h-8 w-8 mx-auto text-amber-500" />
              <h3 className="text-base font-semibold text-[var(--ph-text)]">
                {status?.isAdmin ? t('pro.alreadyAdminTitle') : t('pro.alreadyProTitle')}
              </h3>
              <p className="text-xs text-[var(--ph-text-muted)]">
                {status?.proExpiresAt
                  ? t('pro.activeUntil').replace(
                      '{date}',
                      new Date(status.proExpiresAt).toLocaleDateString(
                        locale === 'ar' ? 'ar-DZ' : locale === 'fr' ? 'fr-FR' : 'en-US',
                        { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Africa/Algiers' }
                      )
                    )
                  : t('pro.activeUnlimitedDesc')}
              </p>
              <div className="pt-2">
                <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
                  {t('common.close')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Side-by-side comparison — NO public price */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 space-y-2">
                  <div>
                    <p className="text-sm font-semibold text-[var(--ph-text)]">
                      {t('pro.planFreeTitle')}
                    </p>
                    <p className="text-xs text-[var(--ph-text-subtle)] mt-0.5">
                      {t('pro.planFreeTagline')}
                    </p>
                  </div>
                  <ul className="space-y-1 text-xs text-[var(--ph-text-muted)]">
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-success)]" />
                      <span>{t('pro.freeFeatureHub')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-success)]" />
                      <span>{t('pro.freeFeatureExams')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-success)]" />
                      <span>{t('pro.freeFeatureErrors')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-success)]" />
                      <span>{t('pro.freeFeatureStudio')}</span>
                    </li>
                  </ul>
                </div>

                <div className="rounded-xl border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]/50 p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--ph-text)]">
                        <Crown className="h-4 w-4 text-amber-500" />
                        <span>{t('pro.planProTitle')}</span>
                      </p>
                      <p className="text-[11px] font-medium text-[var(--ph-primary-text)] mt-0.5">
                        {t('pro.onRequestLabel')}
                      </p>
                    </div>
                  </div>
                  <ul className="space-y-1 text-xs text-[var(--ph-text)]">
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                      <span>{t('pro.proFeatureAllFree')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                      <span>{t('pro.proFeatureUnlimitedStudio')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                      <span>{t('pro.proFeatureExtendedItems')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Check className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                      <span>{t('pro.proFeaturePrioritySupport')}</span>
                    </li>
                  </ul>
                </div>
              </div>

              {showSuccessHandoff && activeRequest ? (
                <div className="rounded-xl border border-emerald-500/40 bg-[var(--ph-surface-elevated)] p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="h-6 w-6 shrink-0 text-[var(--ph-success)] mt-0.5" />
                    <div className="space-y-1 min-w-0">
                      <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                        {t('pro.handoffTitle')}
                      </h3>
                      <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                        {t('pro.handoffDesc')}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3.5 py-2.5">
                    <div className="space-y-0.5">
                      <span className="block text-[11px] text-[var(--ph-text-subtle)]">
                        {t('pro.refCodeLabel')}
                      </span>
                      <span
                        dir="ltr"
                        className="font-mono text-base font-bold tracking-wider text-[var(--ph-text)]"
                      >
                        {activeRequest.referenceCode}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copyToClipboard(activeRequest.referenceCode, 'ref')}
                    >
                      {copiedKey === 'ref' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKey === 'ref' ? t('pro.copied') : t('pro.copyRef')}</span>
                    </Button>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-[var(--ph-text-subtle)]">
                      {t('pro.prefilledPreviewLabel')}
                    </span>
                    <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 text-xs text-[var(--ph-text-muted)] whitespace-pre-wrap leading-relaxed">
                      {prefilledTelegramMessage}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <a
                      href={telegramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-2 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-4 text-xs font-semibold text-white hover:opacity-95 transition-opacity"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{t('pro.contactTelegramBtn')}</span>
                      <span dir="ltr" className="opacity-90">
                        ({telegramHandle})
                      </span>
                      <ExternalLink className="h-3 w-3 opacity-80" />
                    </a>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copyToClipboard(prefilledTelegramMessage, 'message')}
                    >
                      {copiedKey === 'message' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copiedKey === 'message' ? t('pro.copied') : t('pro.copyMessageBtn')}
                      </span>
                    </Button>
                  </div>

                  {contactEmail ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ph-border)] pt-3 text-xs">
                      <a
                        href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Pharma-Helper Pro — ${activeRequest.referenceCode}`)}&body=${encodeURIComponent(prefilledTelegramMessage)}`}
                        className="inline-flex items-center gap-1.5 text-[var(--ph-primary-text)] hover:underline"
                      >
                        <Mail className="h-3.5 w-3.5 shrink-0" />
                        <span dir="ltr">{contactEmail}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => void copyToClipboard(contactEmail, 'email')}
                        className="inline-flex items-center gap-1 text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
                      >
                        {copiedKey === 'email' ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'email' ? t('pro.copied') : t('pro.copyEmail')}</span>
                      </button>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowFormOverride(true)}
                      className="text-xs text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] underline cursor-pointer"
                    >
                      {t('pro.editRequestBtn')}
                    </button>
                    <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                      {t('common.close')}
                    </Button>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleSubmit}
                  className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-3.5 space-y-2.5"
                >
                  <div className="space-y-0.5">
                    <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                      {t('pro.formTitle')}
                    </h3>
                    <p className="text-xs text-[var(--ph-text-muted)]">{t('pro.formSubtitle')}</p>
                  </div>

                  {errorMsg ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
                    >
                      {errorMsg}
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor="pro-channel" className="block text-xs font-medium mb-1">
                        {t('pro.channelLabel')}
                      </label>
                      <SelectField
                        id="pro-channel"
                        value={contactChannel}
                        onChange={(e) => {
                          const next = e.target.value as ContactChannel;
                          setContactChannel(next);
                          if (next === 'email' && !contactHandle && user?.email) {
                            setContactHandle(user.email);
                          }
                        }}
                      >
                        <option value="telegram">{t('pro.channelTelegram')}</option>
                        <option value="email">{t('pro.channelEmail')}</option>
                        <option value="phone">{t('pro.channelPhone')}</option>
                        <option value="other">{t('pro.channelOther')}</option>
                      </SelectField>
                    </div>

                    <div>
                      <label htmlFor="pro-handle" className="block text-xs font-medium mb-1">
                        {t('pro.handleLabel')}
                      </label>
                      <Input
                        id="pro-handle"
                        type="text"
                        dir="ltr"
                        required
                        minLength={2}
                        maxLength={160}
                        value={contactHandle}
                        onChange={(e) => setContactHandle(e.target.value)}
                        placeholder={
                          contactChannel === 'telegram'
                            ? '@username'
                            : contactChannel === 'email'
                              ? 'you@example.com'
                              : contactChannel === 'phone'
                                ? '+213 ...'
                                : t('pro.handlePlaceholderOther')
                        }
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="pro-duration" className="block text-xs font-medium mb-1">
                      {t('pro.durationLabel')}
                    </label>
                    <SelectField
                      id="pro-duration"
                      value={requestedDuration}
                      onChange={(e) => setRequestedDuration(e.target.value as DurationOption)}
                    >
                      <option value="1m">{t('pro.duration1m')}</option>
                      <option value="3m">{t('pro.duration3m')}</option>
                      <option value="semester">{t('pro.durationSemester')}</option>
                      <option value="year">{t('pro.durationYear')}</option>
                      <option value="custom">{t('pro.durationCustom')}</option>
                    </SelectField>
                  </div>

                  <div>
                    <label htmlFor="pro-message" className="block text-xs font-medium mb-1">
                      {t('pro.messageLabel')}
                    </label>
                    <textarea
                      id="pro-message"
                      rows={2}
                      maxLength={1000}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder={t('pro.messagePlaceholder')}
                      className="w-full rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-1.5 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--ph-primary-soft)] resize-y"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <a
                      href={telegramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-primary-text)] hover:underline"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{t('pro.directTelegramHint')}</span>
                      <span dir="ltr">{telegramHandle}</span>
                    </a>

                    <div className="flex items-center gap-2">
                      {activeRequest ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setShowFormOverride(false)}
                        >
                          {t('common.cancel')}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onOpenChange(false)}
                        >
                          {t('common.close')}
                        </Button>
                      )}
                      <Button type="submit" size="sm" disabled={submitting}>
                        {submitting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Crown className="h-3.5 w-3.5" />
                        )}
                        <span>{submitting ? t('pro.submitting') : t('pro.submitBtn')}</span>
                      </Button>
                    </div>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
