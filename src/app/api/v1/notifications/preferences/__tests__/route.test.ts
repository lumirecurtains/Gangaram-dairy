import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyAuth = vi.fn();
const mockDocs: Record<string, Record<string, unknown>> = {};

vi.mock("@/lib/api/verifyAuth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/verifyAuth")>(
    "@/lib/api/verifyAuth"
  );
  return {
    ...actual,
    verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  };
});

vi.mock("@/lib/firebaseAdmin", () => ({
  getAdminApp: vi.fn(),
}));

vi.mock("firebase-admin/firestore", () => {
  const getFirestore = () => ({
    collection: (col: string) => ({
      doc: (id: string) => {
        const path = `${col}/${id}`;
        return {
          get: async () => ({
            exists: Boolean(mockDocs[path]),
            data: () => mockDocs[path],
          }),
          set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
            mockDocs[path] = opts?.merge
              ? { ...(mockDocs[path] || {}), ...data }
              : { ...data };
          },
        };
      },
    }),
  });

  return {
    getFirestore,
    Timestamp: {
      now: () => ({ seconds: 1700000000, nanoseconds: 0 }),
    },
  };
});

import { AuthError } from "@/lib/api/verifyAuth";
import { GET, PUT } from "../route";

function makeGetReq() {
  return new NextRequest("http://localhost/api/v1/notifications/preferences", {
    method: "GET",
    headers: { Authorization: "Bearer test-token" },
  });
}

function makePutReq(rawBody: string) {
  return new NextRequest("http://localhost/api/v1/notifications/preferences", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: rawBody,
  });
}

describe("GET/PUT /api/v1/notifications/preferences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(mockDocs)) delete mockDocs[key];
  });

  it("GET returns 200 with default preferences when no document exists", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });

    const res = await GET(makeGetReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "user-1",
      preferences: {
        whatsappEnabled: true,
        smsEnabled: true,
        pushEnabled: true,
        marketingOptIn: false,
      },
    });
  });

  it("GET returns 200 with stored user preferences", async () => {
    mockDocs["notificationPreferences/user-2"] = {
      whatsappEnabled: false,
      smsEnabled: true,
      pushEnabled: false,
      marketingOptIn: true,
    };
    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-2" });

    const res = await GET(makeGetReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "user-2",
      preferences: {
        whatsappEnabled: false,
        smsEnabled: true,
        pushEnabled: false,
        marketingOptIn: true,
      },
    });
  });

  it("PUT updates valid canonical boolean fields and returns authoritative preferences", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });

    const res = await PUT(
      makePutReq(JSON.stringify({ whatsappEnabled: false, marketingOptIn: true }))
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      success: true,
      userId: "user-1",
      preferences: {
        whatsappEnabled: false,
        smsEnabled: true,
        pushEnabled: true,
        marketingOptIn: true,
      },
    });
    expect(mockDocs["notificationPreferences/user-1"]?.whatsappEnabled).toBe(false);
    expect(mockDocs["notificationPreferences/user-1"]?.marketingOptIn).toBe(true);
  });

  it("PUT returns 400 for malformed JSON", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });
    const res = await PUT(makePutReq("{bad-json"));
    expect(res.status).toBe(400);
  });

  it("PUT returns 400 for null, primitive, array, and empty object bodies", async () => {
    for (const raw of ["null", '"string"', "42", "true", "[]", "{}"]) {
      mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });
      const res = await PUT(makePutReq(raw));
      expect(res.status).toBe(400);
    }
  });

  it("PUT returns 400 for unknown keys (including legacy keys)", async () => {
    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });
    const resLegacy = await PUT(makePutReq(JSON.stringify({ orderUpdates: true })));
    expect(resLegacy.status).toBe(400);

    mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });
    const resMixed = await PUT(
      makePutReq(JSON.stringify({ whatsappEnabled: false, unknownFlag: true }))
    );
    expect(resMixed.status).toBe(400);
    expect(mockDocs["notificationPreferences/user-1"]).toBeUndefined();
  });

  it("PUT returns 400 for non-boolean values on allowed fields", async () => {
    for (const payload of [
      { whatsappEnabled: "true" },
      { smsEnabled: 1 },
      { pushEnabled: null },
      { marketingOptIn: {} },
    ]) {
      mockVerifyAuth.mockResolvedValueOnce({ uid: "user-1" });
      const res = await PUT(makePutReq(JSON.stringify(payload)));
      expect(res.status).toBe(400);
    }
  });

  it("GET and PUT return 401 when unauthorized", async () => {
    mockVerifyAuth.mockRejectedValueOnce(
      new AuthError("Missing or invalid Authorization header", 401)
    );
    expect((await GET(makeGetReq())).status).toBe(401);

    mockVerifyAuth.mockRejectedValueOnce(
      new AuthError("Authorization failed: ID token has been revoked", 401)
    );
    expect((await PUT(makePutReq(JSON.stringify({ smsEnabled: false })))).status).toBe(401);
  });

  it("GET and PUT return 403 (not 500) when user is banned", async () => {
    mockVerifyAuth.mockRejectedValueOnce(new AuthError("Forbidden: User is banned", 403));
    expect((await GET(makeGetReq())).status).toBe(403);

    mockVerifyAuth.mockRejectedValueOnce(new AuthError("Forbidden: User is banned", 403));
    expect((await PUT(makePutReq(JSON.stringify({ smsEnabled: false })))).status).toBe(403);
  });
});
