import type { Album, DocType, LeadSource, Role, Stage } from '../../shared/constants';

export interface User {
  id: number;
  name: string;
  role: Role;
  active: boolean;
}

export interface Bootstrap {
  needSitePassword: boolean;
  user: User | null;
  companyName: string | null;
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
    jobs: { id: number; stage: Stage; stageEnteredAt: string; claimNumber: string | null; createdAt: string }[];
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
  crewUserIds: number[];
  acvReceived: boolean;
  depreciationReceived: boolean;
  paidInFull: boolean;
  property: { id: number; street: string; city: string; state: string; zip: string; address: string };
  contact: { id: number; firstName: string; lastName: string; phone: string; assignedRepId: number; assignedRepName: string; archived: boolean };
  history: { id: number; fromStage: Stage | null; toStage: Stage; at: string; userId: number; userName: string }[];
  permissions: { edit: boolean; uploadPhoto: boolean; editPhoto: boolean; manageDocuments: boolean; share: boolean };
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
