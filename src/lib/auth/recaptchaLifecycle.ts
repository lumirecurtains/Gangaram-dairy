import {
  RecaptchaVerifier,
  type Auth,
  type ConfirmationResult,
} from "firebase/auth";

export const LOGIN_FORM_NOT_READY_ERROR =
  "Login form is not ready. Please retry.";

export interface MutableRef<T> {
  current: T;
}

export interface RecaptchaWidgetElementLike {
  remove(): void;
}

export interface RecaptchaHostElementLike<
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
> {
  appendChild(child: TWidget): unknown;
  replaceChildren(): void;
}

export interface RecaptchaVerifierLike {
  clear(): void;
}

export interface RecaptchaParameters {
  size: "invisible";
  "expired-callback": () => void;
  "error-callback": () => void;
}

export type RecaptchaVerifierFactory<
  TAuth = Auth,
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
> = (
  auth: TAuth,
  container: TWidget,
  parameters: RecaptchaParameters
) => TVerifier;

export interface RecaptchaRefs<
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  THost extends RecaptchaHostElementLike<TWidget> = RecaptchaHostElementLike<TWidget>,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
> {
  recaptchaHostRef: MutableRef<THost | null>;
  verifierRef: MutableRef<TVerifier | null>;
  widgetElRef: MutableRef<TWidget | null>;
}

export interface RecaptchaFactoryDeps<
  TAuth = Auth,
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
> {
  createWidgetElement?: () => TWidget;
  createVerifierInstance?: RecaptchaVerifierFactory<TAuth, TWidget, TVerifier>;
}

export interface RecaptchaController<
  TAuth = Auth,
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
> {
  createRecaptchaVerifier(auth: TAuth): TVerifier;
  disposeRecaptcha(): void;
  getVerifier(): TVerifier | null;
  getWidgetElement(): TWidget | null;
}

export function defaultRecaptchaVerifierFactory(
  auth: Auth,
  container: HTMLDivElement,
  parameters: RecaptchaParameters
): RecaptchaVerifier {
  return new RecaptchaVerifier(auth, container, parameters);
}

/**
 * Idempotently clears the active RecaptchaVerifier, removes the imperative
 * child widget element, and empties the React-managed host container.
 */
export function disposeRecaptchaRefs<
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  THost extends RecaptchaHostElementLike<TWidget> = RecaptchaHostElementLike<TWidget>,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
>(refs: RecaptchaRefs<TWidget, THost, TVerifier>): void {
  const verifier = refs.verifierRef.current;
  refs.verifierRef.current = null;

  if (verifier) {
    try {
      verifier.clear();
    } catch {
      // Ignore already-cleared or detached widget errors
    }
  }

  const widgetEl = refs.widgetElRef.current;
  refs.widgetElRef.current = null;

  if (widgetEl) {
    try {
      widgetEl.remove();
    } catch {
      // Ignore already-detached DOM node errors
    }
  }

  try {
    refs.recaptchaHostRef.current?.replaceChildren();
  } catch {
    // Ignore host cleanup errors during teardown
  }
}

/**
 * Disposes any prior verifier, creates a fresh dedicated child DOM element
 * inside the host container, and attaches a new RecaptchaVerifier to that
 * actual DOM node (never a string element ID).
 */
export function createRecaptchaVerifierInRefs<
  TAuth = Auth,
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  THost extends RecaptchaHostElementLike<TWidget> = RecaptchaHostElementLike<TWidget>,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
>(
  refs: RecaptchaRefs<TWidget, THost, TVerifier>,
  auth: TAuth,
  deps?: RecaptchaFactoryDeps<TAuth, TWidget, TVerifier>
): TVerifier {
  disposeRecaptchaRefs(refs);

  const host = refs.recaptchaHostRef.current;
  if (!host) {
    throw new Error(LOGIN_FORM_NOT_READY_ERROR);
  }

  const createWidgetElement =
    deps?.createWidgetElement ??
    (() => document.createElement("div") as unknown as TWidget);
  const createVerifierInstance =
    deps?.createVerifierInstance ??
    (defaultRecaptchaVerifierFactory as unknown as RecaptchaVerifierFactory<
      TAuth,
      TWidget,
      TVerifier
    >);

  const widgetEl = createWidgetElement();
  host.appendChild(widgetEl);
  refs.widgetElRef.current = widgetEl;

  try {
    const verifier = createVerifierInstance(auth, widgetEl, {
      size: "invisible",
      "expired-callback": () => disposeRecaptchaRefs(refs),
      "error-callback": () => disposeRecaptchaRefs(refs),
    });
    refs.verifierRef.current = verifier;
    return verifier;
  } catch (err) {
    disposeRecaptchaRefs(refs);
    throw err;
  }
}

