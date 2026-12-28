import nodemailer, { type Transporter } from 'nodemailer';

function getGmailCredentials(): { user: string; pass: string } | null {
  const user = process.env.GMAIL_USER?.trim() ?? '';
  const pass = (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, '');
  if (!user || !pass) {
    return null;
  }
  return { user, pass };
}

export function isMailerConfigured(): boolean {
  return getGmailCredentials() !== null;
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

function safeErrorMessage(err: unknown, pass: string): string {
  let msg = err instanceof Error ? err.message : String(err ?? 'Unknown SMTP error');
  if (pass) {
    msg = msg.split(pass).join('[REDACTED]');
  }
  return msg.slice(0, 300);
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

function getSafeAppUrl(): string | null {
  const raw = process.env.APP_URL?.trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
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
    return { sent: false, skipped: true };
  }

  const recipient = stripHeaderNewlines(params.to);
  if (!recipient || !recipient.includes('@')) {
    return { sent: false, skipped: true };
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
    await transporter.sendMail({
      from: `"Pharma-Helper" <${creds.user}>`,
      to: recipient,
      subject: 'Bienvenue sur Pharma-Helper — مرحباً بك',
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    const msg = safeErrorMessage(err, creds.pass);
    console.error('[mailer] Welcome email failed:', msg);
    return { sent: false, error: msg };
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
    return { sent: false, skipped: true };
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
    await transporter.sendMail({
      from: `"Pharma-Helper Support" <${creds.user}>`,
      to: creds.user,
      replyTo: safeReplyTo,
      subject: `[Contact] ${safeSubject}`,
      text,
      html,
    });
    return { sent: true };
  } catch (err) {
    const msg = safeErrorMessage(err, creds.pass);
    console.error('[mailer] Contact forward email failed:', msg);
    return { sent: false, error: msg };
  }
}
