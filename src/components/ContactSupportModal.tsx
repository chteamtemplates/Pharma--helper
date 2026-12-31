import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Instagram,
  Mail,
  MessageCircle,
  Send,
} from 'lucide-react';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type ApiUser } from '../lib/api';

export interface PublicSupportConfig {
  googleEnabled: boolean;
  contactEmail: string | null;
  whatsappUrl: string | null;
  telegramUrl: string | null;
  telegramHandle?: string | null;
  instagramUrl: string | null;
}

const DEFAULT_TELEGRAM_URL = 'https://t.me/Chahine00';
const DEFAULT_TELEGRAM_HANDLE = '@Chahine00';

interface ContactSupportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user?: ApiUser | null;
}

function getCopy(locale: string) {
  if (locale === 'ar') {
    return {
      title: 'التواصل والدعم',
      description: 'هل لديك سؤال أو اقتراح أو مشكلة تقنية؟ تواصل معنا مباشرة.',
      channelsTitle: 'قنوات التواصل',
      emailLabel: 'البريد الإلكتروني',
      whatsappLabel: 'واتساب',
      telegramLabel: 'تيليجرام',
      instagramLabel: 'إنستغرام',
      noChannels: 'أرسل رسالتك عبر النموذج أدناه وسنرد عليك في أقرب وقت.',
      formTitle: 'أرسل رسالة',
      name: 'الاسم الكامل',
      namePlaceholder: 'اسمك',
      email: 'البريد الإلكتروني',
      emailPlaceholder: 'you@example.com',
      subject: 'الموضوع',
      subjectPlaceholder: 'مثال: سؤال حول الحساب أو المحتوى',
      message: 'الرسالة',
      messagePlaceholder: 'اكتب رسالتك هنا (10 أحرف على الأقل)...',
      send: 'إرسال الرسالة',
      sending: 'جاري الإرسال...',
      successTitle: 'تم إرسال رسالتك بنجاح',
      successDesc: 'شكراً لتواصلك معنا. لقد تم حفظ رسالتك وسنرد عليك قريباً.',
      sendAnother: 'إرسال رسالة أخرى',
      close: 'إغلاق',
      errorFallback: 'تعذر إرسال الرسالة. يرجى المحاولة مرة أخرى.',
    };
  }
  if (locale === 'en') {
    return {
      title: 'Contact & Support',
      description: 'Have a question, suggestion, or technical issue? Reach out to us directly.',
      channelsTitle: 'Support channels',
      emailLabel: 'Email',
      whatsappLabel: 'WhatsApp',
      telegramLabel: 'Telegram',
      instagramLabel: 'Instagram',
      noChannels: 'Send your message using the form below and we will get back to you soon.',
      formTitle: 'Send a message',
      name: 'Full name',
      namePlaceholder: 'Your name',
      email: 'Email address',
      emailPlaceholder: 'you@example.com',
      subject: 'Subject',
      subjectPlaceholder: 'e.g. Question about my account or courses',
      message: 'Message',
      messagePlaceholder: 'Write your message here (at least 10 characters)...',
      send: 'Send message',
      sending: 'Sending...',
      successTitle: 'Message sent successfully',
      successDesc: 'Thank you for reaching out. Your inquiry has been saved and we will reply soon.',
      sendAnother: 'Send another message',
      close: 'Close',
      errorFallback: 'Unable to send your message. Please try again.',
    };
  }
  return {
    title: 'Contact & Support',
    description: 'Une question, une suggestion ou un souci technique ? Contactez-nous directement.',
    channelsTitle: 'Canaux de contact',
    emailLabel: 'E-mail',
    whatsappLabel: 'WhatsApp',
    telegramLabel: 'Telegram',
    instagramLabel: 'Instagram',
    noChannels: 'Envoyez votre message via le formulaire ci-dessous et nous vous répondrons rapidement.',
    formTitle: 'Envoyer un message',
    name: 'Nom complet',
    namePlaceholder: 'Votre nom',
    email: 'Adresse e-mail',
    emailPlaceholder: 'vous@exemple.com',
    subject: 'Sujet',
    subjectPlaceholder: 'Ex. Question sur un compte ou un module',
    message: 'Message',
    messagePlaceholder: 'Décrivez votre demande (10 caractères minimum)...',
    send: 'Envoyer le message',
    sending: 'Envoi en cours...',
    successTitle: 'Message envoyé avec succès',
    successDesc: 'Merci pour votre message. Votre demande a bien été enregistrée et nous vous répondrons bientôt.',
    sendAnother: 'Envoyer un autre message',
    close: 'Fermer',
    errorFallback: "Impossible d'envoyer le message. Veuillez réessayer.",
  };
}