/**
 * Creates a component-scoped controller managing the imperative reCAPTCHA DOM
 * widget and verifier lifecycle with zero global window state.
 */
export function createRecaptchaController<
  TAuth = Auth,
  TWidget extends RecaptchaWidgetElementLike = HTMLDivElement,
  THost extends RecaptchaHostElementLike<TWidget> = RecaptchaHostElementLike<TWidget>,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
>(
  options: {
    recaptchaHostRef: MutableRef<THost | null>;
    verifierRef?: MutableRef<TVerifier | null>;
    widgetElRef?: MutableRef<TWidget | null>;
  } & RecaptchaFactoryDeps<TAuth, TWidget, TVerifier>
): RecaptchaController<TAuth, TWidget, TVerifier> {
  const refs: RecaptchaRefs<TWidget, THost, TVerifier> = {
    recaptchaHostRef: options.recaptchaHostRef,
    verifierRef: options.verifierRef ?? { current: null },
    widgetElRef: options.widgetElRef ?? { current: null },
  };

  const deps: RecaptchaFactoryDeps<TAuth, TWidget, TVerifier> = {
    createWidgetElement: options.createWidgetElement,
    createVerifierInstance: options.createVerifierInstance,
  };

  return {
    createRecaptchaVerifier(auth: TAuth): TVerifier {
      return createRecaptchaVerifierInRefs(refs, auth, deps);
    },
    disposeRecaptcha(): void {
      disposeRecaptchaRefs(refs);
    },
    getVerifier(): TVerifier | null {
      return refs.verifierRef.current;
    },
    getWidgetElement(): TWidget | null {
      return refs.widgetElRef.current;
    },
  };
}

/**
 * Validates that a redirect target is a strict same-origin relative path.
 * Rejects external URLs, protocol-relative URLs (//evil.com), and backslash
 * protocol-relative variants (/\evil.com).
 */
export function isSafeSameOriginRedirect(redirect: unknown): redirect is string {
  return (
    typeof redirect === "string" &&
    redirect.startsWith("/") &&
    !redirect.startsWith("//") &&
    !redirect.startsWith("/\\")
  );
}

/**
 * Persists a safe relative `redirect` query parameter into sessionStorage
 * inside a client effect (never during render).
 */
export function persistSafeLoginRedirect(
  search: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined
): boolean {
  if (!storage) return false;
  try {
    if (storage.getItem("loginRedirect")) return false;
    const params = new URLSearchParams(search);
    const redirect = params.get("redirect");
    if (isSafeSameOriginRedirect(redirect)) {
      storage.setItem("loginRedirect", redirect);
      return true;
    }
  } catch {
    // Ignore storage access errors (e.g. restricted storage environments)
  }
  return false;
}

export interface SendOtpFlowParams<
  TAuth = Auth,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
  TConfirmation = ConfirmationResult,
> {
  phone: string;
  mountedRef: MutableRef<boolean>;
  sendInFlightRef: MutableRef<boolean>;
  lifecycleGenerationRef: MutableRef<number>;
  getAuth: () => TAuth;
  createRecaptchaVerifier: (auth: TAuth) => TVerifier;
  disposeRecaptcha: () => void;
  signInWithPhone: (
    auth: TAuth,
    formattedPhone: string,
    verifier: TVerifier
  ) => Promise<TConfirmation>;
  setLoading: (loading: boolean) => void;
  setConfirmation: (confirmation: TConfirmation | null) => void;
  setStep: (step: "phone" | "otp") => void;
  setResendCooldown: (seconds: number) => void;
  showToast: (message: string, type: "success" | "error") => void;
}

