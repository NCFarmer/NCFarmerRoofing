import type { Photo, User } from '../db/schema';

// Role rules from spec section 3. Every route checks one of these, so the UI
// hiding a button is never the only thing stopping an action.

type Owned = { assignedRepId: number };

const all = (u: User) => u.role === 'owner' || u.role === 'office';

export const can = {
  createContact: (u: User) => u.role !== 'crew',
  editContact: (u: User, c: Owned) => all(u) || (u.role === 'rep' && c.assignedRepId === u.id),
  /** Stage moves and insurance fields. Crew are read-only (decision in DECISIONS.md). */
  editJob: (u: User, c: Owned) => all(u) || (u.role === 'rep' && c.assignedRepId === u.id),
  uploadPhoto: (u: User, c: Owned) => all(u) || u.role === 'crew' || (u.role === 'rep' && c.assignedRepId === u.id),
  /** Caption, tags, album, mark up, copy. */
  editPhoto: (u: User, c: Owned) => can.uploadPhoto(u, c),
  deletePhoto: (u: User, c: Owned, p: Pick<Photo, 'takenByUserId'>) =>
    all(u) || (u.role === 'rep' && c.assignedRepId === u.id) || (u.role === 'crew' && p.takenByUserId === u.id),
  manageDocuments: (u: User, c: Owned) => all(u) || (u.role === 'rep' && c.assignedRepId === u.id),
  share: (u: User, c: Owned) => all(u) || (u.role === 'rep' && c.assignedRepId === u.id),
  viewFeed: (u: User) => u.role === 'owner',
  settings: (u: User) => u.role === 'owner',
};
