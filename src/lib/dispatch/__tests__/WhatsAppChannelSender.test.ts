import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DispatchJob } from "../types";

const { isChannelAllowedMock, getTemplateMock, renderTemplateMock } = vi.hoisted(() => ({
  isChannelAllowedMock: vi.fn(),
  getTemplateMock: vi.fn(),
  renderTemplateMock: vi.fn(),
}));

vi.mock("../preferenceGate", () => ({
  isChannelAllowed: (...args: unknown[]) => isChannelAllowedMock(...args),
}));

vi.mock("../NotificationTemplateRepo", () => ({
  getTemplate: (...args: unknown[]) => getTemplateMock(...args),
  renderTemplate: (...args: unknown[]) => renderTemplateMock(...args),
}));

import { WhatsAppChannelSender } from "../channels/WhatsAppChannelSender";

function makeJob(overrides: Partial<DispatchJob> = {}): DispatchJob {
  return {
    id: "whatsapp_order_test_1",
    type: "whatsapp_notify",
    payload: {
      orderId: "order_test_1",
      merchantId: "demo-merchant-1",
      message: "New order received! Order #DER_TEST_1",
    },
    ...overrides,
  };
}

describe("WhatsAppChannelSender — Preview-only mock safeguards", () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.WHATSAPP_API_URL;
    delete process.env.WHATSAPP_API_KEY;
    delete process.env.WHATSAPP_PREVIEW_MOCK;
    delete process.env.VERCEL_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";

    isChannelAllowedMock.mockReset();
    isChannelAllowedMock.mockResolvedValue(true);
    getTemplateMock.mockReset();
    getTemplateMock.mockResolvedValue(null);
    renderTemplateMock.mockReset();

    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("activates simulated mock dispatch only in Preview when explicitly opted in and credentials are missing", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.WHATSAPP_PREVIEW_MOCK = "true";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const sender = new WhatsAppChannelSender();
    const result = await sender.send(makeJob());

    expect(result).toEqual({
      success: true,
      jobId: "whatsapp_order_test_1",
      jobType: "whatsapp_notify",
      attempts: 1,
      lastError: null,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);

    const logged = JSON.parse(String(infoSpy.mock.calls[0][0]));
    expect(logged).toMatchObject({
      level: "info",
      mock: true,
      simulated: true,
      channel: "whatsapp",
      env: "preview",
      orderId: "order_test_1",
      merchantId: "demo-merchant-1",
    });
    expect(logged.message).toContain("PREVIEW_MOCK_DISPATCH");
  });

  it("rejects mock dispatch in Production even if WHATSAPP_PREVIEW_MOCK=true", async () => {
    process.env.VERCEL_ENV = "production";
    process.env.WHATSAPP_PREVIEW_MOCK = "true";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const sender = new WhatsAppChannelSender();
    const result = await sender.send(makeJob());

    expect(result).toEqual({
      success: false,
      jobId: "whatsapp_order_test_1",
      jobType: "whatsapp_notify",
      attempts: 0,
      lastError: "WhatsApp API not configured (WHATSAPP_API_URL or WHATSAPP_API_KEY missing)",
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it("fails closed in Preview when WHATSAPP_PREVIEW_MOCK is absent or false", async () => {
    process.env.VERCEL_ENV = "preview";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const sender = new WhatsAppChannelSender();

    const unsetResult = await sender.send(makeJob());
    expect(unsetResult.success).toBe(false);
    expect(unsetResult.lastError).toContain("WhatsApp API not configured");

    process.env.WHATSAPP_PREVIEW_MOCK = "false";
    const falseResult = await sender.send(makeJob());
    expect(falseResult.success).toBe(false);
    expect(falseResult.lastError).toContain("WhatsApp API not configured");

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it("gives precedence to real WhatsApp credentials over Preview mock", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.WHATSAPP_PREVIEW_MOCK = "true";
    process.env.WHATSAPP_API_URL = "https://whatsapp.sandbox.example/messages";
    process.env.WHATSAPP_API_KEY = "real_test_key";

    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    globalThis.fetch = fetchMock;

    const sender = new WhatsAppChannelSender();
    const result = await sender.send(makeJob());

    expect(result).toEqual({
      success: true,
      jobId: "whatsapp_order_test_1",
      jobType: "whatsapp_notify",
      attempts: 1,
      lastError: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://whatsapp.sandbox.example/messages",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer real_test_key",
        }),
      })
    );
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it("preserves real HTTP retry behavior when configured provider returns transient errors", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.WHATSAPP_PREVIEW_MOCK = "true";
    process.env.WHATSAPP_API_URL = "https://whatsapp.sandbox.example/messages";
    process.env.WHATSAPP_API_KEY = "real_test_key";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Server error", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    globalThis.fetch = fetchMock;

    const sender = new WhatsAppChannelSender();
    const result = await sender.send(makeJob());

    expect(result).toEqual({
      success: true,
      jobId: "whatsapp_order_test_1",
      jobType: "whatsapp_notify",
      attempts: 2,
      lastError: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preserves user preference opt-out without calling fetch or Preview mock", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.WHATSAPP_PREVIEW_MOCK = "true";
    isChannelAllowedMock.mockResolvedValue(false);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const sender = new WhatsAppChannelSender();
    const result = await sender.send(
      makeJob({
        payload: {
          userId: "user_muted",
          orderId: "order_test_1",
          merchantId: "demo-merchant-1",
          message: "Muted order message",
        },
      })
    );

    expect(isChannelAllowedMock).toHaveBeenCalledWith("user_muted", "whatsapp");
    expect(result).toEqual({
      success: true,
      jobId: "whatsapp_order_test_1",
      jobType: "whatsapp_notify",
      attempts: 0,
      lastError: null,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });
});
