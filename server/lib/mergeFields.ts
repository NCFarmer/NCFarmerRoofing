import type { Contact, Job, Property, User } from '../db/schema';
import { EMAIL_FIELDS, STAGE_LABELS, type EmailFieldKey } from '../../shared/constants';
import { formatAddress } from './access';
import { formatPhone, money } from './invoicePdf';

const FIELD_LABELS = new Map<string, string>(EMAIL_FIELDS.map((f) => [f.key, f.label]));
const tz = () => process.env.TZ || undefined;

/** "2026-06-02T13:30:00Z" -> "Tuesday, June 2 at 9:30 AM" (in the company's time zone). */
function dateTime(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz() });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz() });
  return `${day} at ${time}`;
}

/** "2026-07-01" -> "Wednesday, July 1" (plain dates aren't shifted by time zone). */
function plainDate(ymd: string | null, weekday = true) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return '';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    ...(weekday ? { weekday: 'long' } : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export interface MergeContext {
  contact: Contact;
  property: Property;
  job: Job;
  rep: Pick<User, 'name'> | null;
  me: Pick<User, 'name' | 'email'>;
  company: { companyName: string; companyPhone: string; companyWebsite: string; companyAddress: string; roofSystemDefault?: string };
}

export function mergeValues(c: MergeContext): Record<EmailFieldKey, string> {
  const roof = (c.job.roofSystem ?? '').trim() || (c.company.roofSystemDefault ?? '').trim();
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: tz() });
  return {
    first_name: c.contact.firstName,
    last_name: c.contact.lastName,
    full_name: `${c.contact.firstName} ${c.contact.lastName}`.trim(),
    email: c.contact.email ?? '',
    phone: c.contact.phone ? formatPhone(c.contact.phone) : '',
    address: formatAddress(c.property),
    street: c.property.street,
    city: c.property.city,
    job_number: String(c.job.id),
    stage: STAGE_LABELS[c.job.stage],
    insurance_company: c.job.insuranceCompany ?? '',
    claim_number: c.job.claimNumber ?? '',
    date_of_loss: plainDate(c.job.dateOfLoss, false),
    inspection_date: dateTime(c.job.inspectionDate),
    adjuster_name: c.job.adjusterName ?? '',
    adjuster_meeting: dateTime(c.job.adjusterMeetingDate),
    build_date: plainDate(c.job.buildDate),
    roof_system: roof,
    certainteed: /certainteed/i.test(roof) ? 'yes' : '',
    jd_metal: /jd\s*metal/i.test(roof) ? 'yes' : '',
    job_value: c.job.totalValueCents === null ? '' : money(c.job.totalValueCents),
    rep_name: c.rep?.name ?? '',
    my_name: c.me.name,
    my_email: c.me.email ?? '',
    company_name: c.company.companyName,
    company_phone: c.company.companyPhone ? formatPhone(c.company.companyPhone) : '',
    company_website: c.company.companyWebsite,
    company_address: c.company.companyAddress,
    today,
  };
}

/**
 * Fills {{field}} placeholders. Returns the filled text and the labels of fields that are
 * used but empty for this job (so the person can fill them in before sending). Unknown
 * placeholders are left as they are, so a typo is visible rather than silently dropped.
 */
export function fillTemplate(text: string, values: Record<string, string>) {
  const missing = new Set<string>();
  // {{#key}}…{{/key}}: kept only when the field has a value (e.g. a section just for CertainTeed roofs).
  const sections = text.replace(/\{\{#([a-z_]+)\}\}([\s\S]*?)\{\{\/\1\}\}\n?/g, (whole, key: string, inner: string) => (key in values ? (values[key] ? inner : '') : whole));
  const filled = sections.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key: string) => {
    if (!(key in values)) return whole;
    if (!values[key]) missing.add(FIELD_LABELS.get(key) ?? key);
    return values[key];
  });
  return { text: filled, missing: [...missing] };
}