export function ContactSupportModal({
  open,
  onOpenChange,
  user,
}: ContactSupportModalProps) {
  const { locale } = useI18n();
  const copy = getCopy(locale);

  const [config, setConfig] = useState<PublicSupportConfig | null>(null);
  const [name, setName] = useState(user?.fullName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (user?.fullName && !name) setName(user.fullName);
    if (user?.email && !email) setEmail(user.email);

    let cancelled = false;
    apiFetch<PublicSupportConfig>('/api/contact/info')
      .then((res) => {
        if (!cancelled) setConfig(res);
      })
      .catch(() => {
        if (!cancelled) setConfig(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, user?.fullName, user?.email]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiFetch<{ ok: boolean; id: string; emailSent: boolean }>('/api/contact', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          subject: subject.trim(),
          message: message.trim(),
        }),
      });
      setSubmitted(true);
      setSubject('');
      setMessage('');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : copy.errorFallback);
    } finally {
      setSubmitting(false);
    }
  }

  const telegramUrl = config?.telegramUrl ?? DEFAULT_TELEGRAM_URL;
  const telegramHandle = config?.telegramHandle ?? DEFAULT_TELEGRAM_HANDLE;

  const channels = [
    {
      id: 'telegram',
      label: copy.telegramLabel,
      value: telegramHandle,
      href: telegramUrl,
      icon: Send,
      external: true,
    },
    config?.contactEmail
      ? {
          id: 'email',
          label: copy.emailLabel,
          value: config.contactEmail,
          href: `mailto:${config.contactEmail}`,
          icon: Mail,
          external: false,
        }
      : null,
    config?.whatsappUrl
      ? {
          id: 'whatsapp',
          label: copy.whatsappLabel,
          value: 'WhatsApp',
          href: config.whatsappUrl,
          icon: MessageCircle,
          external: true,
        }
      : null,
    config?.instagramUrl
      ? {
          id: 'instagram',
          label: copy.instagramLabel,
          value: 'Instagram',
          href: config.instagramUrl,
          icon: Instagram,
          external: true,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={copy.title} description={copy.description} className="max-w-xl p-4 sm:p-5">
        <div className="space-y-3.5">
          {channels.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                {copy.channelsTitle}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {channels.map((ch) => {
                  const Icon = ch.icon;
                  return (
                    <a
                      key={ch.id}
                      href={ch.href}
                      target={ch.external ? '_blank' : undefined}
                      rel={ch.external ? 'noopener noreferrer' : undefined}
                      className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-3 py-2 text-sm transition-colors hover:border-[var(--ph-primary)] hover:bg-[var(--ph-primary-soft)]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 shrink-0 text-[var(--ph-primary-text)]" />
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-[var(--ph-text)]">
                            {ch.label}
                          </span>
                          <span
                            dir={ch.id === 'email' || ch.id === 'telegram' ? 'ltr' : undefined}
                            className="block truncate text-xs text-[var(--ph-text-muted)]"
                          >
                            {ch.value}
                          </span>
                        </span>
                      </span>
                      {ch.external ? (
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--ph-text-subtle)]" />
                      ) : null}
                    </a>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-3.5 py-2.5 text-xs text-[var(--ph-text-muted)]">
              {copy.noChannels}
            </p>
          )}

          <div className="border-t border-[var(--ph-border)] pt-3">
            {submitted ? (
              <div className="rounded-lg border border-[var(--ph-success)]/40 bg-[var(--ph-surface-elevated)] p-4 text-center space-y-2.5">
                <CheckCircle2 className="h-8 w-8 mx-auto text-[var(--ph-success)]" />
                <div>
                  <p className="font-semibold text-sm text-[var(--ph-text)]">{copy.successTitle}</p>
                  <p className="mt-1 text-xs text-[var(--ph-text-muted)]">{copy.successDesc}</p>
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <Button type="button" variant="outline" size="sm" onClick={() => setSubmitted(false)}>
                    {copy.sendAnother}
                  </Button>
                  <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
                    {copy.close}
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                  {copy.formTitle}
                </p>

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
                    <label htmlFor="contact-name" className="block text-xs font-medium mb-1">
                      {copy.name}
                    </label>
                    <Input
                      id="contact-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={100}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={copy.namePlaceholder}
                    />
                  </div>
                  <div>
                    <label htmlFor="contact-email" className="block text-xs font-medium mb-1">
                      {copy.email}
                    </label>
                    <Input
                      id="contact-email"
                      type="email"
                      required
                      maxLength={160}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={copy.emailPlaceholder}
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="contact-subject" className="block text-xs font-medium mb-1">
                    {copy.subject}
                  </label>
                  <Input
                    id="contact-subject"
                    type="text"
                    required
                    minLength={2}
                    maxLength={140}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder={copy.subjectPlaceholder}
                  />
                </div>

                <div>
                  <label htmlFor="contact-message" className="block text-xs font-medium mb-1">
                    {copy.message}
                  </label>
                  <textarea
                    id="contact-message"
                    required
                    minLength={10}
                    maxLength={3000}
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={copy.messagePlaceholder}
                    className="w-full rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-1.5 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--ph-primary-soft)] resize-y"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                    {copy.close}
                  </Button>
                  <Button type="submit" disabled={submitting}>
                    {submitting ? copy.sending : copy.send}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
