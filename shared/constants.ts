// Shared between the server and the front end. Keys are stored in the database;
// labels are only for display, so they can be renamed without a migration.

export const ROLES = ['owner', 'rep', 'office', 'crew'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  rep: 'Sales rep',
  office: 'Office',
  crew: 'Crew',
};

export const LEAD_SOURCES = ['referral', 'door_knock', 'storm_canvass', 'online', 'other'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  referral: 'Referral',
  door_knock: 'Door knock',
  storm_canvass: 'Storm canvass',
  online: 'Online',
  other: 'Other',
};

export const MAIN_STAGES = [
  'new_lead',
  'follow_up_soon',
  'agreement_signed',
  'claim_filed',
  'adjuster_meeting_scheduled',
  'claim_decision',
  'scope_received',
  'supplements_submitted',
  'acv_received',
  'job_scheduled',
  'build_complete',
  'completion_docs_sent',
  'depreciation_received',
  'paid_in_full',
] as const;
export const SIDE_STAGES = ['closed_no_damage', 'denied', 'closed_lost'] as const;
export const STAGES = [...MAIN_STAGES, ...SIDE_STAGES] as const;
export type Stage = (typeof STAGES)[number];
// Stages that were removed from the board. Their names stay so old stage history still reads properly.
const RETIRED_STAGE_LABELS = {
  inspection_scheduled: 'Inspection scheduled',
  inspection_complete: 'Inspection complete',
};
export const STAGE_LABELS: Record<Stage, string> = {
  ...RETIRED_STAGE_LABELS,
  new_lead: 'New lead',
  follow_up_soon: 'Follow up soon',
  agreement_signed: 'Agreement signed',
  claim_filed: 'Claim filed',
  adjuster_meeting_scheduled: 'Adjuster meeting scheduled',
  claim_decision: 'Claim decision',
  scope_received: 'Scope received',
  supplements_submitted: 'Supplements submitted',
  acv_received: 'ACV check received',
  job_scheduled: 'Job scheduled',
  build_complete: 'Build complete',
  completion_docs_sent: 'Completion docs sent',
  depreciation_received: 'Depreciation received',
  paid_in_full: 'Paid in full / Closed',
  closed_no_damage: 'Closed: no damage',
  denied: 'Denied',
  closed_lost: 'Closed: lost',
};

export const CLAIM_DECISIONS = ['approved', 'denied'] as const;
export const DENIED_ACTIONS = ['re-inspection', 'appeal', 'lost'] as const;
export type DeniedAction = (typeof DENIED_ACTIONS)[number];

export const ALBUMS = ['inspection', 'adjuster_meeting', 'build', 'completion'] as const;
export type Album = (typeof ALBUMS)[number];
export const ALBUM_LABELS: Record<Album, string> = {
  inspection: 'Inspection',
  adjuster_meeting: 'Adjuster meeting',
  build: 'Build',
  completion: 'Completion',
};

export const PHOTO_TAGS = [
  'hail damage',
  'wind damage',
  'shingles',
  'flashing',
  'gutters',
  'vents',
  'before',
  'during',
  'after',
] as const;
export type PhotoTag = (typeof PHOTO_TAGS)[number];

export const DOC_TYPES = [
  'signed_agreement',
  'insurance_scope',
  'supplement',
  'certificate_of_completion',
  'permit',
  'material_order',
  'invoice',
  'warranty',
  'photos',
  'other',
] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const DOC_TYPE_LABELS: Record<DocType, string> = {
  signed_agreement: 'Signed agreement',
  insurance_scope: 'Insurance scope',
  supplement: 'Supplement',
  certificate_of_completion: 'Certificate of completion',
  permit: 'Permit',
  material_order: 'Material order',
  invoice: 'Invoice',
  warranty: 'Warranty certificate',
  photos: 'Photos (PDF)',
  other: 'Other',
};

export const SEED_USERS: { name: string; role: Role }[] = [
  { name: 'Nicholas Falk', role: 'owner' },
  { name: 'David McPherson', role: 'owner' },
  { name: 'Paxton Merriss', role: 'rep' },
];

export const DEFAULT_COMPANY_NAME = 'NC Farmer Roofing';
/** Filled in on first start (and wherever still empty); owners can change them in Settings. */
export const DEFAULT_COMPANY = {
  companyName: DEFAULT_COMPANY_NAME,
  companyAddress: '801 Hadley Rd, Raleigh, NC 27610',
  companyPhone: '919-691-5444',
  companyWebsite: 'NCFarmerRoofing.com',
} as const;

