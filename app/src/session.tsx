import { createContext, useContext } from 'react';
import type { SelfUser } from './types';

export interface Session {
  user: SelfUser;
  companyName: string;
  /** The company logo (Settings), shown instead of the name. */
  logoUrl: string | null;
  /** Google Maps browser key, or null when address suggestions and satellite maps are off. */
  mapsKey: string | null;
  /** Show the Roof measure test tool. */
  roofMeasure: boolean;
  /** The company mailbox emails are sent from, or null when "Send from the CRM" isn't set up. */
  mailFrom: string | null;
  outlook: { email: string | null } | null;
  /** Opens the account menu (change password, sign out). */
  openAccount: () => void;
}

export const SessionCtx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('No session');
  return s;
}
