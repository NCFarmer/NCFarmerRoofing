import { sqliteTable, integer, text, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import { ALBUMS, DOC_TYPES, ISSUE_KINDS, LEAD_SOURCES, ROLES, STAGES } from '../../shared/constants';

const now = () => new Date().toISOString();

// Every table has id, createdAt and updatedAt (spec section 4).
const base = {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
};

export const users = sqliteTable(
  'users',
  {
    ...base,
    name: text('name').notNull(),
    role: text('role', { enum: ROLES }).notNull(),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    // Sign-in. Username is unique (lower case); email may be shared by several people.
    username: text('username'),
    email: text('email'),
    passwordHash: text('password_hash'),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' }).notNull().default(false),
    failedLogins: integer('failed_logins').notNull().default(0),
    lockedUntil: text('locked_until'),
  },
  (t) => [uniqueIndex('users_username').on(t.username)],
);

/** One row per signed-in device. The cookie holds a random token; only its SHA-256 is stored. */
export const sessions = sqliteTable(
  'sessions',
  {
    ...base,
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    userAgent: text('user_agent'),
  },
  (t) => [uniqueIndex('sessions_token').on(t.tokenHash), index('sessions_user').on(t.userId)],
);

export const contacts = sqliteTable(
  'contacts',
  {
    ...base,
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    phone: text('phone').notNull(),
    // Digits only, last 10: used for search and duplicate matching.
    phoneKey: text('phone_key').notNull(),
    email: text('email'),
    leadSource: text('lead_source', { enum: LEAD_SOURCES }).notNull(),
    stormTag: text('storm_tag'),
    notes: text('notes'),
    assignedRepId: integer('assigned_rep_id')
      .notNull()
      .references(() => users.id),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('contacts_phone_key').on(t.phoneKey), index('contacts_rep').on(t.assignedRepId)],
);

export const properties = sqliteTable(
  'properties',
  {
    ...base,
    contactId: integer('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    street: text('street').notNull(),
    city: text('city').notNull(),
    state: text('state').notNull(),
    zip: text('zip').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    // Normalized street, used for duplicate matching.
    streetKey: text('street_key').notNull(),
  },
  (t) => [index('properties_contact').on(t.contactId), index('properties_street_key').on(t.streetKey)],
);

export const jobs = sqliteTable(
  'jobs',
  {
    ...base,
    propertyId: integer('property_id')
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    stage: text('stage', { enum: STAGES }).notNull().default('new_lead'),
    stageEnteredAt: text('stage_entered_at').notNull().$defaultFn(now),
    inspectionDate: text('inspection_date'),
    insuranceCompany: text('insurance_company'),
    claimNumber: text('claim_number'),
    dateOfLoss: text('date_of_loss'),
    adjusterName: text('adjuster_name'),
    adjusterPhone: text('adjuster_phone'),
    adjusterMeetingDate: text('adjuster_meeting_date'),
    claimDecision: text('claim_decision', { enum: ['approved', 'denied'] }),
    deniedAction: text('denied_action', { enum: ['re-inspection', 'appeal', 'lost'] }),
    buildDate: text('build_date'),
    roofSystem: text('roof_system'), // for the warranty certificate, e.g. "CertainTeed Landmark, Weathered Wood"
    // JSON array of user ids.
    crewUserIds: text('crew_user_ids').notNull().default('[]'),
    acvReceived: integer('acv_received', { mode: 'boolean' }).notNull().default(false),
    depreciationReceived: integer('depreciation_received', { mode: 'boolean' }).notNull().default(false),
    paidInFull: integer('paid_in_full', { mode: 'boolean' }).notNull().default(false),
    // Revenue: a job's value counts on soldAt (see below). paidAt is only the day it was paid off.
    jobType: text('job_type', { enum: ['insurance', 'retail'] }).notNull().default('insurance'),
    totalValueCents: integer('total_value_cents'),
    paidAt: text('paid_at'),
    // The day the deposit came in / the job was scheduled (YYYY-MM-DD): the job's value counts toward revenue on this date.
    soldAt: text('sold_at'),
  },
  (t) => [index('jobs_property').on(t.propertyId), index('jobs_stage').on(t.stage)],
);

export const stageChanges = sqliteTable(
  'stage_changes',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    // Null only on the row written when the job is created.
    fromStage: text('from_stage', { enum: STAGES }),
    toStage: text('to_stage', { enum: STAGES }).notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    at: text('at').notNull().$defaultFn(now),
  },
  (t) => [index('stage_changes_job').on(t.jobId)],
);

export const photos = sqliteTable(
  'photos',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    album: text('album', { enum: ALBUMS }).notNull(),
    fileKey: text('file_key').notNull(),
    thumbKey: text('thumb_key').notNull(),
    displayKey: text('display_key').notNull(),
    mimeType: text('mime_type').notNull(),
    fileName: text('file_name').notNull(),
    width: integer('width'),
    height: integer('height'),
    takenAt: text('taken_at').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    takenByUserId: integer('taken_by_user_id')
      .notNull()
      .references(() => users.id),
    caption: text('caption'),
    originalPhotoId: integer('original_photo_id'),
    // 'camera' (taken in the app) or 'roll' (picked from the device); 'markup' and 'copy' for derived photos.
    source: text('source').notNull(),
    // Set by the device's upload queue so a retried upload is never stored twice.
    clientId: text('client_id'),
  },
  (t) => [
    index('photos_job').on(t.jobId),
    index('photos_taken_at').on(t.takenAt),
    uniqueIndex('photos_client_id').on(t.clientId),
  ],
);

