"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/contexts";
import { OTPLogin } from "@/lib/components/auth/OTPLogin";
import { Navbar } from "@/lib/components/layout/Navbar";
import { useEffect, useState } from "react";
import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { getFirebaseAuth } from "@/lib/firebase";
import { persistSafeLoginRedirect, isSafeSameOriginRedirect } from "@/lib/auth/recaptchaLifecycle";
import { Loader2, AlertCircle } from "lucide-react";
import { showToast } from "@/lib/components/common/Toast";

export default function LoginPage() {
  const { user, loading, logout, refreshClaims } = useAuth();
  const router = useRouter();
  const [resolvingRole, setResolvingRole] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  const handleGoogleSignIn = async () => {
    if (googleLoading || resolvingRole) return;
    setGoogleLoading(true);
    setRoleError(null);
    try {
      if (typeof window !== "undefined") {
        persistSafeLoginRedirect(window.location.search, window.sessionStorage);
      }
      const auth = getFirebaseAuth();
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        showToast("Google sign-in cancelled.", "error");
      } else if (code === "auth/popup-blocked") {
        showToast("Please allow popups or sign in with Phone OTP below.", "error");
      } else if (code === "auth/operation-not-allowed") {
        showToast("Google login is not enabled yet. Please use Phone OTP.", "error");
      } else {
        showToast("Could not sign in with Google. Please try Phone OTP.", "error");
      }
      setGoogleLoading(false);
    }
  };

  useEffect(() => {
    if (!loading && user) {
      resolveUserRoleAndRedirect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);

  const resolveUserRoleAndRedirect = async () => {
    setResolvingRole(true);
    setRoleError(null);

    try {
      // 1. Force backend to verify user against Firestore (roleAssignments & users.isBanned)
      const token = await user!.getIdToken();
      const res = await fetch("/api/v1/auth/refresh-claims", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Authentication blocked by server.");
      }

      // 2. Update client session with the newly injected claims
      await refreshClaims();
      const tokenResult = await user!.getIdTokenResult(true);
      const claims = tokenResult.claims;

      // 3. Evaluate the verified claims
      const isSuperAdmin = !!claims.super_admin;
      const isSupportAgent = !!claims.support_agent;
      const isHotelAdmin = !!claims.hotel_admin;
      const isMerchantStaff = !!claims.merchant_staff;
      const isRider = !!claims.rider;

      let targetRoute = "/"; // Default: customer
      
      if (isSuperAdmin || isSupportAgent) {
        targetRoute = "/admin";
      } else if (isHotelAdmin) {
        targetRoute = "/hotel";
      } else if (isMerchantStaff) {
        targetRoute = "/kitchen";
      } else if (isRider) {
        targetRoute = "/driver";
      }

      // 4. Session redirection (F-011: strict same-origin validation; clear unsafe keys)
      let finalRedirect = targetRoute;
      if (typeof window !== "undefined") {
        try {
          const storedRedirect = sessionStorage.getItem("loginRedirect");
          if (storedRedirect !== null) {
            sessionStorage.removeItem("loginRedirect");
            if (isSafeSameOriginRedirect(storedRedirect)) {
              finalRedirect = storedRedirect;
            }
          }
        } catch {
          // Ignore restricted storage errors and fall back to role default
        }
      }

      router.push(finalRedirect);

    } catch (err: any) {
      console.error("Role resolution failed:", err);
      // Clean up session if verification failed (e.g., banned)
      let logoutFailed = false;
      try {
        await logout();
      } catch (logoutErr) {
        logoutFailed = true;
        console.error("Failed to sign out during login cleanup:", logoutErr);
      }
      setRoleError(
        logoutFailed
          ? "Unable to complete sign out cleanly. Please try again."
          : err.message || "Failed to resolve account permissions. Please try again."
      );
      setGoogleLoading(false);
      setResolvingRole(false);
    }
  };

  if (loading || resolvingRole) {
    return (
      <div className="min-h-screen flex items-center justify-center flex-col gap-4">
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} />
        {resolvingRole && (
          <p className="text-sm font-medium animate-pulse" style={{ color: "var(--text-secondary)" }}>
            Securing session & verifying access...
          </p>
        )}
      </div>
    );
  }

  if (user) return null; // Prevent UI flash before routing completes

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 flex items-center justify-center px-4 py-16 focus:outline-none"
      >
        <div className="w-full max-w-sm mx-auto">
          {roleError && (
            <div className="mb-6 p-4 rounded-xl flex items-start gap-3 bg-red-50 text-red-600 border border-red-200">
              <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <p className="text-sm font-medium">{roleError}</p>
            </div>
          )}
          <OTPLogin />

          {/* Google Sign-In option (strictly isolated outside OTPLogin/reCAPTCHA host) */}
          <div className="mt-6">
            <div className="relative flex items-center justify-center my-4">
              <div className="w-full border-t" style={{ borderColor: "var(--border)" }} />
              <span
                className="px-3 text-xs font-medium flex-shrink-0"
                style={{ background: "var(--bg)", color: "var(--text-secondary)" }}
              >
                or
              </span>
              <div className="w-full border-t" style={{ borderColor: "var(--border)" }} />
            </div>

            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              disabled={googleLoading}
              className="w-full inline-flex items-center justify-center gap-2.5 min-h-[48px] px-4 py-3 rounded-xl font-semibold text-sm border transition-all hover:opacity-90 active:scale-[0.99] disabled:opacity-50"
              style={{
                background: "var(--surface)",
                color: "var(--text)",
                borderColor: "var(--border)",
              }}
            >
              {googleLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Signing in with Google...
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                    />
                  </svg>
                  Continue with Google
                </>
              )}
            </button>

            <p
              className="mt-4 text-center text-xs leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              By continuing, you agree to our{" "}
              <Link
                href="/terms"
                className="inline-flex items-center min-h-[44px] underline font-medium"
                style={{ color: "var(--text)" }}
              >
                Terms
              </Link>{" "}
              &amp;{" "}
              <Link
                href="/privacy"
                className="inline-flex items-center min-h-[44px] underline font-medium"
                style={{ color: "var(--text)" }}
              >
                Privacy Policy
              </Link>
              .
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}