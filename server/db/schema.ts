import { sqliteTable, integer, text, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import { ALBUMS, DOC_TYPES, LEAD_SOURCES, ROLES, STAGES } from '../../shared/constants';

const now = () => new Date().toISOString();

// Every table has id, createdAt and updatedAt (spec section 4).
const base = {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: text('created_at').notNull().$defaultFn(now),
  updatedAt: text('updated_at').notNull().$defaultFn(now).$onUpdateFn(now),
};

export const users = sqliteTable('users', {
  ...base,
  name: text('name').notNull(),
  role: text('role', { enum: ROLES }).notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
});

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
    // JSON array of user ids.
    crewUserIds: text('crew_user_ids').notNull().default('[]'),
    acvReceived: integer('acv_received', { mode: 'boolean' }).notNull().default(false),
    depreciationReceived: integer('depreciation_received', { mode: 'boolean' }).notNull().default(false),
    paidInFull: integer('paid_in_full', { mode: 'boolean' }).notNull().default(false),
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

export type User = typeof users.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type ShareLink = typeof shareLinks.$inferSelect;
