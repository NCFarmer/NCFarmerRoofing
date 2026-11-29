import { createContext, useContext } from 'react';
import type { User } from './types';

export interface Session {
  user: User;
  companyName: string;
  openPicker: () => void;
}

export const SessionCtx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('No session');
  return s;
}
