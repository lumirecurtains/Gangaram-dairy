"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  onAuthStateChanged,
  signOut,
  type User,
  type IdTokenResult,
} from "firebase/auth";
import { getFirebaseAuth } from "../firebase";

export class LogoutIncompleteError extends Error {
  readonly code = "auth/logout-incomplete";

  constructor(
    message = "Sign-out did not complete: an authenticated session is still active."
  ) {
    super(message);
    this.name = "LogoutIncompleteError";
  }
}

export interface AuthContextType {
  user: User | null;
  claims: IdTokenResult["claims"] | null;
  claimsReady: boolean;
  loading: boolean;
  logout: () => Promise<void>;
  refreshClaims: () => Promise<IdTokenResult["claims"] | null | void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [claims, setClaims] = useState<IdTokenResult["claims"] | null>(null);
  const [claimsReady, setClaimsReady] = useState(false);
  const [loading, setLoading] = useState(true);

  const logoutPendingCountRef = useRef(0);
  const authEventSeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const currentUidRef = useRef<string | null>(null);
  const userRef = useRef<User | null>(null);

  const reconcileAfterSignOut = useCallback((actualUser: User | null) => {
    if (!actualUser) {
      currentUidRef.current = null;
      userRef.current = null;
      setUser(null);
      setClaims(null);
      setClaimsReady(true);
      setLoading(false);
      return;
    }

    currentUidRef.current = actualUser.uid;
    userRef.current = actualUser;
    setUser(actualUser);
    setClaims(null);
    setClaimsReady(true);
    setLoading(false);
  }, []);

  useEffect(() => {
    const auth = getFirebaseAuth();
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      const eventSeq = ++authEventSeqRef.current;
      const reqRefreshSeq = ++refreshSeqRef.current;

      if (!firebaseUser) {
        currentUidRef.current = null;
        userRef.current = null;
        setUser(null);
        setClaims(null);
        setClaimsReady(true);
        setLoading(false);
        return;
      }

      // While logout is pending, suppress claims fetches and never republish old claims.
      if (logoutPendingCountRef.current > 0) {
        if (currentUidRef.current !== firebaseUser.uid || userRef.current === null) {
          currentUidRef.current = firebaseUser.uid;
          userRef.current = null;
          setUser(null);
          setClaims(null);
          setClaimsReady(false);
          setLoading(true);
        } else {
          setClaims(null);
          setClaimsReady(false);
        }
        return;
      }

      const isSameUid =
        currentUidRef.current === firebaseUser.uid && userRef.current !== null;

      if (isSameUid) {
        // Keep user and loading stable on same-UID refresh to avoid duplicate login redirects.
        setClaims(null);
        setClaimsReady(false);
      } else {
        currentUidRef.current = firebaseUser.uid;
        userRef.current = null;
        setUser(null);
        setClaims(null);
        setClaimsReady(false);
        setLoading(true);
      }

      try {
        const tokenResult = await firebaseUser.getIdTokenResult();
        if (
          logoutPendingCountRef.current > 0 ||
          authEventSeqRef.current !== eventSeq ||
          refreshSeqRef.current !== reqRefreshSeq ||
          currentUidRef.current !== firebaseUser.uid
        ) {
          return;
        }
        userRef.current = firebaseUser;
        setUser(firebaseUser);
        setClaims(tokenResult.claims);
        setClaimsReady(true);
        setLoading(false);
      } catch (err) {
        if (
          logoutPendingCountRef.current > 0 ||
          authEventSeqRef.current !== eventSeq ||
          refreshSeqRef.current !== reqRefreshSeq ||
          currentUidRef.current !== firebaseUser.uid
        ) {
          return;
        }
        console.error("Failed to load auth claims:", err);
        userRef.current = firebaseUser;
        setUser(firebaseUser);
        setClaims(null);
        setClaimsReady(true);
        setLoading(false);
      }
    });

    return unsubscribe;
  }, []);

  const logout = useCallback(async () => {
    logoutPendingCountRef.current += 1;
    ++authEventSeqRef.current;
    ++refreshSeqRef.current;
    setClaims(null);
    setClaimsReady(false);

    const auth = getFirebaseAuth();
    try {
      await signOut(auth);
    } catch (err) {
      logoutPendingCountRef.current = Math.max(0, logoutPendingCountRef.current - 1);
      ++authEventSeqRef.current;
      ++refreshSeqRef.current;
      if (logoutPendingCountRef.current === 0) {
        reconcileAfterSignOut(auth.currentUser ?? null);
      }
      throw err;
    }

    logoutPendingCountRef.current = Math.max(0, logoutPendingCountRef.current - 1);
    ++authEventSeqRef.current;
    ++refreshSeqRef.current;
    if (logoutPendingCountRef.current > 0) {
      return;
    }
    const remainingUser = auth.currentUser ?? null;
    reconcileAfterSignOut(remainingUser);
    if (remainingUser) {
      throw new LogoutIncompleteError();
    }
  }, [reconcileAfterSignOut]);

  const refreshClaims = useCallback(async () => {
    if (logoutPendingCountRef.current > 0) {
      return null;
    }

    const targetUser = userRef.current;
    if (!targetUser) {
      return null;
    }

    const targetUid = targetUser.uid;
    const reqSeq = ++refreshSeqRef.current;
    setClaims(null);
    setClaimsReady(false);

    try {
      const tokenResult = await targetUser.getIdTokenResult(true);
      if (
        logoutPendingCountRef.current > 0 ||
        refreshSeqRef.current !== reqSeq ||
        currentUidRef.current !== targetUid
      ) {
        return null;
      }
      setClaims(tokenResult.claims);
      setClaimsReady(true);
      return tokenResult.claims;
    } catch (err) {
      if (
        logoutPendingCountRef.current > 0 ||
        refreshSeqRef.current !== reqSeq ||
        currentUidRef.current !== targetUid
      ) {
        return null;
      }
      console.error("Failed to refresh auth claims:", err);
      setClaims(null);
      setClaimsReady(true);
      return null;
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, claims, claimsReady, loading, logout, refreshClaims }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
