import type { Album, DocType, LeadSource, Role, Stage } from '../../shared/constants';

export interface User {
  id: number;
  name: string;
  role: Role;
  active: boolean;
}

export interface SelfUser extends User {
  username: string | null;
  email: string | null;
  mustChangePassword: boolean;
}

/** A user as owners see it in Settings. */
export interface ManagedUser extends User {
  username: string | null;
  email: string | null;
  hasPassword: boolean;
  mustChangePassword: boolean;
  locked: boolean;
  devices: number;
}

export interface Bootstrap {
  user: SelfUser | null;
  companyName: string | null;
  logoUrl: string | null;
  mapsKey: string | null;
  roofMeasure?: boolean;
  mailFrom: string | null;
  /** Set up for "Send from my Outlook" (null = not set up); email = this person's connected mailbox. */
  outlook: { email: string | null } | null;
}

export interface BoardJob {
  id: number;
  stage: Stage;
  stageEnteredAt: string;
  deniedAction: string | null;
  contactId: number;
  homeownerName: string;
  address: string;
  assignedRepId: number;
  repName: string;
  stormTag: string | null;
  leadSource: LeadSource;
  canMove: boolean;
  canUploadPhoto: boolean;
  jobType: 'insurance' | 'retail';
  totalValueCents: number | null;
  contactJobCount: number;
  /** Open "Needs attention" problems on this job. */
  openIssues: number;
}

export interface ContactListItem {
  id: number;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  leadSource: LeadSource;
  stormTag: string | null;
  assignedRepId: number;
  assignedRepName: string;
  archived: boolean;
  properties: { id: number; street: string; city: string; state: string; zip: string; jobs: { id: number; stage: Stage }[] }[];
}

export interface DocumentItem {
  id: number;
  jobId: number;
  type: DocType;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedByName: string;
  createdAt: string;
  address?: string;
}

export interface ContactDetail {
  id: number;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  leadSource: LeadSource;
  stormTag: string | null;
  notes: string | null;
  assignedRepId: number;
  assignedRepName: string;
  archived: boolean;
  canEdit: boolean;
  properties: {
    id: number;
    street: string;
    city: string;
    state: string;
    zip: string;
    lat: number | null;
    lng: number | null;
    jobs: {
      id: number;
      stage: Stage;
      stageEnteredAt: string;
      claimNumber: string | null;
      createdAt: string;
      jobType: 'insurance' | 'retail';
      totalValueCents: number | null;
      paidInFull: boolean;
      crewNames: string[];
    }[];
  }[];
  documents: DocumentItem[];
}

export interface JobDetail {
  id: number;
  propertyId: number;
  stage: Stage;
  stageEnteredAt: string;
  inspectionDate: string | null;
  insuranceCompany: string | null;
  claimNumber: string | null;
  dateOfLoss: string | null;
  adjusterName: string | null;
  adjusterPhone: string | null;
  adjusterMeetingDate: string | null;
  claimDecision: 'approved' | 'denied' | null;
  deniedAction: 're-inspection' | 'appeal' | 'lost' | null;
  buildDate: string | null;
  roofSystem: string | null;
  crewUserIds: number[];
  acvReceived: boolean;
  depreciationReceived: boolean;
  paidInFull: boolean;
  jobType: 'insurance' | 'retail';
  totalValueCents: number | null;
  paidAt: string | null;
  soldAt: string | null;
  contactJobCount: number;
  property: { id: number; street: string; city: string; state: string; zip: string; address: string };
  contact: { id: number; firstName: string; lastName: string; phone: string; email: string | null; assignedRepId: number; assignedRepName: string; archived: boolean };
  history: { id: number; fromStage: Stage | null; toStage: Stage; at: string; userId: number; userName: string }[];
  permissions: { edit: boolean; uploadPhoto: boolean; editPhoto: boolean; manageDocuments: boolean; share: boolean; delete: boolean; invoices: boolean };
  /** Crew only: this is one of their builds (they can mark it complete). */
  crewBuild: boolean;
  /** The crew picked for this job (who builds or built it). */
  crewNames: string[];
}

