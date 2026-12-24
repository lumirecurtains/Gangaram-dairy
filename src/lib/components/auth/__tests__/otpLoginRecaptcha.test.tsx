import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import {
  LOGIN_FORM_NOT_READY_ERROR,
  createRecaptchaController,
  executeSendOtpFlow,
  executeVerifyOtpFlow,
  isSafeSameOriginRedirect,
  persistSafeLoginRedirect,
  type MutableRef,
  type RecaptchaHostElementLike,
  type RecaptchaParameters,
  type RecaptchaVerifierLike,
  type RecaptchaWidgetElementLike,
} from "@/lib/auth/recaptchaLifecycle";
import { OTPLogin } from "@/lib/components/auth/OTPLogin";

interface MockWidget extends RecaptchaWidgetElementLike {
  id: number;
  tagName: string;
  removed: boolean;
  remove: Mock<() => void>;
}

interface MockHost extends RecaptchaHostElementLike<MockWidget> {
  children: MockWidget[];
  appendChild: Mock<(child: MockWidget) => MockWidget>;
  replaceChildren: Mock<() => void>;
}

interface MockVerifier extends RecaptchaVerifierLike {
  id: number;
  container: MockWidget;
  parameters: RecaptchaParameters;
  clear: Mock<() => void>;
}

function createMockHost(): MockHost {
  const host: MockHost = {
    children: [],
    appendChild: vi.fn((child: MockWidget) => {
      host.children.push(child);
      return child;
    }),
    replaceChildren: vi.fn(() => {
      host.children = [];
    }),
  };
  return host;
}

function createWidgetFactory() {
  let seq = 0;
  return vi.fn((): MockWidget => {
    const widget: MockWidget = {
      id: ++seq,
      tagName: "DIV",
      removed: false,
      remove: vi.fn(() => {
        widget.removed = true;
      }),
    };
    return widget;
  });
}