export const JOB_TYPES = ['insurance', 'retail'] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_TYPE_LABELS: Record<JobType, string> = { insurance: 'Insurance', retail: 'Retail' };

/** Stages from Build complete onward: shown green on the jobs map. */
/** Reaching one of these means the deposit is in and the job is sold: its value starts counting toward revenue. */
export const SOLD_STAGES: readonly Stage[] = ['job_scheduled', 'build_complete', 'completion_docs_sent', 'depreciation_received', 'paid_in_full'];
export const BUILT_STAGES: readonly Stage[] = ['build_complete', 'completion_docs_sent', 'depreciation_received', 'paid_in_full'];
/** Jobs that ended without a build (denied claims included): shown grey on the jobs map. */
export const CLOSED_STAGES: readonly Stage[] = ['closed_no_damage', 'denied', 'closed_lost'];

/** Crew see only jobs in these stages (and jobs with a problem for them to fix). */
export const CREW_STAGES: readonly Stage[] = ['job_scheduled', 'build_complete'];

/** "Needs attention" problems on a job. */
export const ISSUE_KINDS = ['leak', 'install_error', 'other'] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];
export const ISSUE_KIND_LABELS: Record<IssueKind, string> = { leak: 'Leak', install_error: 'Installation error', other: 'Other' };

export type MapStatus = 'built' | 'open' | 'warm' | 'closed';
/** One marker per house: green if any job there reached Build complete, else blue if any is in progress, else orange for a warm lead (Follow up soon), else grey. */
export function mapStatus(stages: readonly string[]): MapStatus {
  if (stages.some((s) => (BUILT_STAGES as readonly string[]).includes(s))) return 'built';
  if (stages.some((s) => s !== 'follow_up_soon' && !(CLOSED_STAGES as readonly string[]).includes(s))) return 'open';
  if (stages.includes('follow_up_soon')) return 'warm';
  return 'closed';
}

/**
 * What can go on an invoice. Each heading comes with a short, general description (editable on the
 * invoice) so it fits most jobs; the cost is entered per invoice.
 */
export const INVOICE_ITEMS = [
  {
    key: 'roof_replacement',
    title: 'Full roof replacement, tear-off, disposal and site protection',
    description:
      'Tear-off of existing roofing to the deck; disposal of all debris; protection of landscaping, siding and property during work. Install new underlayment, drip edge, flashing, ventilation and shingles per manufacturer specifications. Magnetic sweep and final clean-up.',
  },
  {
    key: 'roof_repair',
    title: 'Roof repair',
    description: 'Repair of the damaged roof area(s), including replacement of affected shingles, underlayment, flashing and sealants as needed.',
  },
  {
    key: 'gutters',
    title: 'Gutters / downspouts',
    description: 'Remove and replace gutters and downspouts, including hangers, end caps, outlets, elbows and haul-away of old materials as needed.',
  },
  {
    key: 'interior',
    title: 'Interior work',
    description: 'Interior repairs related to the project, such as drywall, ceiling, insulation, texture and paint as needed.',
  },
  {
    key: 'siding',
    title: 'Siding replacement',
    description: 'Remove and replace siding, including house wrap, trim, corners and accessories as needed; disposal of old materials.',
  },
  {
    key: 'soffit_fascia',
    title: 'Soffit / fascia replacement',
    description: 'Remove and replace soffit and fascia, including vents, trim and wrap as needed.',
  },
  {
    key: 'osb_decking',
    title: 'OSB (roof decking) replacement',
    description: 'Replace damaged or deteriorated roof decking (OSB) as needed.',
  },
  { key: 'other', title: 'Other', description: '' },
] as const;
export type InvoiceItemKey = (typeof INVOICE_ITEMS)[number]['key'];

/** Fill-in fields for email templates: {{key}} in a template is replaced with the customer's details. */
/** The roof systems NC Farmer Roofing installs: printed as-is on the warranty certificate. */
export const ROOF_SYSTEMS = ['CertainTeed Lifetime Architectural Shingle Roof System', 'JD Metal Standing Seam Metal Roof System'] as const;
/** A job with no roof system chosen is a CertainTeed roof (so its warranty still goes out). */
export const DEFAULT_ROOF_SYSTEM = ROOF_SYSTEMS[0];

