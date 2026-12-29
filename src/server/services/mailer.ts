import nodemailer, { type Transporter } from 'nodemailer';

const DEFAULT_PRODUCTION_APP_URL = 'https://pharma-helper.vercel.app';

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function getGmailCredentials(): { user: string; pass: string } | null {
  const user = cleanEnvValue(process.env.GMAIL_USER);
  const pass = cleanEnvValue(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  if (!user || !pass) {
    console.error('[mailer] Gmail SMTP not configured:', {
      hasGmailUser: Boolean(user),
      hasGmailAppPassword: Boolean(pass),
      vercelEnv: process.env.VERCEL_ENV ?? null,
    });
    return null;
  }
  return { user, pass };
}

export function isMailerConfigured(): boolean {
  const user = cleanEnvValue(process.env.GMAIL_USER);
  const pass = cleanEnvValue(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  return Boolean(user && pass);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHeaderNewlines(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function safeErrorDetails(err: unknown, pass: string): {
  message: string;
  code: string | null;
  responseCode: number | null;
  command: string | null;
} {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown SMTP error');
  const redacted = pass ? raw.split(pass).join('[REDACTED]') : raw;
  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  return {
    message: redacted.slice(0, 300),
    code: typeof errObj.code === 'string' ? errObj.code : null,
    responseCode: typeof errObj.responseCode === 'number' ? errObj.responseCode : null,
    command: typeof errObj.command === 'string' ? errObj.command : null,
  };
}

function createTransporter(user: string, pass: string): Transporter {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });
}

function normalizeOrigin(raw: string | undefined): string | null {
  const cleaned = cleanEnvValue(raw).replace(/\/+$/, '');
  if (!cleaned) return null;
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

function getSafeAppUrl(): string | null {
  return (
    normalizeOrigin(process.env.APP_URL) ??
    normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL) ??
    normalizeOrigin(process.env.VERCEL_URL) ??
    (process.env.VERCEL === '1' || process.env.VERCEL_ENV === 'production'
      ? DEFAULT_PRODUCTION_APP_URL
      : null)
  );
}

export interface MailResult {
  sent: boolean;
  skipped?: boolean;
  error?: string;
}

export async function sendWelcomeEmail(params: {
  to: string;
  fullName: string;
  locale?: 'fr' | 'ar';
}): Promise<MailResult> {
  const creds = getGmailCredentials();
  if (!creds) {
    return { sent: false, skipped: true, error: 'GMAIL_NOT_CONFIGURED' };
  }

  const recipient = stripHeaderNewlines(params.to);
  if (!recipient || !recipient.includes('@')) {
    console.error('[mailer] Welcome email skipped: invalid recipient email');
    return { sent: false, skipped: true, error: 'INVALID_RECIPIENT' };
  }

  const safeName = escapeHtml(params.fullName.trim() || 'Étudiant');
  const appUrl = getSafeAppUrl();
  const ctaHtml = appUrl
    ? `<div style="margin:28px 0 12px;text-align:center;">
         <a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#801831;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 26px;border-radius:8px;">
           Accéder à Pharma-Helper
         </a>
       </div>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="${params.locale === 'ar' ? 'ar' : 'fr'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Bienvenue sur Pharma-Helper</title>
</head>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F3F4F6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background:#801831;padding:22px 28px;color:#FFFFFF;">
              <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;">Pharma-Helper</div>
              <div style="font-size:12px;opacity:0.88;margin-top:4px;">Plateforme académique de révision en pharmacie</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#111827;">Bienvenue, ${safeName}&nbsp;!</h1>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#374151;">
                Votre compte <strong>Pharma-Helper</strong> est prêt. Vous pouvez dès maintenant réviser vos modules par année, vous entraîner sur les QCM et QROC, simuler vos examens et générer des fiches d'étude avec Study Studio.
              </p>
              <hr style="border:none;border-top:1px solid #E5E7EB;margin:22px 0;" />
              <div dir="rtl" style="text-align:right;font-family:Tahoma,'Segoe UI',Arial,sans-serif;">
                <h2 style="margin:0 0 10px;font-size:18px;font-weight:700;color:#111827;">مرحباً بك، ${safeName}</h2>
                <p style="margin:0 0 12px;font-size:14px;line-height:1.8;color:#374151;">
                  حسابك على منصة <strong>Pharma-Helper</strong> جاهز الآن. يمكنك البدء في مراجعة الدروس، التدرب على أسئلة QCM و QROC، محاكاة الامتحانات، وإنشاء ملخصاتك الدراسية عبر Study Studio.
                </p>
              </div>
              ${ctaHtml}
              <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6B7280;">
                Si vous n'êtes pas à l'origine de cette inscription, vous pouvez ignorer cet e-mail en toute sécurité.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 28px;background:#F9FAFB;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;text-align:center;">
              Pharma-Helper · Bon courage dans vos études
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `Bienvenue, ${params.fullName.trim() || 'Étudiant'} !\n\nVotre compte Pharma-Helper est prêt.\nمرحباً بك على منصة Pharma-Helper، حسابك جاهز الآن.${appUrl ? `\n\n${appUrl}` : ''}\n`;

  try {
    const transporter = createTransporter(creds.user, creds.pass);
    const info = await transporter.sendMail({
      from: `"Pharma-Helper" <${creds.user}>`,
      to: recipient,
      subject: 'Bienvenue sur Pharma-Helper — مرحباً بك',
      text,
      html,
    });
    console.info('[mailer] Welcome email sent:', {
      messageId: info.messageId ?? null,
      acceptedCount: Array.isArray(info.accepted) ? info.accepted.length : 0,
    });
    return { sent: true };
  } catch (err) {
    const details = safeErrorDetails(err, creds.pass);
    console.error('[mailer] Welcome email failed:', details);
    return { sent: false, error: details.message };
  }
}

export async function sendContactForwardEmail(params: {
  name: string;
  email: string;
  subject: string;
  message: string;
  userId?: string | null;
}): Promise<MailResult> {
  const creds = getGmailCredentials();
  if (!creds) {
    return { sent: false, skipped: true, error: 'GMAIL_NOT_CONFIGURED' };
  }

  const safeSubject = stripHeaderNewlines(params.subject).slice(0, 140) || 'Support';
  const safeReplyTo = stripHeaderNewlines(params.email);
  const safeNameHtml = escapeHtml(params.name);
  const safeEmailHtml = escapeHtml(params.email);
  const safeSubjectHtml = escapeHtml(safeSubject);
  const safeMessageHtml = escapeHtml(params.message).replace(/\r?\n/g, '<br />');
  const safeUserHtml = params.userId ? escapeHtml(params.userId) : 'Visiteur non connecté';

  const html = `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#111827;">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;">
    <div style="background:#801831;color:#FFFFFF;padding:16px 22px;font-weight:700;">Nouveau message Contact — Pharma-Helper</div>
    <div style="padding:22px;font-size:14px;line-height:1.6;">
      <p style="margin:0 0 8px;"><strong>Nom :</strong> ${safeNameHtml}</p>
      <p style="margin:0 0 8px;"><strong>E-mail :</strong> ${safeEmailHtml}</p>
      <p style="margin:0 0 8px;"><strong>Sujet :</strong> ${safeSubjectHtml}</p>
      <p style="margin:0 0 14px;"><strong>Compte :</strong> ${safeUserHtml}</p>
      <div style="padding:14px;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;color:#1F2937;">
        ${safeMessageHtml}
      </div>
    </div>
  </div>
</body>
</html>`;

  const text = `Nom: ${params.name}\nEmail: ${params.email}\nSujet: ${safeSubject}\nCompte: ${params.userId ?? 'Visiteur'}\n\n${params.message}\n`;

  try {
    const transporter = createTransporter(creds.user, creds.pass);
    const info = await transporter.sendMail({
      from: `"Pharma-Helper Support" <${creds.user}>`,
      to: creds.user,
      replyTo: safeReplyTo,
      subject: `[Contact] ${safeSubject}`,
      text,
      html,
    });
    console.info('[mailer] Contact email sent:', {
      messageId: info.messageId ?? null,
    });
    return { sent: true };
  } catch (err) {
    const details = safeErrorDetails(err, creds.pass);
    console.error('[mailer] Contact forward email failed:', details);
    return { sent: false, error: details.message };
  }
}

export async function sendProActivatedEmail(params: {
  to: string;
  fullName: string;
  referenceCode: string;
  proExpiresAt: string | null;
  adminNote?: string | null;
  locale?: 'fr' | 'ar' | 'en';
}): Promise<MailResult> {
  const creds = getGmailCredentials();
  if (!creds) {
    return { sent: false, skipped: true, error: 'GMAIL_NOT_CONFIGURED' };
  }

  const recipient = stripHeaderNewlines(params.to);
  if (!recipient || !recipient.includes('@')) {
    console.error('[mailer] Pro activation email skipped: invalid recipient email');
    return { sent: false, skipped: true, error: 'INVALID_RECIPIENT' };
  }

  const safeName = escapeHtml(params.fullName.trim() || 'Étudiant');
  const safeRef = escapeHtml(params.referenceCode.trim());
  const expiryFr = params.proExpiresAt
    ? new Date(params.proExpiresAt).toLocaleDateString('fr-FR', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'Africa/Algiers',
      })
    : 'Sans date d’expiration';
  const expiryAr = params.proExpiresAt
    ? new Date(params.proExpiresAt).toLocaleDateString('ar-DZ', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'Africa/Algiers',
      })
    : 'بدون تاريخ انتهاء';
  const noteBlockFr = params.adminNote?.trim()
    ? `<p style="margin:12px 0 0;font-size:13px;color:#374151;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;padding:10px 12px;"><strong>Note :</strong> ${escapeHtml(params.adminNote.trim())}</p>`
    : '';
  const appUrl = getSafeAppUrl();
  const ctaHtml = appUrl
    ? `<div style="margin:26px 0 8px;text-align:center;">
         <a href="${escapeHtml(appUrl)}#studio" style="display:inline-block;background:#801831;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 26px;border-radius:8px;">
           Ouvrir Study Studio
         </a>
       </div>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="${params.locale === 'ar' ? 'ar' : params.locale === 'en' ? 'en' : 'fr'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Accès Pro activé — Pharma-Helper</title>
</head>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F3F4F6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background:#801831;padding:22px 28px;color:#FFFFFF;">
              <div style="font-size:18px;font-weight:700;">Pharma-Helper · Pro</div>
              <div style="font-size:12px;opacity:0.88;margin-top:4px;">Votre accès illimité est désormais actif</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#111827;">Félicitations, ${safeName}&nbsp;!</h1>
              <p style="margin:0 0 12px;font-size:14px;line-height:1.65;color:#374151;">
                Votre demande <strong dir="ltr">${safeRef}</strong> a été approuvée. Votre compte dispose désormais de l'<strong>accès Pro illimité</strong> à Study Studio (sans plafond quotidien).
              </p>
              <p style="margin:0 0 10px;font-size:13px;color:#374151;">
                <strong>Validité :</strong> ${escapeHtml(expiryFr)}
              </p>
              ${noteBlockFr}
              <hr style="border:none;border-top:1px solid #E5E7EB;margin:22px 0;" />
              <div dir="rtl" style="text-align:right;font-family:Tahoma,'Segoe UI',Arial,sans-serif;">
                <h2 style="margin:0 0 10px;font-size:18px;font-weight:700;color:#111827;">تم تفعيل حسابك Pro بنجاح</h2>
                <p style="margin:0 0 10px;font-size:14px;line-height:1.8;color:#374151;">
                  تمت الموافقة على طلبك رقم <strong dir="ltr">${safeRef}</strong>. يمكنك الآن الاستفادة من <strong>الوصول غير المحدود</strong> إلى Study Studio.
                </p>
                <p style="margin:0;font-size:13px;color:#374151;">
                  <strong>الصلاحية:</strong> ${escapeHtml(expiryAr)}
                </p>
              </div>
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:14px 28px;background:#F9FAFB;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;text-align:center;">
              Pharma-Helper · Support : <span dir="ltr">@Chahine00</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `Félicitations ${params.fullName.trim() || 'Étudiant'} !\nVotre demande ${params.referenceCode} a été approuvée. Votre accès Pharma-Helper Pro est actif.\nValidité : ${expiryFr}${params.adminNote?.trim() ? `\nNote : ${params.adminNote.trim()}` : ''}\n\nتم تفعيل حسابك Pro بنجاح (الطلب: ${params.referenceCode}). الصلاحية: ${expiryAr}\n${appUrl ? `${appUrl}#studio\n` : ''}`;

  try {
    const transporter = createTransporter(creds.user, creds.pass);
    const info = await transporter.sendMail({
      from: `"Pharma-Helper" <${creds.user}>`,
      to: recipient,
      subject: `Pharma-Helper Pro activé (${stripHeaderNewlines(params.referenceCode)})`,
      text,
      html,
    });
    console.info('[mailer] Pro activation email sent:', {
      messageId: info.messageId ?? null,
    });
    return { sent: true };
  } catch (err) {
    const details = safeErrorDetails(err, creds.pass);
    console.error('[mailer] Pro activation email failed:', details);
    return { sent: false, error: details.message };
  }
}