export interface Issue {
  id: number;
  jobId: number;
  kind: 'leak' | 'install_error' | 'other';
  kindLabel: string;
  description: string;
  status: 'open' | 'fixed';
  assignedToId: number | null;
  assignedToName: string | null;
  createdById: number;
  createdByName: string;
  createdAt: string;
  fixedAt: string | null;
  fixedByName: string | null;
  fixNote: string | null;
  homeownerName: string;
  phone: string;
  address: string;
}

export interface CrewBuild {
  id: number;
  stage: Stage;
  buildDate: string | null;
  stageEnteredAt: string;
  homeownerName: string;
  phone: string;
  address: string;
}

export interface Deposit {
  id: number;
  jobId: number;
  amountCents: number;
  description: string | null;
  status: 'open' | 'pending' | 'paid' | 'failed' | 'canceled';
  method: string | null;
  methodLabel: string | null;
  paidAt: string | null;
  createdAt: string;
  createdByName: string;
  payPath: string;
  payUrl: string | null;
}

export interface PhotoItem {
  id: number;
  jobId: number;
  album: Album;
  takenAt: string;
  lat: number | null;
  lng: number | null;
  takenByUserId: number;
  takenByName: string;
  caption: string | null;
  originalPhotoId: number | null;
  width: number | null;
  height: number | null;
  fileName: string;
  mimeType: string;
  source: string;
  createdAt: string;
  tags: string[];
}

export interface FeedPhoto extends PhotoItem {
  address: string;
  homeownerName: string;
}

export interface ShareLinkItem {
  id: number;
  jobId: number;
  token: string;
  path: string;
  scope: 'all' | 'selected';
  photoCount: number | null;
  active: boolean;
  createdAt: string;
  createdByName: string;
}

export interface Settings {
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyWebsite: string;
  logoUrl: string | null;
}

export interface DuplicateMatch {
  id: number;
  name: string;
  phone: string;
  address: string | null;
  archived: boolean;
  reasons: ('phone' | 'address')[];
  inFileRow?: number;
}

export interface RevenueSplit {
  insuranceCents: number;
  retailCents: number;
  totalCents: number;
  jobs: number;
}

export interface Revenue {
  year: number;
  period: 'year' | 'quarter' | 'all';
  quarter: number | null;
  from: string | null;
  to: string | null;
  company: RevenueSplit | null;
  reps: (RevenueSplit & { id: number; name: string; active: boolean })[];
  missingValue: number;
  /** The current calendar quarter, like "Q4 2026", and who has the most revenue in it (more than one name on a tie; empty when nobody has any yet). */
  leadingQuarter: string;
  leaders: string[];
}

export interface NoteTask {
  id: number;
  assigneeId: number;
  assigneeName: string;
  assigneeUsername: string;
  completedAt: string | null;
}

export interface Note {
  id: number;
  jobId: number;
  body: string;
  createdAt: string;
  authorId: number;
  authorName: string;
  tasks: NoteTask[];
  unknownMentions?: string[];
}

export interface Mentionable {
  id: number;
  name: string;
  username: string;
  role: string;
}

export interface Reminders {
  tasks: { id: number; noteId: number; noteBody: string; createdAt: string; authorName: string; self: boolean; jobId: number; homeownerName: string; street: string }[];
  updates: {
    id: number;
    kind: 'mention' | 'task_done';
    createdAt: string;
    read: boolean;
    taskId: number;
    noteId: number;
    noteSnippet: string;
    byName: string;
    jobId: number;
    homeownerName: string;
    street: string;
  }[];
  unreadUpdates: number;
}

export interface InvoiceItem {
  key: string;
  title: string;
  description: string;
  amountCents: number;
}

export interface Invoice {
  id: number;
  jobId: number;
  number: number;
  issuedOn: string;
  items: InvoiceItem[];
  depositCents: number | null;
  finalKind: 'due' | 'paid';
  finalCents: number;
  finalIsAuto: boolean;
  totalCents: number;
  notes: string | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  sentVia: string | null;
  sentTo: string | null;
  publicPath: string;
  amountDueCents: number;
  /** The homeowner's "Pay now" link; null when Stripe isn't connected or nothing is due. */
  payPath: string | null;
  payMethods: 'bank' | 'bank_card';
  payments: { id: number; amountCents: number; method: string | null; methodLabel: string; status: 'pending' | 'paid' | 'failed'; paidAt: string | null; createdAt: string }[];
}
