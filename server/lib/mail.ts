import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

/*
 * Sending email from the CRM through the company's own mailbox (SMTP). Set in .env:
 *   SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASS, SMTP_FROM ("NC Farmer Roofing <info@...>")
 * Without SMTP_HOST, "Send from the CRM" is hidden and emails open in Outlook/Gmail instead.
 */

export interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export function mailConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MailConfig | undefined {
  const host = env.SMTP_HOST?.trim();
  if (!host) return undefined;
  const port = Number(env.SMTP_PORT || 587);
  const user = env.SMTP_USER?.trim() || undefined;
  return {
    host,
    port,
    secure: env.SMTP_SECURE === 'true' || port === 465,
    user,
    pass: env.SMTP_PASS || undefined,
    from: env.SMTP_FROM?.trim() || user || '',
  };
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

let transporter: Transporter | null = null;
let transporterFor = '';

/** How mail leaves the server. Tests replace `send` (and `verify`) to see what would be sent. */
export const mailTransport = {
  /** Signs in to the mailbox without sending anything (to check a password). */
  verify: async (config: MailConfig) => {
    const t = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure && config.port === 587,
      auth: config.user ? { user: config.user, pass: config.pass } : undefined,
      connectionTimeout: 15_000,
    });
    try {
      await t.verify();
    } finally {
      t.close();
    }
  },
  send: async (config: MailConfig, mail: OutgoingMail) => {
    const key = JSON.stringify(config);
    if (!transporter || transporterFor !== key) {
      transporter = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        requireTLS: !config.secure && config.port === 587,
        auth: config.user ? { user: config.user, pass: config.pass } : undefined,
        tls: { rejectUnauthorized: process.env.SMTP_ALLOW_SELF_SIGNED !== '1' },
        connectionTimeout: 15_000,
      });
      transporterFor = key;
    }
    return transporter.sendMail({
      from: config.from,
      to: mail.to,
      replyTo: mail.replyTo,
      subject: mail.subject,
      text: mail.text,
      html: toHtml(mail.text),
      attachments: mail.attachments,
    });
  },
};

const escape = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Plain text as simple HTML: paragraphs, line breaks, and clickable links. */
export function toHtml(text: string) {
  const linked = escape(text).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#181818">${linked.replace(/\n/g, '<br>')}</div>`;
}