export const photoTags = sqliteTable(
  'photo_tags',
  {
    ...base,
    photoId: integer('photo_id')
      .notNull()
      .references(() => photos.id, { onDelete: 'cascade' }),
    tag: text('tag').notNull(),
  },
  (t) => [uniqueIndex('photo_tags_unique').on(t.photoId, t.tag)],
);

export const documents = sqliteTable(
  'documents',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    type: text('type', { enum: DOC_TYPES }).notNull(),
    fileKey: text('file_key').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer('size').notNull(),
    uploadedByUserId: integer('uploaded_by_user_id')
      .notNull()
      .references(() => users.id),
  },
  (t) => [index('documents_job').on(t.jobId)],
);

export const shareLinks = sqliteTable(
  'share_links',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    // JSON array of photo ids, or null for "all photos on the job".
    photoIds: text('photo_ids'),
    createdByUserId: integer('created_by_user_id')
      .notNull()
      .references(() => users.id),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
  },
  (t) => [uniqueIndex('share_links_token').on(t.token)],
);

export const settings = sqliteTable(
  'settings',
  {
    ...base,
    key: text('key').notNull(),
    value: text('value'),
  },
  (t) => [uniqueIndex('settings_key').on(t.key)],
);

/** A note on a job (like Pipedrive's notes). @username mentions in the body become tasks. */
export const notes = sqliteTable(
  'notes',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    authorId: integer('author_id')
      .notNull()
      .references(() => users.id),
    body: text('body').notNull(),
  },
  (t) => [index('notes_job').on(t.jobId)],
);

/** One per person @-mentioned in a note. Open until that person marks it complete. */
export const tasks = sqliteTable(
  'tasks',
  {
    ...base,
    noteId: integer('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    assigneeId: integer('assignee_id')
      .notNull()
      .references(() => users.id),
    completedAt: text('completed_at'),
  },
  (t) => [uniqueIndex('tasks_note_assignee').on(t.noteId, t.assigneeId), index('tasks_assignee').on(t.assigneeId)],
);

/** What shows in Reminders and is sent to phones: "mentioned you" and "completed your task". */
export const notifications = sqliteTable(
  'notifications',
  {
    ...base,
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['mention', 'task_done'] }).notNull(),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    readAt: text('read_at'),
  },
  (t) => [index('notifications_user').on(t.userId)],
);

/** A phone or computer that accepted notifications (Web Push). */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    ...base,
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Signing that device out (or an owner's "Sign out everywhere") also stops its notifications.
    sessionId: integer('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
  },
  (t) => [uniqueIndex('push_endpoint').on(t.endpoint)],
);

