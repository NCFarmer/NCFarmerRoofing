/*
 * Opening a new email in the program the person chooses. Links can fill in the recipient,
 * subject and message but can't attach files, so the message includes a link to the invoice PDF;
 * on phones "Share PDF" hands the PDF itself to Outlook/Gmail/Mail as an attachment.
 */

export type EmailVia = 'outlook365' | 'outlookcom' | 'outlookapp' | 'gmail' | 'mailapp' | 'share';

export const EMAIL_OPTIONS: { via: EmailVia; label: string; hint: string; phoneOnly?: boolean }[] = [
  { via: 'outlook365', label: 'Outlook (Microsoft 365 / work email)', hint: 'Opens outlook.office.com' },
  { via: 'outlookapp', label: 'Outlook app on this phone', hint: 'Opens the Outlook app', phoneOnly: true },
  { via: 'outlookcom', label: 'Outlook.com / Hotmail', hint: 'Opens outlook.live.com' },
  { via: 'gmail', label: 'Gmail', hint: 'Opens Gmail in the browser' },
  { via: 'mailapp', label: 'Mail app on this device', hint: 'Apple Mail, or your default email program' },
];

const q = (v: string) => encodeURIComponent(v);

export function composeUrl(via: Exclude<EmailVia, 'share'>, to: string, subject: string, body: string): string {
  switch (via) {
    case 'outlook365':
      return `https://outlook.office.com/mail/deeplink/compose?to=${q(to)}&subject=${q(subject)}&body=${q(body)}`;
    case 'outlookcom':
      return `https://outlook.live.com/mail/0/deeplink/compose?to=${q(to)}&subject=${q(subject)}&body=${q(body)}`;
    case 'outlookapp':
      return `ms-outlook://compose?to=${q(to)}&subject=${q(subject)}&body=${q(body)}`;
    case 'gmail':
      return `https://mail.google.com/mail/?view=cm&fs=1&to=${q(to)}&su=${q(subject)}&body=${q(body)}`;
    case 'mailapp':
      return `mailto:${q(to)}?subject=${q(subject)}&body=${q(body)}`;
  }
}

/** Starts "Connect Outlook" and comes back to this page afterwards. */
export const connectOutlookHref = () => `/api/microsoft/connect?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;

/** Opens in a new tab for web mail; apps (mailto:, ms-outlook:) open in place. */
export const opensInTab = (via: EmailVia) => via === 'outlook365' || via === 'outlookcom' || via === 'gmail';

export const isPhoneDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const VIA_LABELS: Record<EmailVia | 'crm' | 'myoutlook', string> = {
  crm: 'the CRM',
  myoutlook: 'Outlook (sent)',
  outlook365: 'Outlook',
  outlookcom: 'Outlook.com',
  outlookapp: 'Outlook app',
  gmail: 'Gmail',
  mailapp: 'Mail app',
  share: 'Share',
};
