import nodemailer, { type Transporter } from 'nodemailer';
import { loadEnv } from '../config/env.js';
import { log } from '../utils/logger.js';

export type SendResult = {
  ok: boolean;
  status: 'provider_accepted' | 'failed' | 'not_configured';
  messageId?: string;
  error?: string;
  note?: string;
};

// In-memory test mailbox for automated testing without sending real network traffic
export const testMailbox: Array<{
  to: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: any[];
  sentAt: Date;
}> = [];

export function clearTestMailbox() {
  testMailbox.length = 0;
}

let transporterInstance: Transporter | null = null;

export function getMailTransporter(): Transporter | null {
  const env = loadEnv();

  // Test mode transport
  if (env.nodeEnv === 'test' || env.email.provider === 'test') {
    return {
      sendMail: async (mailOptions: any) => {
        testMailbox.push({
          to: mailOptions.to,
          subject: mailOptions.subject,
          text: mailOptions.text,
          html: mailOptions.html,
          attachments: mailOptions.attachments,
          sentAt: new Date(),
        });
        return { messageId: `test-${Date.now()}` };
      },
    } as any;
  }

  if (!env.email.isConfigured) return null;

  if (!transporterInstance) {
    transporterInstance = nodemailer.createTransport({
      host: env.email.smtp.host,
      port: env.email.smtp.port,
      secure: env.email.smtp.secure,
      auth: {
        user: env.email.smtp.user,
        pass: env.email.smtp.pass,
      },
      tls: {
        rejectUnauthorized: env.isProd, // allow self-signed in local dev if needed
      },
    });
  }

  return transporterInstance;
}

export function getEmailStatus(): {
  configured: boolean;
  statusText: string;
  provider: string;
  missingVariables: string[];
} {
  const env = loadEnv();
  const missing: string[] = [];
  if (!env.email.smtp.host) missing.push('SMTP_HOST');
  if (!env.email.smtp.user) missing.push('SMTP_USER');
  if (!env.email.smtp.pass) missing.push('SMTP_PASS');

  const configured = env.email.isConfigured || env.nodeEnv === 'test' || env.email.provider === 'test';
  const statusText = configured
    ? `Configured (${env.email.provider === 'test' ? 'Test Mailbox' : `SMTP ${env.email.smtp.host}:${env.email.smtp.port}`})`
    : `Not configured: missing ${missing.join(', ')} (setup links and offer letters are shared manually).`;

  return {
    configured,
    statusText,
    provider: env.email.provider,
    missingVariables: missing,
  };
}

