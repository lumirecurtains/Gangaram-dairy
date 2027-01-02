// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface MockUser {
  uid: string;
  getIdTokenResult: ReturnType<typeof vi.fn>;
}

const mockAuthObj: { currentUser: MockUser | null } = {
  currentUser: null,
};

let authStateCallback: ((user: MockUser | null) => void | Promise<void>) | null =
  null;
const mockUnsubscribe = vi.fn();
const mockSignOut = vi.fn();

vi.mock("@/lib/firebase", () => ({
  getFirebaseAuth: () => mockAuthObj,
}));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (
    _auth: unknown,
    cb: (user: MockUser | null) => void | Promise<void>
  ) => {
    authStateCallback = cb;
    return mockUnsubscribe;
  },
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

import {
  AuthProvider,
  LogoutIncompleteError,
  useAuth,
} from "@/lib/contexts/AuthContext";

function makeMockUser(
  uid: string,
  impl?: (forceRefresh?: boolean) => Promise<{ claims: Record<string, unknown> }>
): MockUser {
  return {
    uid,
    getIdTokenResult: vi.fn(
      impl ?? (async () => ({ claims: { sub: uid } }))
    ),
  };
}

describe("AuthContext V9 transitions, concurrency & logout revocation", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let latestAuth: ReturnType<typeof useAuth> | null = null;

  function AuthProbe() {
    latestAuth = useAuth();
    return null;
  }

  async function mountProvider() {
    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(AuthProvider, null, React.createElement(AuthProbe))
      );
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthObj.currentUser = null;
    authStateCallback = null;
    latestAuth = null;
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it("starts loading with claimsReady=false before auth boot resolves, then resolves confirmed guest", async () => {
    await mountProvider();
    expect(latestAuth?.loading).toBe(true);
    expect(latestAuth?.claimsReady).toBe(false);
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();

    await act(async () => {
      await authStateCallback!(null);
    });

    expect(latestAuth?.loading).toBe(false);
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
  });

  it("clears User A immediately during User A -> User B switch while B claims are pending, then publishes B atomically", async () => {
    const deferredA = createDeferred<{ claims: Record<string, unknown> }>();
    const deferredB = createDeferred<{ claims: Record<string, unknown> }>();
    const userA = makeMockUser("uid-a", () => deferredA.promise);
    const userB = makeMockUser("uid-b", () => deferredB.promise);

    await mountProvider();

    // User A resolves
    await act(async () => {
      mockAuthObj.currentUser = userA;
      void authStateCallback!(userA);
      deferredA.resolve({ claims: { super_admin: true, sub: "uid-a" } });
      await deferredA.promise;
    });

    expect(latestAuth?.user?.uid).toBe("uid-a");
    expect(latestAuth?.claims).toEqual({ super_admin: true, sub: "uid-a" });
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // User B emits while B claims remain pending
    await act(async () => {
      mockAuthObj.currentUser = userB;
      void authStateCallback!(userB);
    });

    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);
    expect(latestAuth?.loading).toBe(true);

    // B claims resolve
    await act(async () => {
      deferredB.resolve({ claims: { hotel_admin: true, sub: "uid-b" } });
      await deferredB.promise;
    });

    expect(latestAuth?.user?.uid).toBe("uid-b");
    expect(latestAuth?.claims).toEqual({ hotel_admin: true, sub: "uid-b" });
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);
  });

  it("fails closed when User B claims fetch rejects, and handles sign-out while B claims are pending", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const deferredB = createDeferred<{ claims: Record<string, unknown> }>();
    const userB = makeMockUser("uid-b", () => deferredB.promise);

    await mountProvider();

    await act(async () => {
      mockAuthObj.currentUser = userB;
      void authStateCallback!(userB);
    });
    expect(latestAuth?.loading).toBe(true);
    expect(latestAuth?.claimsReady).toBe(false);

    await act(async () => {
      deferredB.reject(new Error("token fetch failed"));
      await deferredB.promise.catch(() => {});
    });

    expect(latestAuth?.user?.uid).toBe("uid-b");
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Now test sign-out while another fetch is pending
    const deferredB2 = createDeferred<{ claims: Record<string, unknown> }>();
    const userB2 = makeMockUser("uid-b2", () => deferredB2.promise);
    await act(async () => {
      mockAuthObj.currentUser = userB2;
      void authStateCallback!(userB2);
    });
    expect(latestAuth?.loading).toBe(true);

    await act(async () => {
      mockAuthObj.currentUser = null;
      await authStateCallback!(null);
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Old B2 promise resolving late must never overwrite signed-out state
    await act(async () => {
      deferredB2.resolve({ claims: { super_admin: true } });
      await deferredB2.promise;
    });

    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    errSpy.mockRestore();
  });

  it("hides stale claims during same-UID refresh while keeping user & loading stable, and uses latest-request-wins", async () => {
    const initialUser = makeMockUser("uid-a");
    await mountProvider();

    await act(async () => {
      mockAuthObj.currentUser = initialUser;
      await authStateCallback!(initialUser);
    });
    initialUser.getIdTokenResult.mockClear();

    const refreshA = createDeferred<{ claims: Record<string, unknown> }>();
    const refreshB = createDeferred<{ claims: Record<string, unknown> }>();
    initialUser.getIdTokenResult
      .mockImplementationOnce(() => refreshA.promise)
      .mockImplementationOnce(() => refreshB.promise);

    let promiseA!: Promise<unknown>;
    let promiseB!: Promise<unknown>;

    await act(async () => {
      promiseA = latestAuth!.refreshClaims();
    });
    // Same-UID refresh clears claims + claimsReady=false but keeps user & loading=false
    expect(latestAuth?.user?.uid).toBe("uid-a");
    expect(latestAuth?.loading).toBe(false);
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    await act(async () => {
      promiseB = latestAuth!.refreshClaims();
    });

    // B resolves first with fresh claims
    await act(async () => {
      refreshB.resolve({ claims: { hotel_admin: true, ver: 2 } });
      await promiseB;
    });
    expect(latestAuth?.claims).toEqual({ hotel_admin: true, ver: 2 });
    expect(latestAuth?.claimsReady).toBe(true);

    // A resolves later with stale claims — must NOT overwrite B
    await act(async () => {
      refreshA.resolve({ claims: { super_admin: true, ver: 1 } });
      await promiseA;
    });
    expect(latestAuth?.claims).toEqual({ hotel_admin: true, ver: 2 });
    expect(latestAuth?.claimsReady).toBe(true);
  });

  it("drops an old-UID refreshClaims result resolving after UID switch", async () => {
    const deferredRefreshA = createDeferred<{ claims: Record<string, unknown> }>();
    const userA = makeMockUser("uid-a");
    userA.getIdTokenResult
      .mockResolvedValueOnce({ claims: { sub: "uid-a", merchant_staff: true } })
      .mockImplementationOnce(() => deferredRefreshA.promise);
    const userB = makeMockUser("uid-b", async () => ({
      claims: { sub: "uid-b" },
    }));

    await mountProvider();
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });

    let staleRefreshPromise!: Promise<unknown>;
    await act(async () => {
      staleRefreshPromise = latestAuth!.refreshClaims();
    });

    await act(async () => {
      mockAuthObj.currentUser = userB;
      await authStateCallback!(userB);
    });
    expect(latestAuth?.user?.uid).toBe("uid-b");
    expect(latestAuth?.claims).toEqual({ sub: "uid-b" });

    await act(async () => {
      deferredRefreshA.resolve({ claims: { super_admin: true, sub: "uid-a" } });
      await staleRefreshPromise;
    });

    expect(latestAuth?.user?.uid).toBe("uid-b");
    expect(latestAuth?.claims).toEqual({ sub: "uid-b" });
  });

  it("enforces logout-pending guards against refreshClaims, same-UID callbacks, and pre-logout token fetches (callback before & after settlement)", async () => {
    const preLogoutFetch = createDeferred<{ claims: Record<string, unknown> }>();
    const userA = makeMockUser("uid-a");
    userA.getIdTokenResult
      .mockResolvedValueOnce({ claims: { hotel_admin: true, sub: "uid-a" } })
      .mockImplementationOnce(() => preLogoutFetch.promise);

    await mountProvider();
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });

    let pendingRefresh!: Promise<unknown>;
    await act(async () => {
      pendingRefresh = latestAuth!.refreshClaims();
    });

    // Order 1: auth callback(null) arrives BEFORE signOut resolves
    const signOutDeferred = createDeferred<void>();
    mockSignOut.mockImplementationOnce(() => signOutDeferred.promise);

    let logoutPromise!: Promise<void>;
    await act(async () => {
      logoutPromise = latestAuth!.logout();
    });
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    // Calling refreshClaims() while logout pending must do nothing
    await act(async () => {
      const res = await latestAuth!.refreshClaims();
      expect(res).toBeNull();
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(2);

    // Same-UID callback during pending logout must NOT republish claims or call getIdTokenResult
    await act(async () => {
      await authStateCallback!(userA);
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(2);
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    // Callback(null) before signOut resolves
    await act(async () => {
      mockAuthObj.currentUser = null;
      await authStateCallback!(null);
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);

    // Pre-logout async fetch resolving before signOut finishes must be ignored
    await act(async () => {
      preLogoutFetch.resolve({ claims: { super_admin: true } });
      await pendingRefresh;
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();

    // Sign-out settles cleanly
    await act(async () => {
      signOutDeferred.resolve(undefined);
      await logoutPromise;
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Order 2: signOut resolves BEFORE auth callback(null) arrives
    const userC = makeMockUser("uid-c", async () => ({
      claims: { rider: true },
    }));
    await act(async () => {
      mockAuthObj.currentUser = userC;
      await authStateCallback!(userC);
    });

    const signOutDeferred2 = createDeferred<void>();
    mockSignOut.mockImplementationOnce(() => signOutDeferred2.promise);

    let logoutPromise2!: Promise<void>;
    await act(async () => {
      logoutPromise2 = latestAuth!.logout();
    });

    await act(async () => {
      mockAuthObj.currentUser = null;
      signOutDeferred2.resolve(undefined);
      await logoutPromise2;
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);

    await act(async () => {
      await authStateCallback!(null);
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
  });

  it("throws LogoutIncompleteError when signOut() resolves with non-null auth.currentUser, reconciles fail-closed, and allows deliberate recovery after settlement", async () => {
    const userA = makeMockUser("uid-a");
    userA.getIdTokenResult
      .mockResolvedValueOnce({ claims: { super_admin: true, sub: "uid-a" } })
      .mockResolvedValueOnce({ claims: { super_admin: true, sub: "uid-a" } });

    await mountProvider();
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });

    // signOut resolves even though Firebase still retains userA
    mockSignOut.mockResolvedValueOnce(undefined);
    let caught: unknown = null;
    await act(async () => {
      try {
        await latestAuth!.logout();
      } catch (err) {
        caught = err;
      }
    });

    expect(caught).toBeInstanceOf(LogoutIncompleteError);
    expect((caught as LogoutIncompleteError).code).toBe("auth/logout-incomplete");
    expect(latestAuth?.user?.uid).toBe("uid-a");
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Deliberate post-settlement recovery can recover fresh claims
    await act(async () => {
      await latestAuth!.refreshClaims();
    });
    expect(latestAuth?.claims).toEqual({ super_admin: true, sub: "uid-a" });
    expect(latestAuth?.claimsReady).toBe(true);
  });

  it("reconciles both signOut() rejection outcomes (auth.currentUser null and non-null) and allows recovery", async () => {
    const userA = makeMockUser("uid-a");
    userA.getIdTokenResult
      .mockResolvedValueOnce({ claims: { hotel_admin: true, sub: "uid-a" } })
      .mockResolvedValueOnce({ claims: { hotel_admin: true, sub: "uid-a" } });

    await mountProvider();
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });

    // Rejection with auth.currentUser still non-null
    const signOutErr = new Error("network signOut error");
    mockSignOut.mockRejectedValueOnce(signOutErr);
    let thrown1: unknown = null;
    await act(async () => {
      try {
        await latestAuth!.logout();
      } catch (err) {
        thrown1 = err;
      }
    });

    expect(thrown1).toBe(signOutErr);
    expect(latestAuth?.user?.uid).toBe("uid-a");
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Explicit recovery works after failed logout settles
    await act(async () => {
      await latestAuth!.refreshClaims();
    });
    expect(latestAuth?.claims).toEqual({ hotel_admin: true, sub: "uid-a" });

    // Rejection with auth.currentUser === null
    mockSignOut.mockImplementationOnce(async () => {
      mockAuthObj.currentUser = null;
      throw signOutErr;
    });
    let thrown2: unknown = null;
    await act(async () => {
      try {
        await latestAuth!.logout();
      } catch (err) {
        thrown2 = err;
      }
    });

    expect(thrown2).toBe(signOutErr);
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);
  });

  it("handles two overlapping logout calls in both forward and reverse settlement orders without premature release or negative counts", async () => {
    const userA = makeMockUser("uid-a");
    userA.getIdTokenResult
      .mockResolvedValueOnce({ claims: { super_admin: true, sub: "uid-a" } })
      .mockResolvedValueOnce({ claims: { super_admin: true, sub: "uid-a" } })
      .mockResolvedValueOnce({ claims: { super_admin: true, sub: "uid-a" } });

    await mountProvider();
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(1);

    // 1) Forward settlement order: first resolves while second remains pending
    const firstSignOut = createDeferred<void>();
    const secondSignOut = createDeferred<void>();
    mockSignOut
      .mockImplementationOnce(() => firstSignOut.promise)
      .mockImplementationOnce(() => secondSignOut.promise);

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    await act(async () => {
      p1 = latestAuth!.logout();
      p2 = latestAuth!.logout();
    });

    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    await act(async () => {
      firstSignOut.resolve(undefined);
      await p1;
    });

    // Second logout is still pending -> counter stays positive, refresh & token restoration stay blocked
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    await act(async () => {
      const refreshRes = await latestAuth!.refreshClaims();
      expect(refreshRes).toBeNull();
      await authStateCallback!(userA);
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(1);
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);

    // Second settles -> counter returns to 0, signed out finalized
    await act(async () => {
      mockAuthObj.currentUser = null;
      secondSignOut.resolve(undefined);
      await p2;
    });
    expect(latestAuth?.user).toBeNull();
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Re-authenticate userA cleanly (proves counter didn't stick >0 or go <0)
    await act(async () => {
      mockAuthObj.currentUser = userA;
      await authStateCallback!(userA);
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(2);
    expect(latestAuth?.claims).toEqual({ super_admin: true, sub: "uid-a" });
    expect(latestAuth?.claimsReady).toBe(true);

    // 2) Reverse settlement order: second resolves first while first remains pending
    const revFirstSignOut = createDeferred<void>();
    const revSecondSignOut = createDeferred<void>();
    mockSignOut
      .mockImplementationOnce(() => revFirstSignOut.promise)
      .mockImplementationOnce(() => revSecondSignOut.promise);

    let r1!: Promise<void>;
    let r2!: Promise<void>;
    await act(async () => {
      r1 = latestAuth!.logout();
      r2 = latestAuth!.logout();
    });

    await act(async () => {
      revSecondSignOut.resolve(undefined);
      await r2;
    });

    // First is still pending -> counter remains positive, refresh/restore still blocked
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(false);
    await act(async () => {
      const blocked = await latestAuth!.refreshClaims();
      expect(blocked).toBeNull();
      await authStateCallback!(userA);
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(2);
    expect(latestAuth?.claimsReady).toBe(false);

    // First settles while auth.currentUser remained userA -> LogoutIncompleteError & counter=0
    let revErr: unknown = null;
    await act(async () => {
      revFirstSignOut.resolve(undefined);
      try {
        await r1;
      } catch (err) {
        revErr = err;
      }
    });
    expect(revErr).toBeInstanceOf(LogoutIncompleteError);
    expect(latestAuth?.user?.uid).toBe("uid-a");
    expect(latestAuth?.claims).toBeNull();
    expect(latestAuth?.claimsReady).toBe(true);
    expect(latestAuth?.loading).toBe(false);

    // Post-settlement recovery succeeds cleanly -> counter is genuinely 0
    await act(async () => {
      await latestAuth!.refreshClaims();
    });
    expect(userA.getIdTokenResult).toHaveBeenCalledTimes(3);
    expect(latestAuth?.claims).toEqual({ super_admin: true, sub: "uid-a" });
    expect(latestAuth?.claimsReady).toBe(true);
  });
});
