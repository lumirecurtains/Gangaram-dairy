// ============================================================
// POST /api/v1/ai/support-chat — AI Support Chat (Disabled)
// Module 15 — Honestly unavailable until LLM provider setup
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { checkRateLimit } from "@/lib/security/rateLimiter";

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    const rl = await checkRateLimit(user.uid, "ai:chat");
    if (!rl.allowed) {
      return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
    }

    return NextResponse.json(
      {
        error: "AI support chat is currently unavailable on this deployment.",
        code: "AI_CHAT_UNAVAILABLE",
      },
      { status: 503 }
    );
  } catch (err: unknown) {
    const status = getAuthErrorStatus(err);
    const message =
      status === 401 || status === 403
        ? err instanceof Error
          ? err.message
          : "Unauthorized"
        : "Internal server error";
    return NextResponse.json({ error: message }, { status });
  }
}