/** Sends single-use account setup or password reset invitation email */
export async function sendUserInvitation(params: {
  to: string;
  name: string;
  setupUrl: string;
  isReset?: boolean;
}): Promise<SendResult> {
  const env = loadEnv();
  const transporter = getMailTransporter();

  if (!transporter) {
    return {
      ok: false,
      status: 'not_configured',
      note: 'SMTP not configured. Share the setup link manually.',
    };
  }

  const subject = params.isReset
    ? 'Reset your DNAsset HRMS password'
    : 'Welcome to DNAsset HRMS — Set up your account';

  const html = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #ffffff; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #0f172a; margin-top: 0;">${params.isReset ? 'Password Reset Request' : 'Welcome to DNAsset HRMS'}</h2>
      <p>Hello ${params.name || 'there'},</p>
      <p>${params.isReset
      ? 'A password reset was requested for your DNAsset HRMS account. Any previous login sessions have been signed out.'
      : 'An account has been created for you on the DNAsset HRMS platform.'
    }</p>
      <p style="margin: 28px 0;">
        <a href="${params.setupUrl}" style="background: #c59b27; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">
          ${params.isReset ? 'Set New Password' : 'Set Up Your Password'}
        </a>
      </p>
      <p style="font-size: 13px; color: #64748b;">
        This one-time link will expire in 7 days and can only be used once.<br/>
        If the button above does not work, copy and paste this address into your browser:<br/>
        <a href="${params.setupUrl}" style="color: #c59b27;">${params.setupUrl}</a>
      </p>
      <hr style="border: none; border-top: 1px solid #f1f5f9; margin: 24px 0;" />
      <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">DNAsset HRMS · People & HR Team</p>
    </div>
  `;

  const text = `${params.isReset ? 'Password reset requested' : 'Welcome to DNAsset HRMS'}\n\nHello ${params.name},\n\nPlease open this link to ${params.isReset ? 'reset your password' : 'set up your account'}:\n${params.setupUrl}\n\nThis single-use link expires in 7 days.\n\nDNAsset HRMS Team`;

  try {
    const res = await transporter.sendMail({
      from: env.email.smtp.from,
      to: params.to,
      subject,
      text,
      html,
    });
    log('info', 'Invitation email sent', { to: params.to, messageId: res.messageId, isReset: !!params.isReset });
    return { ok: true, status: 'provider_accepted', messageId: res.messageId, note: 'Email dispatched via SMTP.' };
  } catch (err: any) {
    log('error', 'Failed to send invitation email', { to: params.to, error: err.message });
    return { ok: false, status: 'failed', error: err.message || 'SMTP delivery failed' };
  }
}

/** Sends an employment offer letter email with attached PDF */
export async function sendOfferLetter(params: {
  to: string;
  candidateName: string;
  designation: string;
  letterText: string;
  pdfBuffer?: Buffer;
}): Promise<SendResult> {
  const env = loadEnv();
  const transporter = getMailTransporter();

  if (!transporter) {
    return {
      ok: false,
      status: 'not_configured',
      note: 'SMTP not configured. Download and share the letter manually.',
    };
  }

  const subject = `Job Offer: ${params.designation} at DNAsset`;
  const html = `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #ffffff; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #0f172a; margin-top: 0;">Employment Offer Letter</h2>
      <p>Dear ${params.candidateName},</p>
      <p>We are delighted to extend an offer of employment for the position of <strong>${params.designation}</strong> at DNAsset.</p>
      <p>Your formal offer letter is attached to this email as a PDF document with full details regarding your appointment, compensation structure, and terms of employment.</p>
      <p>Please review the offer document carefully. To accept, kindly sign and return a copy as instructed.</p>
      <hr style="border: none; border-top: 1px solid #f1f5f9; margin: 24px 0;" />
      <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">DNAsset HRMS · People & Talent Acquisition</p>
    </div>
  `;

  const text = `Dear ${params.candidateName},\n\nWe are pleased to offer you the position of ${params.designation} at DNAsset. Please find your detailed offer letter attached to this email.\n\nWarm regards,\nDNAsset HRMS Team`;

  const attachments: any[] = [];
  if (params.pdfBuffer) {
    attachments.push({
      filename: `Offer-Letter-${params.candidateName.replace(/\W+/g, '-')}.pdf`,
      content: params.pdfBuffer,
      contentType: 'application/pdf',
    });
  }

  try {
    const res = await transporter.sendMail({
      from: env.email.smtp.from,
      to: params.to,
      subject,
      text,
      html,
      attachments,
    });
    log('info', 'Offer email sent', { to: params.to, candidate: params.candidateName, messageId: res.messageId });
    return { ok: true, status: 'provider_accepted', messageId: res.messageId, note: 'Offer letter dispatched with PDF attachment.' };
  } catch (err: any) {
    log('error', 'Failed to send offer email', { to: params.to, error: err.message });
    return { ok: false, status: 'failed', error: err.message || 'SMTP delivery failed' };
  }
}

export async function sendRecruitmentEmail(params: {
  to: string;
  subject: string;
  bodyText: string;
}): Promise<SendResult> {
  const env = loadEnv();
  const transporter = getMailTransporter();
  if (!transporter) {
    return {
      ok: false,
      status: 'not_configured',
      note: 'SMTP is not configured on this server; notification logged internally only.',
    };
  }
  const safeHtml = params.bodyText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br/>');
  try {
    const res = await transporter.sendMail({
      from: env.email.smtp.from,
      to: params.to,
      subject: params.subject,
      text: params.bodyText,
      html: `<div style="font-family: 'Segoe UI', Tahoma, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0dcd4; border-radius: 8px; color: #191714;">${safeHtml}</div>`,
    });
    return { ok: true, status: 'provider_accepted', messageId: res.messageId };
  } catch (err: any) {
    log('error', 'Failed to send recruitment email', { to: params.to, error: err.message });
    return { ok: false, status: 'failed', error: err.message || 'SMTP delivery failed' };
  }
}
