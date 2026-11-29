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
  'inspection_scheduled',
  'inspection_complete',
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
export const STAGE_LABELS: Record<Stage, string> = {
  new_lead: 'New lead',
  inspection_scheduled: 'Inspection scheduled',
  inspection_complete: 'Inspection complete',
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
  other: 'Other',
};

export const SEED_USERS: { name: string; role: Role }[] = [
  { name: 'Nicholas Falk', role: 'owner' },
  { name: 'David McPherson', role: 'owner' },
  { name: 'Paxton Merriss', role: 'rep' },
];

export const DEFAULT_COMPANY_NAME = 'NC Farmer Roofing';
