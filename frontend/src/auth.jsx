import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
} from 'react';
import { createSession } from './session.js';

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
  const [session] = useState(createSession);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return (
    <SessionContext.Provider value={{ ...session, ...state }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  return useContext(SessionContext);
}
