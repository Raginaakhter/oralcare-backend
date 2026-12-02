import { ENV, isTest } from '../config/env';

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends through Resend (https://resend.com) when RESEND_API_KEY is set,
 * otherwise logs to the console. Returns false instead of throwing so a mail
 * outage never breaks the request that triggered it.
 */
/** Emails sent through sendEmail() while running tests. */
export const sentEmails: OutgoingEmail[] = [];
export const _resetSentEmailsForTests = (): void => {
  sentEmails.length = 0;
};

export const sendEmail = async (email: OutgoingEmail): Promise<boolean> => {
  if (isTest) {
    sentEmails.push(email);
    return true;
  }

  if (!ENV.RESEND_API_KEY) {
    // eslint-disable-next-line no-console
    console.log(`\n📧 [dev mailer] ${email.subject} → ${email.to}\n${email.text}\n`);
    return true;
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ENV.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: ENV.MAIL_FROM,
        to: [email.to],
        subject: email.subject,
        text: email.text,
        ...(email.html ? { html: email.html } : {}),
      }),
    });
    if (!res.ok) {
      console.error(
        `[mailer] Resend rejected "${email.subject}" to ${email.to}: ${res.status} ${await res.text()}`
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[mailer] Failed to send "${email.subject}" to ${email.to}:`, err);
    return false;
  }
};

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );

/** Minimal branded wrapper so every email looks consistent. */
const layout = (title: string, bodyHtml: string): string => `<!doctype html>
<html><body style="margin:0;background:#f6f8f9;font-family:Arial,Helvetica,sans-serif;color:#16212a">
  <div style="max-width:520px;margin:24px auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #dbe2e7">
    <div style="font-size:20px;font-weight:800;color:#0e7c86">${escapeHtml(ENV.STORE_NAME)}</div>
    <h1 style="font-size:20px;margin:20px 0 12px">${escapeHtml(title)}</h1>
    ${bodyHtml}
    <p style="margin-top:28px;font-size:12px;color:#5b6b77">If you didn't request this, you can ignore this email.</p>
  </div>
</body></html>`;

/** Branded HTML for a plain-text message (line breaks kept). */
export const renderEmailLayout = (title: string, text: string): string =>
  layout(title, `<p style="white-space:pre-line">${escapeHtml(text)}</p>`).replace(
    `<p style="margin-top:28px;font-size:12px;color:#5b6b77">If you didn't request this, you can ignore this email.</p>`,
    ''
  );

// ---------------------------------------------------------------------------
// Email verification
// ---------------------------------------------------------------------------

export interface VerificationEmailPayload {
  to: string;
  fullName: string;
  token: string;
}

export const sentVerificationEmails: VerificationEmailPayload[] = [];

export const sendVerificationEmail = async (
  payload: VerificationEmailPayload
): Promise<void> => {
  if (isTest) {
    sentVerificationEmails.push(payload);
    return;
  }
  const verifyUrl = `${ENV.CLIENT_URL}/verify-email?token=${payload.token}`;
  await sendEmail({
    to: payload.to,
    subject: `Verify your ${ENV.STORE_NAME} account`,
    text: `Hi ${payload.fullName},\n\nConfirm your email address by opening this link:\n${verifyUrl}\n\nThe link expires in ${ENV.EMAIL_VERIFICATION_TTL_MIN} minutes.`,
    html: layout(
      'Confirm your email',
      `<p>Hi ${escapeHtml(payload.fullName)},</p>
       <p>Please confirm your email address to finish setting up your account.</p>
       <p style="margin:24px 0"><a href="${verifyUrl}" style="background:#0e7c86;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700">Verify email</a></p>
       <p style="font-size:13px;color:#5b6b77">This link expires in ${ENV.EMAIL_VERIFICATION_TTL_MIN} minutes.</p>`
    ),
  });
};

// ---------------------------------------------------------------------------
// Password reset OTP
// ---------------------------------------------------------------------------

export interface PasswordResetEmailPayload {
  to: string;
  fullName: string;
  otp: string;
}

export const sentPasswordResetEmails: PasswordResetEmailPayload[] = [];

export const sendPasswordResetEmail = async (
  payload: PasswordResetEmailPayload
): Promise<boolean> => {
  if (isTest) {
    sentPasswordResetEmails.push(payload);
    return true;
  }
  const ttl = ENV.PASSWORD_RESET_OTP_TTL_MIN;
  return sendEmail({
    to: payload.to,
    subject: `${payload.otp} is your ${ENV.STORE_NAME} password reset code`,
    text: `Hi ${payload.fullName},\n\nYour password reset code is: ${payload.otp}\n\nIt expires in ${ttl} minutes. Never share this code with anyone.`,
    html: layout(
      'Reset your password',
      `<p>Hi ${escapeHtml(payload.fullName)},</p>
       <p>Use this code to reset your password:</p>
       <div style="margin:20px 0;font-size:32px;font-weight:800;letter-spacing:10px;background:#dff1f2;color:#0e6b8a;border-radius:12px;padding:16px;text-align:center">${payload.otp}</div>
       <p style="font-size:13px;color:#5b6b77">It expires in ${ttl} minutes. Never share this code with anyone — our team will never ask for it.</p>`
    ),
  });
};

export const _resetMailboxForTests = (): void => {
  sentVerificationEmails.length = 0;
  sentPasswordResetEmails.length = 0;
};

// ---------------------------------------------------------------------------
// Order notifications
// ---------------------------------------------------------------------------

export interface NotificationEmailPayload {
  to: string;
  subject: string;
  text: string;
}

export const sentNotificationEmails: NotificationEmailPayload[] = [];

export const sendNotificationEmail = async (
  payload: NotificationEmailPayload
): Promise<void> => {
  if (isTest) {
    sentNotificationEmails.push(payload);
    return;
  }
  await sendEmail({
    ...payload,
    html: layout(payload.subject, `<p style="white-space:pre-line">${escapeHtml(payload.text)}</p>`),
  });
};

export const _resetNotificationMailboxForTests = (): void => {
  sentNotificationEmails.length = 0;
};

// ---------------------------------------------------------------------------
// Newsletter
// ---------------------------------------------------------------------------

export interface NewsletterWelcomePayload {
  to: string;
  name?: string;
  unsubscribeUrl: string;
}

export const sentNewsletterEmails: NewsletterWelcomePayload[] = [];

export const sendNewsletterWelcomeEmail = async (
  payload: NewsletterWelcomePayload
): Promise<void> => {
  if (isTest) {
    sentNewsletterEmails.push(payload);
    return;
  }
  const hi = payload.name ? `Hi ${payload.name},` : 'Hi,';
  await sendEmail({
    to: payload.to,
    subject: `You're subscribed to ${ENV.STORE_NAME}`,
    text: `${hi}\n\nThanks for subscribing! You'll get oral care tips and member-only offers.\n\nTo unsubscribe at any time: ${payload.unsubscribeUrl}`,
    html: layout(
      "You're subscribed",
      `<p>${escapeHtml(hi)}</p>
       <p>Thanks for subscribing! You'll get oral care tips and member-only offers.</p>
       <p style="font-size:12px;color:#5b6b77;margin-top:24px">Don't want these emails? <a href="${payload.unsubscribeUrl}" style="color:#0e7c86">Unsubscribe</a>.</p>`
    ),
  });
};

export const _resetNewsletterMailboxForTests = (): void => {
  sentNewsletterEmails.length = 0;
};