function createVerifierFactory(options?: { throwOnClear?: boolean }) {
  let seq = 0;
  const instances: MockVerifier[] = [];
  const factory = vi.fn(
    (_auth: { name: string }, container: MockWidget, parameters: RecaptchaParameters): MockVerifier => {
      const verifier: MockVerifier = {
        id: ++seq,
        container,
        parameters,
        clear: vi.fn(() => {
          if (options?.throwOnClear) {
            throw new Error("reCAPTCHA client element has been removed");
          }
        }),
      };
      instances.push(verifier);
      return verifier;
    }
  );
  return { factory, instances };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Batch 7: OTPLogin RecaptchaVerifier Lifecycle & DOM Cleanup", () => {
  const fakeAuth = { name: "mock-firebase-auth" };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("1. never reads or writes window.recaptchaVerifier (runtime & source check)", () => {
    const windowRecaptchaGetter = vi.fn(() => undefined);
    const windowRecaptchaSetter = vi.fn();
    const fakeWindow: Record<string, unknown> = {};
    Object.defineProperty(fakeWindow, "recaptchaVerifier", {
      get: windowRecaptchaGetter,
      set: windowRecaptchaSetter,
      configurable: true,
    });
    vi.stubGlobal("window", fakeWindow);

    const hostRef: MutableRef<MockHost | null> = { current: createMockHost() };
    const createWidgetElement = createWidgetFactory();
    const { factory } = createVerifierFactory();

    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement,
      createVerifierInstance: factory,
    });

    controller.createRecaptchaVerifier(fakeAuth);
    controller.disposeRecaptcha();

    expect(windowRecaptchaGetter).not.toHaveBeenCalled();
    expect(windowRecaptchaSetter).not.toHaveBeenCalled();

    const otpLoginSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/components/auth/OTPLogin.tsx"),
      "utf8"
    );
    const lifecycleSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/auth/recaptchaLifecycle.ts"),
      "utf8"
    );
    expect(otpLoginSource).not.toContain("window.recaptchaVerifier");
    expect(otpLoginSource).not.toContain("recaptchaVerifier");
    expect(otpLoginSource).not.toContain('id="recaptcha-container"');
    expect(lifecycleSource).not.toContain("window.recaptchaVerifier");
  });

  it("2 & 3. creates a dedicated child DOM element inside host and passes the actual DOM node (not string ID) to RecaptchaVerifier", () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const createWidgetElement = createWidgetFactory();
    const { factory, instances } = createVerifierFactory();

    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement,
      createVerifierInstance: factory,
    });

    const verifier = controller.createRecaptchaVerifier(fakeAuth);

    expect(createWidgetElement).toHaveBeenCalledTimes(1);
    expect(host.appendChild).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(1);

    const createdWidget = host.children[0];
    expect(controller.getWidgetElement()).toBe(createdWidget);
    expect(controller.getVerifier()).toBe(verifier);

    expect(factory).toHaveBeenCalledTimes(1);
    const [passedAuth, passedContainer, passedParams] = factory.mock.calls[0];
    expect(passedAuth).toBe(fakeAuth);
    expect(typeof passedContainer).toBe("object");
    expect(typeof passedContainer).not.toBe("string");
    expect(passedContainer).toBe(createdWidget);
    expect(passedParams.size).toBe("invisible");
    expect(typeof passedParams["expired-callback"]).toBe("function");
    expect(typeof passedParams["error-callback"]).toBe("function");
    expect(instances[0].container).toBe(createdWidget);
  });

  it("throws LOGIN_FORM_NOT_READY_ERROR when host ref is missing", () => {
    const hostRef: MutableRef<MockHost | null> = { current: null };
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: createVerifierFactory().factory,
    });

    expect(() => controller.createRecaptchaVerifier(fakeAuth)).toThrow(
      LOGIN_FORM_NOT_READY_ERROR
    );
  });

  it("4. unmount calls verifier.clear(), removes dedicated child, empties host, and is idempotent", () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const createWidgetElement = createWidgetFactory();
    const { factory, instances } = createVerifierFactory();

    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement,
      createVerifierInstance: factory,
    });

    controller.createRecaptchaVerifier(fakeAuth);
    const widget = controller.getWidgetElement()!;
    const verifier = instances[0];
    host.replaceChildren.mockClear();

    // Simulate React effect cleanup on unmount
    controller.disposeRecaptcha();

    expect(verifier.clear).toHaveBeenCalledTimes(1);
    expect(widget.remove).toHaveBeenCalledTimes(1);
    expect(host.replaceChildren).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(0);
    expect(controller.getVerifier()).toBeNull();
    expect(controller.getWidgetElement()).toBeNull();

    // Idempotent second disposal does not call clear() again or throw
    expect(() => controller.disposeRecaptcha()).not.toThrow();
    expect(verifier.clear).toHaveBeenCalledTimes(1);
  });

  it("5. React StrictMode mount -> unmount -> remount produces clean independent lifecycle instances", async () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const mountedRef: MutableRef<boolean> = { current: false };
    const sendInFlightRef: MutableRef<boolean> = { current: false };
    const lifecycleGenerationRef: MutableRef<number> = { current: 0 };

    const createWidgetElement = createWidgetFactory();
    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement,
      createVerifierInstance: factory,
    });

    // StrictMode Mount #1
    mountedRef.current = true;
    lifecycleGenerationRef.current += 1;

    const deferredAttempt1 = createDeferred<{ confirm: ReturnType<typeof vi.fn> }>();
    const setConfirmation = vi.fn();
    const setStep = vi.fn();
    const setLoading = vi.fn();
    const setResendCooldown = vi.fn();
    const showToast = vi.fn();

    const p1 = executeSendOtpFlow({
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone: () => deferredAttempt1.promise,
      setLoading,
      setConfirmation,
      setStep,
      setResendCooldown,
      showToast,
    });

    const firstVerifier = instances[0];
    const firstWidget = firstVerifier.container;

    // StrictMode Unmount #1 cleanup
    mountedRef.current = false;
    lifecycleGenerationRef.current += 1;
    sendInFlightRef.current = false;
    controller.disposeRecaptcha();

    expect(firstVerifier.clear).toHaveBeenCalledTimes(1);
    expect(firstWidget.remove).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(0);

    // StrictMode Remount #2 (reusing same refs, as React 19 StrictMode does)
    mountedRef.current = true;
    lifecycleGenerationRef.current += 1;

    // Resolve stale mount #1 promise AFTER remount #2 — must NOT mutate remount #2 state
    deferredAttempt1.resolve({ confirm: vi.fn() });
    await expect(p1).resolves.toBe("aborted");
    expect(setConfirmation).not.toHaveBeenCalled();
    expect(setStep).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();

    // Fresh attempt on Mount #2 creates brand new verifier and widget
    const confirmation2 = { confirm: vi.fn() };
    const status2 = await executeSendOtpFlow({
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone: async () => confirmation2,
      setLoading,
      setConfirmation,
      setStep,
      setResendCooldown,
      showToast,
    });

    expect(status2).toBe("sent");
    expect(instances).toHaveLength(2);
    expect(instances[1]).not.toBe(firstVerifier);
    expect(instances[1].container).not.toBe(firstWidget);
    expect(setConfirmation).toHaveBeenCalledWith(confirmation2);
    expect(setStep).toHaveBeenCalledWith("otp");
  });

  it("6. verifier.clear() throwing does not crash cleanup and still empties host", () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const { factory, instances } = createVerifierFactory({ throwOnClear: true });

    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    controller.createRecaptchaVerifier(fakeAuth);
    const widget = controller.getWidgetElement()!;
    host.replaceChildren.mockClear();

    expect(() => controller.disposeRecaptcha()).not.toThrow();
    expect(instances[0].clear).toHaveBeenCalledTimes(1);
    expect(widget.remove).toHaveBeenCalledTimes(1);
    expect(host.replaceChildren).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(0);
    expect(controller.getVerifier()).toBeNull();
    expect(controller.getWidgetElement()).toBeNull();
  });

  it("7 & 8. failed signInWithPhoneNumber disposes old verifier, and retry creates fresh verifier and child DOM node", async () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const mountedRef: MutableRef<boolean> = { current: true };
    const sendInFlightRef: MutableRef<boolean> = { current: false };
    const lifecycleGenerationRef: MutableRef<number> = { current: 1 };

    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    const showToast = vi.fn();
    const setLoading = vi.fn();
    const setConfirmation = vi.fn();
    const setStep = vi.fn();
    const setResendCooldown = vi.fn();

    // First attempt fails
    const result1 = await executeSendOtpFlow({
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone: async () => {
        throw new Error("auth/too-many-requests");
      },
      setLoading,
      setConfirmation,
      setStep,
      setResendCooldown,
      showToast,
    });

    expect(result1).toBe("failed");
    expect(instances).toHaveLength(1);
    expect(instances[0].clear).toHaveBeenCalledTimes(1);
    expect(instances[0].container.remove).toHaveBeenCalledTimes(1);
    expect(host.children).toHaveLength(0);
    expect(controller.getVerifier()).toBeNull();
    expect(sendInFlightRef.current).toBe(false);
    expect(showToast).toHaveBeenCalledWith("auth/too-many-requests", "error");

    // Retry succeeds with a fresh verifier and fresh child DOM node
    const confirmation = { confirm: vi.fn() };
    const result2 = await executeSendOtpFlow({
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone: async () => confirmation,
      setLoading,
      setConfirmation,
      setStep,
      setResendCooldown,
      showToast,
    });

    expect(result2).toBe("sent");
    expect(instances).toHaveLength(2);
    expect(instances[1]).not.toBe(instances[0]);
    expect(instances[1].container).not.toBe(instances[0].container);
    expect(host.children).toHaveLength(1);
    expect(host.children[0]).toBe(instances[1].container);
    expect(setConfirmation).toHaveBeenCalledWith(confirmation);
    expect(setStep).toHaveBeenCalledWith("otp");
  });

  it("9. Resend OTP disposes previous verifier before creating a fresh verifier and child node", async () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const mountedRef: MutableRef<boolean> = { current: true };
    const sendInFlightRef: MutableRef<boolean> = { current: false };
    const lifecycleGenerationRef: MutableRef<number> = { current: 1 };

    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    const baseParams = {
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a: { name: string }) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone: async () => ({ confirm: vi.fn() }),
      setLoading: vi.fn(),
      setConfirmation: vi.fn(),
      setStep: vi.fn(),
      setResendCooldown: vi.fn(),
      showToast: vi.fn(),
    };

    // Initial send
    await executeSendOtpFlow(baseParams);
    const firstVerifier = instances[0];
    const firstWidget = firstVerifier.container;

    // Resend OTP explicitly disposes before starting the new attempt
    controller.disposeRecaptcha();
    expect(firstVerifier.clear).toHaveBeenCalledTimes(1);
    expect(firstWidget.remove).toHaveBeenCalledTimes(1);
    expect(controller.getVerifier()).toBeNull();

    await executeSendOtpFlow(baseParams);
    expect(instances).toHaveLength(2);
    expect(instances[1]).not.toBe(firstVerifier);
    expect(instances[1].container).not.toBe(firstWidget);
    expect(host.children).toHaveLength(1);
  });

  it("10. Change phone number disposes previous verifier and empties host", async () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    controller.createRecaptchaVerifier(fakeAuth);
    const verifier = instances[0];
    const widget = verifier.container;

    // Simulate handleChangePhone
    controller.disposeRecaptcha();

    expect(verifier.clear).toHaveBeenCalledTimes(1);
    expect(widget.remove).toHaveBeenCalledTimes(1);
    expect(host.replaceChildren).toHaveBeenCalled();
    expect(host.children).toHaveLength(0);
    expect(controller.getVerifier()).toBeNull();
  });

  it("11. unmount during in-flight signInWithPhoneNumber triggers zero state updates or toasts on resolve or reject", async () => {
    // Subcase A: resolves after unmount
    {
      const host = createMockHost();
      const hostRef: MutableRef<MockHost | null> = { current: host };
      const mountedRef: MutableRef<boolean> = { current: true };
      const sendInFlightRef: MutableRef<boolean> = { current: false };
      const lifecycleGenerationRef: MutableRef<number> = { current: 1 };
      const { factory } = createVerifierFactory();
      const controller = createRecaptchaController({
        recaptchaHostRef: hostRef,
        createWidgetElement: createWidgetFactory(),
        createVerifierInstance: factory,
      });

      const deferred = createDeferred<{ confirm: ReturnType<typeof vi.fn> }>();
      const setLoading = vi.fn();
      const setConfirmation = vi.fn();
      const setStep = vi.fn();
      const setResendCooldown = vi.fn();
      const showToast = vi.fn();

      const promise = executeSendOtpFlow({
        phone: "9876543210",
        mountedRef,
        sendInFlightRef,
        lifecycleGenerationRef,
        getAuth: () => fakeAuth,
        createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
        disposeRecaptcha: () => controller.disposeRecaptcha(),
        signInWithPhone: () => deferred.promise,
        setLoading,
        setConfirmation,
        setStep,
        setResendCooldown,
        showToast,
      });

      // Clear the initial setLoading(true) call from before unmount
      setLoading.mockClear();

      // Unmount while in flight
      mountedRef.current = false;
      lifecycleGenerationRef.current += 1;
      sendInFlightRef.current = false;
      controller.disposeRecaptcha();

      deferred.resolve({ confirm: vi.fn() });
      await expect(promise).resolves.toBe("aborted");

      expect(setConfirmation).not.toHaveBeenCalled();
      expect(setStep).not.toHaveBeenCalled();
      expect(setResendCooldown).not.toHaveBeenCalled();
      expect(setLoading).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    }

    // Subcase B: rejects after unmount
    {
      const host = createMockHost();
      const hostRef: MutableRef<MockHost | null> = { current: host };
      const mountedRef: MutableRef<boolean> = { current: true };
      const sendInFlightRef: MutableRef<boolean> = { current: false };
      const lifecycleGenerationRef: MutableRef<number> = { current: 1 };
      const { factory } = createVerifierFactory();
      const controller = createRecaptchaController({
        recaptchaHostRef: hostRef,
        createWidgetElement: createWidgetFactory(),
        createVerifierInstance: factory,
      });

      const deferred = createDeferred<{ confirm: ReturnType<typeof vi.fn> }>();
      const setLoading = vi.fn();
      const showToast = vi.fn();

      const promise = executeSendOtpFlow({
        phone: "9876543210",
        mountedRef,
        sendInFlightRef,
        lifecycleGenerationRef,
        getAuth: () => fakeAuth,
        createRecaptchaVerifier: (a) => controller.createRecaptchaVerifier(a),
        disposeRecaptcha: () => controller.disposeRecaptcha(),
        signInWithPhone: () => deferred.promise,
        setLoading,
        setConfirmation: vi.fn(),
        setStep: vi.fn(),
        setResendCooldown: vi.fn(),
        showToast,
      });

      setLoading.mockClear();
      mountedRef.current = false;
      lifecycleGenerationRef.current += 1;
      sendInFlightRef.current = false;
      controller.disposeRecaptcha();

      deferred.reject(new Error("network-error"));
      await expect(promise).resolves.toBe("aborted");

      expect(setLoading).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    }
  });

  it("12. successful confirmation.confirm(code) disposes verifier BEFORE invoking onSuccess", async () => {
    const events: string[] = [];
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    controller.createRecaptchaVerifier(fakeAuth);
    const disposeSpy = vi.fn(() => {
      events.push("dispose");
      controller.disposeRecaptcha();
    });
    const onSuccess = vi.fn(() => {
      events.push("onSuccess");
    });
    const confirmation = {
      confirm: vi.fn(async () => {
        events.push("confirm");
        return {} as never;
      }),
    };

    const status = await executeVerifyOtpFlow({
      otp: ["1", "2", "3", "4", "5", "6"],
      confirmation,
      mountedRef: { current: true },
      lifecycleGenerationRef: { current: 1 },
      disposeRecaptcha: disposeSpy,
      setLoading: vi.fn(),
      setOtp: vi.fn(),
      focusFirstOtpInput: vi.fn(),
      showToast: vi.fn(),
      onSuccess,
    });

    expect(status).toBe("verified");
    expect(events).toEqual(["confirm", "dispose", "onSuccess"]);
    expect(instances[0].clear).toHaveBeenCalledTimes(1);
    expect(controller.getVerifier()).toBeNull();
    expect(host.children).toHaveLength(0);
  });

  it("expired-callback and error-callback cleanly dispose verifier and empty host", () => {
    const host = createMockHost();
    const hostRef: MutableRef<MockHost | null> = { current: host };
    const { factory, instances } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    // Trigger expired-callback
    controller.createRecaptchaVerifier(fakeAuth);
    instances[0].parameters["expired-callback"]();
    expect(instances[0].clear).toHaveBeenCalledTimes(1);
    expect(controller.getVerifier()).toBeNull();
    expect(host.children).toHaveLength(0);

    // Recreate and trigger error-callback
    controller.createRecaptchaVerifier(fakeAuth);
    instances[1].parameters["error-callback"]();
    expect(instances[1].clear).toHaveBeenCalledTimes(1);
    expect(controller.getVerifier()).toBeNull();
    expect(host.children).toHaveLength(0);
  });

  it("suppresses concurrent sendOTP submissions while a request is in flight", async () => {
    const hostRef: MutableRef<MockHost | null> = { current: createMockHost() };
    const mountedRef: MutableRef<boolean> = { current: true };
    const sendInFlightRef: MutableRef<boolean> = { current: false };
    const lifecycleGenerationRef: MutableRef<number> = { current: 1 };
    const { factory } = createVerifierFactory();
    const controller = createRecaptchaController({
      recaptchaHostRef: hostRef,
      createWidgetElement: createWidgetFactory(),
      createVerifierInstance: factory,
    });

    const deferred = createDeferred<{ confirm: ReturnType<typeof vi.fn> }>();
    const signInWithPhone = vi.fn(() => deferred.promise);

    const common = {
      phone: "9876543210",
      mountedRef,
      sendInFlightRef,
      lifecycleGenerationRef,
      getAuth: () => fakeAuth,
      createRecaptchaVerifier: (a: { name: string }) => controller.createRecaptchaVerifier(a),
      disposeRecaptcha: () => controller.disposeRecaptcha(),
      signInWithPhone,
      setLoading: vi.fn(),
      setConfirmation: vi.fn(),
      setStep: vi.fn(),
      setResendCooldown: vi.fn(),
      showToast: vi.fn(),
    };

    const first = executeSendOtpFlow(common);
    const second = executeSendOtpFlow(common);

    await expect(second).resolves.toBe("in_flight");
    expect(signInWithPhone).toHaveBeenCalledTimes(1);

    deferred.resolve({ confirm: vi.fn() });
    await expect(first).resolves.toBe("sent");
    expect(sendInFlightRef.current).toBe(false);
  });

  it("13. SSR renderToStaticMarkup(<OTPLogin />) causes zero sessionStorage access or mutation and renders empty host", () => {
    const getItem = vi.fn(() => null);
    const setItem = vi.fn();
    vi.stubGlobal("sessionStorage", { getItem, setItem });
    vi.stubGlobal("window", {
      location: { search: "?redirect=/checkout" },
      sessionStorage: { getItem, setItem },
    });

    const html = renderToStaticMarkup(React.createElement(OTPLogin));

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(html).toContain('class="sr-only"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('id="recaptcha-container"');
    expect(html).toContain("Send OTP");
  });

  it("14. rejects external and protocol-relative redirects and stores only valid same-origin relative redirects", () => {
    expect(isSafeSameOriginRedirect("/checkout")).toBe(true);
    expect(isSafeSameOriginRedirect("/orders?id=123")).toBe(true);
    expect(isSafeSameOriginRedirect("https://evil.com")).toBe(false);
    expect(isSafeSameOriginRedirect("http://evil.com/phish")).toBe(false);
    expect(isSafeSameOriginRedirect("//evil.com")).toBe(false);
    expect(isSafeSameOriginRedirect("/\\evil.com")).toBe(false);
    expect(isSafeSameOriginRedirect("javascript:alert(1)")).toBe(false);
    expect(isSafeSameOriginRedirect("")).toBe(false);
    expect(isSafeSameOriginRedirect(null)).toBe(false);

    const makeStorage = () => {
      const store = new Map<string, string>();
      return {
        store,
        getItem: vi.fn((k: string) => store.get(k) ?? null),
        setItem: vi.fn((k: string, v: string) => {
          store.set(k, v);
        }),
      };
    };

    // External URL blocked
    const sExternal = makeStorage();
    expect(persistSafeLoginRedirect("?redirect=https://evil.com", sExternal)).toBe(false);
    expect(sExternal.setItem).not.toHaveBeenCalled();

    // Protocol-relative URL blocked
    const sProtoRel = makeStorage();
    expect(persistSafeLoginRedirect("?redirect=//evil.com", sProtoRel)).toBe(false);
    expect(sProtoRel.setItem).not.toHaveBeenCalled();

    // Valid same-origin relative path stored
    const sValid = makeStorage();
    expect(persistSafeLoginRedirect("?redirect=/checkout", sValid)).toBe(true);
    expect(sValid.setItem).toHaveBeenCalledWith("loginRedirect", "/checkout");
    expect(sValid.store.get("loginRedirect")).toBe("/checkout");

    // Existing loginRedirect is not overwritten
    expect(persistSafeLoginRedirect("?redirect=/profile", sValid)).toBe(false);
    expect(sValid.store.get("loginRedirect")).toBe("/checkout");
  });
});
