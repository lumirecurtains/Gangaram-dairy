"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  type Auth,
  type RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult,
} from "firebase/auth";
import {
  createRecaptchaVerifierInRefs,
  disposeRecaptchaRefs,
  executeSendOtpFlow,
  executeVerifyOtpFlow,
  persistSafeLoginRedirect,
} from "@/lib/auth/recaptchaLifecycle";
import { showToast } from "@/lib/components/common/Toast";
import { Phone, ArrowRight, Loader2, CheckCircle } from "lucide-react";

export function OTPLogin({ onSuccess }: { onSuccess?: () => void }) {
  const [step, setStep] = useState<"phone" | "otp">("phone");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState(["", "", "", "", "", ""]);
  const [loading, setLoading] = useState(false);
  const [confirmation, setConfirmation] = useState<ConfirmationResult | null>(null);
  const recaptchaHostRef = useRef<HTMLDivElement | null>(null);
  const verifierRef = useRef<RecaptchaVerifier | null>(null);
  const widgetElRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const sendInFlightRef = useRef(false);
  const lifecycleGenerationRef = useRef(0);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);

  const disposeRecaptcha = useCallback(() => {
    disposeRecaptchaRefs({
      recaptchaHostRef,
      verifierRef,
      widgetElRef,
    });
  }, []);

  const createRecaptchaVerifier = useCallback((auth: Auth) => {
    return createRecaptchaVerifierInRefs(
      {
        recaptchaHostRef,
        verifierRef,
        widgetElRef,
      },
      auth
    );
  }, []);

  // Store intended same-origin redirect URL safely inside an effect (never during render)
  useEffect(() => {
    if (typeof window === "undefined") return;
    persistSafeLoginRedirect(window.location.search, window.sessionStorage);
  }, []);

  // Component lifecycle & React StrictMode mount/unmount/remount cleanup
  useEffect(() => {
    mountedRef.current = true;
    lifecycleGenerationRef.current += 1;

    return () => {
      mountedRef.current = false;
      lifecycleGenerationRef.current += 1;
      sendInFlightRef.current = false;
      disposeRecaptcha();
    };
  }, [disposeRecaptcha]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    if (resendCooldown > 0) {
      timer = setInterval(() => {
        setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [resendCooldown]);

  const sendOTP = async () => {
    await executeSendOtpFlow({
      phone,
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: getFirebaseAuth,
      createRecaptchaVerifier,
      disposeRecaptcha,
      signInWithPhone: signInWithPhoneNumber,
      setLoading,
      setConfirmation,
      setStep,
      setResendCooldown,
      showToast,
    });
  };

  const handleResendOTP = () => {
    if (resendCooldown > 0 || loading || sendInFlightRef.current) return;
    disposeRecaptcha();
    void sendOTP();
  };

  const handleChangePhone = () => {
    disposeRecaptcha();
    setConfirmation(null);
    setStep("phone");
    setOtp(["", "", "", "", "", ""]);
    setResendCooldown(0);
  };

  const verifyOTP = async () => {
    await executeVerifyOtpFlow({
      otp,
      confirmation,
      mountedRef,
      lifecycleGenerationRef,
      disposeRecaptcha,
      setLoading,
      setOtp,
      focusFirstOtpInput: () => otpRefs.current[0]?.focus(),
      showToast,
      onSuccess,
    });
  };

  const handleOtpChange = (index: number, value: string) => {
    if (!/^\d*$/.test(value)) return;
    const newOtp = [...otp];
    newOtp[index] = value.slice(-1);
    setOtp(newOtp);
    if (value && index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === "Backspace" && !otp[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  };

  return (
    <div className="w-full max-w-sm mx-auto">
      <div
        ref={recaptchaHostRef}
        className="sr-only"
        aria-hidden="true"
      />

      {step === "phone" ? (
        <div className="space-y-4">
          <div className="text-center mb-6">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4" style={{ background: "var(--primary-light)", color: "var(--primary)" }}>
              <Phone className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-bold">Welcome to Gangaram</h2>
            <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>Enter your phone number to login</p>
          </div>

          <div className="flex items-center gap-2 p-3 rounded-xl" style={{ background: "var(--bg)", border: "1px solid var(--border)" }}>
            <span className="text-sm font-medium px-2" style={{ color: "var(--text-secondary)" }}>+91</span>
            <input
              type="tel"
              placeholder="Phone Number"
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
              className="flex-1 bg-transparent outline-none text-base"
              style={{ color: "var(--text)" }}
              onKeyDown={(e) => e.key === "Enter" && sendOTP()}
              autoFocus
            />
          </div>

          <button
            onClick={sendOTP}
            disabled={loading || phone.length < 10}
            className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-white font-semibold transition-all hover:scale-[1.02] disabled:opacity-50 disabled:hover:scale-100"
            style={{ background: "var(--primary-fill)" }}
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <><span>Send OTP</span> <ArrowRight className="w-5 h-5" /></>}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="text-center mb-6">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4" style={{ background: "var(--primary-light)", color: "var(--primary)" }}>
              <CheckCircle className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-bold">Enter OTP</h2>
            <p className="text-sm mt-1" style={{ color: "var(--text-secondary)" }}>
              Sent to +91 {phone}
            </p>
          </div>

          <div className="flex justify-center gap-2">
            {otp.map((digit, i) => (
              <input
                key={i}
                ref={(el) => { otpRefs.current[i] = el; }}
                type="text"
                inputMode="numeric"
                maxLength={1}
                value={digit}
                onChange={(e) => handleOtpChange(i, e.target.value)}
                onKeyDown={(e) => handleOtpKeyDown(i, e)}
                className="w-12 h-14 text-center text-xl font-bold rounded-xl outline-none transition-all"
                style={{
                  background: "var(--bg)",
                  border: `2px solid ${digit ? "var(--primary)" : "var(--border)"}`,
                  color: "var(--text)",
                }}
                autoFocus={i === 0}
              />
            ))}
          </div>

          <button
            onClick={verifyOTP}
            disabled={loading || otp.join("").length !== 6}
            className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-white font-semibold transition-all hover:scale-[1.02] disabled:opacity-50 disabled:hover:scale-100"
            style={{ background: "var(--primary-fill)" }}
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify & Login"}
          </button>

          <div className="flex flex-col gap-3 mt-4">
            <button
              onClick={handleChangePhone}
              className="w-full text-sm font-medium text-center hover:opacity-80 transition-opacity"
              style={{ color: "var(--primary)" }}
            >
              Change phone number
            </button>

            <button
              onClick={handleResendOTP}
              disabled={resendCooldown > 0 || loading}
              className="w-full text-sm font-medium text-center hover:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity"
              style={{ color: resendCooldown > 0 ? "var(--text-secondary)" : "var(--primary)" }}
              aria-label={resendCooldown > 0 ? `Resend OTP in ${resendCooldown} seconds` : "Resend OTP"}
            >
              {resendCooldown > 0 ? `Resend OTP in ${resendCooldown}s` : "Resend OTP"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