export async function executeSendOtpFlow<
  TAuth = Auth,
  TVerifier extends RecaptchaVerifierLike = RecaptchaVerifier,
  TConfirmation = ConfirmationResult,
>(
  params: SendOtpFlowParams<TAuth, TVerifier, TConfirmation>
): Promise<"sent" | "invalid_phone" | "in_flight" | "failed" | "aborted"> {
  if (params.phone.length < 10) {
    if (params.mountedRef.current) {
      params.showToast("Please enter a valid phone number", "error");
    }
    return "invalid_phone";
  }

  if (params.sendInFlightRef.current) {
    return "in_flight";
  }

  const attemptGeneration = params.lifecycleGenerationRef.current;
  const isCurrentLifecycle = () =>
    params.mountedRef.current &&
    params.lifecycleGenerationRef.current === attemptGeneration;

  params.sendInFlightRef.current = true;
  if (isCurrentLifecycle()) {
    params.setLoading(true);
  }

  try {
    const auth = params.getAuth();
    const verifier = params.createRecaptchaVerifier(auth);
    const formattedPhone = params.phone.startsWith("+")
      ? params.phone
      : `+91${params.phone}`;
    const result = await params.signInWithPhone(auth, formattedPhone, verifier);

    if (!isCurrentLifecycle()) {
      return "aborted";
    }

    params.setConfirmation(result);
    params.setStep("otp");
    params.showToast("OTP sent!", "success");
    params.setResendCooldown(30);
    return "sent";
  } catch (err: unknown) {
    params.disposeRecaptcha();

    if (!isCurrentLifecycle()) {
      return "aborted";
    }

    const message =
      err instanceof Error && err.message
        ? err.message
        : "Failed to send OTP";
    params.showToast(message, "error");
    return "failed";
  } finally {
    if (params.lifecycleGenerationRef.current === attemptGeneration) {
      params.sendInFlightRef.current = false;
    }
    if (isCurrentLifecycle()) {
      params.setLoading(false);
    }
  }
}

export interface VerifyOtpFlowParams<
  TConfirmation extends Pick<ConfirmationResult, "confirm"> = ConfirmationResult,
> {
  otp: string[];
  confirmation: TConfirmation | null;
  mountedRef: MutableRef<boolean>;
  lifecycleGenerationRef: MutableRef<number>;
  disposeRecaptcha: () => void;
  setLoading: (loading: boolean) => void;
  setOtp: (otp: string[]) => void;
  focusFirstOtpInput: () => void;
  showToast: (message: string, type: "success" | "error") => void;
  onSuccess?: () => void;
}

export async function executeVerifyOtpFlow<
  TConfirmation extends Pick<ConfirmationResult, "confirm"> = ConfirmationResult,
>(
  params: VerifyOtpFlowParams<TConfirmation>
): Promise<"verified" | "invalid_otp" | "no_confirmation" | "failed" | "aborted"> {
  const code = params.otp.join("");
  if (code.length !== 6) {
    if (params.mountedRef.current) {
      params.showToast("Please enter all 6 digits", "error");
    }
    return "invalid_otp";
  }

  if (!params.confirmation) {
    if (params.mountedRef.current) {
      params.showToast("Session expired. Please request a new OTP.", "error");
    }
    return "no_confirmation";
  }

  const attemptGeneration = params.lifecycleGenerationRef.current;
  const isCurrentLifecycle = () =>
    params.mountedRef.current &&
    params.lifecycleGenerationRef.current === attemptGeneration;

  if (isCurrentLifecycle()) {
    params.setLoading(true);
  }

  try {
    await params.confirmation.confirm(code);
    params.disposeRecaptcha();

    if (!isCurrentLifecycle()) {
      return "aborted";
    }

    params.showToast("Login successful!", "success");
    params.onSuccess?.();
    return "verified";
  } catch (err: unknown) {
    if (!isCurrentLifecycle()) {
      return "aborted";
    }

    const message =
      err instanceof Error && err.message ? err.message : "Invalid OTP";
    params.showToast(message, "error");
    params.setOtp(["", "", "", "", "", ""]);
    params.focusFirstOtpInput();
    return "failed";
  } finally {
    if (isCurrentLifecycle()) {
      params.setLoading(false);
    }
  }
}