/** A simple invoice for a job. Items are stored as JSON: [{ key, title, description, amountCents }]. */
export const invoices = sqliteTable(
  'invoices',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    issuedOn: text('issued_on').notNull(),
    items: text('items').notNull().default('[]'),
    depositCents: integer('deposit_cents'),
    finalKind: text('final_kind', { enum: ['due', 'paid'] }).notNull().default('due'),
    finalCents: integer('final_cents'),
    notes: text('notes'),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    /** For the "view invoice" link in the email; the invoice can be opened without signing in. */
    token: text('token').notNull(),
    sentAt: text('sent_at'),
    sentVia: text('sent_via'),
    sentTo: text('sent_to'),
  },
  (t) => [uniqueIndex('invoices_number').on(t.number), uniqueIndex('invoices_token').on(t.token), index('invoices_job').on(t.jobId)],
);

/**
 * Online payments of an invoice through Stripe Checkout, one row per checkout the homeowner finished.
 * Card payments are 'paid' right away; bank transfers (ACH) are 'pending' for a few days, then 'paid' or 'failed'.
 */
export const payments = sqliteTable(
  'payments',
  {
    ...base,
    invoiceId: integer('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    /** Stripe Checkout Session id (cs_...). */
    sessionId: text('session_id').notNull(),
    amountCents: integer('amount_cents').notNull(),
    /** 'card' or 'us_bank_account' (as Stripe names them). */
    method: text('method'),
    status: text('status', { enum: ['pending', 'paid', 'failed'] }).notNull(),
    paidAt: text('paid_at'),
  },
  (t) => [uniqueIndex('payments_session').on(t.sessionId), index('payments_invoice').on(t.invoiceId)],
);

/** Email templates (Settings). {{field}} placeholders are filled from the job and contact. */
export const emailTemplates = sqliteTable('email_templates', {
  ...base,
  name: text('name').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
});

/** Every email sent from the CRM, or opened in Outlook/Gmail/etc. or copied from it, for the contact's history. */
export const emailLog = sqliteTable(
  'email_log',
  {
    ...base,
    contactId: integer('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    jobId: integer('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    toAddress: text('to_address'),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** crm (sent by the CRM), outlook365, outlookcom, outlookapp, gmail, mailapp, copy */
    via: text('via').notNull(),
    templateName: text('template_name'),
    attachment: text('attachment'),
    sentById: integer('sent_by_id')
      .notNull()
      .references(() => users.id),
  },
  (t) => [index('email_log_contact').on(t.contactId)],
);

/** A person's connected Outlook (Microsoft 365) mailbox. The refresh token is stored encrypted. */
export const microsoftAccounts = sqliteTable(
  'microsoft_accounts',
  {
    ...base,
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    displayName: text('display_name'),
    refreshTokenEnc: text('refresh_token_enc').notNull(),
  },
  (t) => [uniqueIndex('microsoft_accounts_user').on(t.userId)],
);

/** "Needs attention": a leak, installation error or other problem on a job, for the crew to fix. */
export const issues = sqliteTable(
  'issues',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ISSUE_KINDS }).notNull(),
    description: text('description').notNull(),
    /** The crew member who should fix it; null = any crew. */
    assignedToId: integer('assigned_to_id').references(() => users.id),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: ['open', 'fixed'] }).notNull().default('open'),
    fixedAt: text('fixed_at'),
    fixedById: integer('fixed_by_id').references(() => users.id),
    fixNote: text('fix_note'),
  },
  (t) => [index('issues_job').on(t.jobId), index('issues_status').on(t.status)],
);

/**
 * A deposit pay link for a job (Stripe Checkout, like invoices). One link = one payment:
 * open (not paid yet), pending (bank transfer clearing), paid, failed, or canceled.
 */
export const deposits = sqliteTable(
  'deposits',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    amountCents: integer('amount_cents').notNull(),
    description: text('description'),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: ['open', 'pending', 'paid', 'failed', 'canceled'] }).notNull().default('open'),
    sessionId: text('session_id'),
    method: text('method'),
    paidAt: text('paid_at'),
  },
  (t) => [uniqueIndex('deposits_token').on(t.token), index('deposits_job').on(t.jobId)],
);