export const EMAIL_FIELDS = [
  { key: 'first_name', label: 'Homeowner first name', example: 'Bob' },
  { key: 'last_name', label: 'Homeowner last name', example: 'Smith' },
  { key: 'full_name', label: 'Homeowner full name', example: 'Bob Smith' },
  { key: 'email', label: 'Homeowner email', example: 'bob@example.com' },
  { key: 'phone', label: 'Homeowner phone', example: '(919) 555-0101' },
  { key: 'address', label: 'Property address', example: '6100 Beale Loop, Raleigh, NC 27616' },
  { key: 'street', label: 'Property street', example: '6100 Beale Loop' },
  { key: 'city', label: 'Property city', example: 'Raleigh' },
  { key: 'job_number', label: 'Job number', example: '12' },
  { key: 'stage', label: 'Job stage', example: 'Inspection scheduled' },
  { key: 'insurance_company', label: 'Insurance company', example: 'State Farm' },
  { key: 'claim_number', label: 'Claim number', example: 'SF-12345' },
  { key: 'date_of_loss', label: 'Date of loss', example: 'May 14, 2026' },
  { key: 'inspection_date', label: 'Inspection date and time', example: 'Tuesday, June 2 at 9:30 AM' },
  { key: 'adjuster_name', label: 'Adjuster name', example: 'Alex Adjuster' },
  { key: 'adjuster_meeting', label: 'Adjuster meeting date and time', example: 'Wednesday, June 10 at 2:00 PM' },
  { key: 'build_date', label: 'Build date', example: 'Wednesday, July 1' },
  { key: 'roof_system', label: 'Roof system', example: 'CertainTeed Lifetime Architectural Shingle Roof System' },
  { key: 'certainteed', label: 'CertainTeed roof? Put text between {{#certainteed}} and {{/certainteed}} to include it only for CertainTeed roofs', example: 'yes' },
  { key: 'jd_metal', label: 'JD Metal roof? Put text between {{#jd_metal}} and {{/jd_metal}} to include it only for JD Metal roofs', example: 'yes' },
  { key: 'job_value', label: 'Total job value', example: '$14,500.00' },
  { key: 'rep_name', label: 'Assigned rep name', example: 'Paxton Merriss' },
  { key: 'my_name', label: 'Your name (the sender)', example: 'Nicholas Falk' },
  { key: 'my_email', label: 'Your email', example: 'nicholas@example.com' },
  { key: 'company_name', label: 'Company name', example: 'NC Farmer Roofing' },
  { key: 'company_phone', label: 'Company phone', example: '(919) 691-5444' },
  { key: 'company_website', label: 'Company website', example: 'NCFarmerRoofing.com' },
  { key: 'company_address', label: 'Company address', example: '801 Hadley Rd, Raleigh, NC 27610' },
  { key: 'today', label: "Today's date", example: 'December 4, 2026' },
] as const;
export type EmailFieldKey = (typeof EMAIL_FIELDS)[number]['key'];