/**
 * Estimates sent to homeowners to sign online. Items are JSON ({ title, description, amountCents }[]).
 * draft (being written) -> sent (link emailed or copied) -> signed (homeowner signed; the signed PDF
 * is in the job's Files) or void. The signature is a PNG (base64) kept for the signed copy.
 */
export const estimates = sqliteTable(
  'estimates',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    template: text('template').notNull(),
    title: text('title').notNull(),
    items: text('items').notNull().default('[]'),
    notes: text('notes'),
    color: text('color'),
    repId: integer('rep_id').references(() => users.id, { onDelete: 'set null' }),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: ['draft', 'sent', 'signed', 'void'] }).notNull().default('draft'),
    token: text('token').notNull(),
    sentAt: text('sent_at'),
    sentTo: text('sent_to'),
    viewedAt: text('viewed_at'),
    signedAt: text('signed_at'),
    signedName: text('signed_name'),
    signedEmail: text('signed_email'),
    signedIp: text('signed_ip'),
    signedUa: text('signed_ua'),
    signature: text('signature'),
    signedDocumentId: integer('signed_document_id').references(() => documents.id, { onDelete: 'set null' }),
  },
  (t) => [uniqueIndex('estimates_token').on(t.token), uniqueIndex('estimates_number').on(t.number), index('estimates_job').on(t.jobId)],
);
export type Estimate = typeof estimates.$inferSelect;

/**
 * Work order agreements (insurance jobs): the company's one-page form, filled in from the job and
 * signed online by the homeowner. `fields` holds what's printed on the form (JSON, see shared/workOrders.ts).
 */
export const workOrders = sqliteTable(
  'work_orders',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    fields: text('fields').notNull().default('{}'),
    repId: integer('rep_id').references(() => users.id, { onDelete: 'set null' }),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: ['draft', 'sent', 'signed', 'void'] }).notNull().default('draft'),
    token: text('token').notNull(),
    sentAt: text('sent_at'),
    sentTo: text('sent_to'),
    viewedAt: text('viewed_at'),
    signedAt: text('signed_at'),
    signedName: text('signed_name'),
    signedIp: text('signed_ip'),
    signedUa: text('signed_ua'),
    signedDocumentId: integer('signed_document_id').references(() => documents.id, { onDelete: 'set null' }),
  },
  (t) => [uniqueIndex('work_orders_token').on(t.token), index('work_orders_job').on(t.jobId)],
);
export type WorkOrder = typeof workOrders.$inferSelect;

/** Quarterly Excel reports, made automatically when a quarter ends (or by an owner). One per quarter. */
export const reports = sqliteTable(
  'reports',
  {
    ...base,
    /** "2026-Q4" */
    period: text('period').notNull(),
    fileKey: text('file_key').notNull(),
    size: integer('size').notNull(),
    madeAt: text('made_at').notNull(),
  },
  (t) => [uniqueIndex('reports_period').on(t.period)],
);

/**
 * Automatic emails when a job moves into a stage (Settings → Automatic emails). One per job and
 * stage, ever: pending (waiting a few minutes in case the move was a mistake), then sent,
 * skipped (with the reason) or failed.
 */
export const autoEmails = sqliteTable(
  'auto_emails',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    stage: text('stage', { enum: STAGES }).notNull(),
    templateId: integer('template_id').notNull(),
    status: text('status', { enum: ['pending', 'sent', 'skipped', 'failed'] }).notNull().default('pending'),
    sendAfter: text('send_after').notNull(),
    movedById: integer('moved_by_id').notNull(),
    detail: text('detail'),
  },
  (t) => [uniqueIndex('auto_emails_job_stage').on(t.jobId, t.stage), index('auto_emails_status').on(t.status)],
);

export type User = typeof users.$inferSelect;
export type AutoEmail = typeof autoEmails.$inferSelect;
export type Report = typeof reports.$inferSelect;
export type Issue = typeof issues.$inferSelect;
export type Deposit = typeof deposits.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type ShareLink = typeof shareLinks.$inferSelect;