/** Starting templates (made once, on first start; owners can change or delete them). */
export const STARTER_EMAIL_TEMPLATES = [
  {
    name: 'Welcome and next steps',
    subject: 'Welcome to NC Farmer Roofing: your next steps',
    body: `Hey {{first_name}}!

Thank you for choosing NC Farmer Roofing! We are a locally owned and operated, CertainTeed ShingleMaster Certified roofing company committed to providing quality workmanship, excellent communication, and a smooth insurance restoration process.

Next Steps:

Let us know as soon as your insurance adjuster is scheduled to inspect your roof. This is a very important step!
We will meet with your adjuster on-site and submit our inspection reports, photos, and roof measurements.
Once you receive your insurance estimate, please forward it to our team for review.

We’ll be here to guide you throughout the entire process and answer any questions along the way.

Thank you for trusting NC Farmer Roofing. We look forward to working with you!

NC Farmer Roofing LLC
CertainTeed ShingleMaster Certified Contractor`,
  },
  {
    name: 'Inspection scheduled',
    subject: 'Your roof inspection with {{company_name}}',
    body: `Hi {{first_name}},

Thank you for choosing {{company_name}}. Your free roof inspection at {{address}} is scheduled for {{inspection_date}}.

We'll check the roof, gutters, siding and windows for storm damage and walk you through what we find. You don't need to be home for the outside inspection, but we're always happy to meet you.

If you need a different time, just reply to this email or call us at {{company_phone}}.

Thank you,
{{my_name}}
{{company_name}}
{{company_phone}} · {{company_website}}`,
  },
  {
    name: 'Adjuster meeting confirmation',
    subject: 'Adjuster meeting for {{street}}',
    body: `Hi {{first_name}},

This is a reminder that the insurance adjuster ({{adjuster_name}}) is coming to {{address}} on {{adjuster_meeting}} for claim {{claim_number}} with {{insurance_company}}.

{{my_name}} from our team will be there to meet the adjuster and point out the damage, so you don't need to be on the roof or do anything to prepare.

Questions? Reply to this email or call {{company_phone}}.

Thank you,
{{my_name}}
{{company_name}}`,
  },
  {
    name: 'Work scheduled',
    subject: 'Your project at {{street}} is scheduled',
    body: `Hi {{first_name}},

Good news: your project at {{address}} is scheduled to start on {{build_date}}.

On the day, our crew will protect your landscaping and property, complete the work, and clean up when we're done. Please move vehicles out of the driveway and keep pets indoors while we work.

If anything changes because of weather, we'll let you know right away. Questions? Call {{company_phone}}.

Thank you,
{{my_name}}
{{company_name}}`,
  },
  {
    // Written to go with an invoice: pick it as the message under "Send invoice".
    name: 'Final invoice and Google review',
    subject: 'Your final invoice from NC Farmer Roofing',
    body: `Hey {{first_name}}!

Thank you for trusting NC Farmer Roofing with your home! We truly appreciate your business and hope you’re happy with your new roof and the service our team provided.

Attached is your final invoice for your records.

As a small, locally owned business, Google reviews make a huge difference in helping us grow and serve more homeowners in our community. If you have a moment, we would greatly appreciate you sharing your experience with us!

⭐ Leave us a Google review:
https://g.page/r/CbNNOpmRDmDuEAE/review

If you ever have any questions or need anything in the future, please don’t hesitate to reach out. We stand behind our work and are always happy to help!

Thank you again for supporting our local business!

NC Farmer Roofing LLC
CertainTeed ShingleMaster Certified Contractor
NCFarmerRoofing.com`,
  },
  {
    // Sent with the warranty certificate attached (Settings → Email sending → Paid in full / Closed).
    name: 'Your workmanship warranty',
    subject: 'Your NC Farmer Roofing workmanship warranty',
    body: `Hey {{first_name}}!

Congratulations on your new roof, and thank you again for choosing NC Farmer Roofing!

Attached is your Limited Lifetime Workmanship Warranty certificate for {{address}}. Please keep it with your home records. It covers our workmanship for as long as you own your home, and it can be transferred one time if you sell.

If you ever notice a leak or anything that doesn't look right, just reply to this email or give us a call at {{company_phone}}, and we'll take care of you.

{{#certainteed}}NEW ROOF? REGISTER YOUR CERTAINTEED MANUFACTURER WARRANTY
This part is only for a full roof replacement. If we did gutters, a repair or other work for you, you can skip it.

Please register within 60 days of your roof installation:
1. Go to https://certainteed.my.site.com/Warranty/s/claimregistrationhome?language=en_US
2. Click "Register Product".
3. Type in your information.
4. Type in your address.
5. Choose "Landmark 50".
6. Choose "Full roof replacement".
7. Under "Supporting Documents", upload your installation agreement.

If you have any questions about registering, just contact us. We're happy to help.
{{/certainteed}}
If you were happy with your experience, a Google review would mean a lot to our small, locally owned business:
https://g.page/r/CbNNOpmRDmDuEAE/review

Thank you for supporting our local business!

NC Farmer Roofing LLC
CertainTeed ShingleMaster Certified Contractor
NCFarmerRoofing.com`,
  },
  {
    name: 'Following up',
    subject: 'Checking in from NC Farmer Roofing',
    body: `Hey {{first_name}}!

I just wanted to follow up and see if you had any updates or questions for our team.

We understand that things can get busy, so we wanted to check in and see if there’s anything we can do to help move things along.

Feel free to reply to this email or give us a call at your convenience. We’re always happy to help!

We look forward to hearing from you!

NC Farmer Roofing LLC
CertainTeed ShingleMaster Certified Contractor
NCFarmerRoofing.com`,
  },
] as const;
