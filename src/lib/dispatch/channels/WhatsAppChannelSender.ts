// ============================================================
// WHATSAPP CHANNEL SENDER — Gangaram Notifications
// Module 12 — Sends WhatsApp notifications via configured provider
// ============================================================

import type { ChannelSender } from "../ChannelSender";
import type { DispatchJob, DispatchResult } from "../types";
import { withRetry } from "../withRetry";
import { getTemplate, renderTemplate } from "../NotificationTemplateRepo";
import { isChannelAllowed } from "../preferenceGate";

export class WhatsAppChannelSender implements ChannelSender {
  readonly channel = "whatsapp" as const;

  async send(job: DispatchJob): Promise<DispatchResult> {
    const userId = job.payload.userId as string | undefined;

    // Check user preference — muted channel = no-op success
    if (userId) {
      const allowed = await isChannelAllowed(userId, "whatsapp");
      if (!allowed) {
        return {
          success: true,
          jobId: job.id,
          jobType: job.type,
          attempts: 0,
          lastError: null,
        };
      }
    }

    const url = process.env.WHATSAPP_API_URL?.trim();
    const apiKey = process.env.WHATSAPP_API_KEY?.trim();



    let messageBody = (job.payload.message as string) || "";
    const templateKey = job.payload.templateKey as string | undefined;
    if (templateKey) {
      const template = await getTemplate(templateKey);
      if (template) {
        messageBody = renderTemplate(template.bodyTemplate, job.payload as Record<string, string | number | undefined>);
      }
    }

    if (!url || !apiKey) {
      if (process.env.NODE_ENV === "development") {
        console.log(`[DEV_SIMULATION] WhatsApp sent to ${job.payload.phoneNumber}: ${messageBody}`);
        return {
          success: true,
          jobId: job.id,
          jobType: job.type,
          attempts: 1,
          lastError: null,
        };
      }

      if (
        process.env.VERCEL_ENV === "preview" &&
        process.env.WHATSAPP_PREVIEW_MOCK === "true"
      ) {
        console.info(
          JSON.stringify({
            level: "info",
            mock: true,
            simulated: true,
            channel: "whatsapp",
            env: "preview",
            message: "[PREVIEW_MOCK_DISPATCH] Simulated WhatsApp dispatch (no real message sent)",
            jobId: job.id,
            jobType: job.type,
            orderId: job.payload.orderId ?? null,
            merchantId: job.payload.merchantId ?? null,
          })
        );
        return {
          success: true,
          jobId: job.id,
          jobType: job.type,
          attempts: 1,
          lastError: null,
        };
      }

      return {
        success: false,
        jobId: job.id,
        jobType: job.type,
        attempts: 0,
        lastError: "WhatsApp API not configured (WHATSAPP_API_URL or WHATSAPP_API_KEY missing)",
      };
    }



    const result = await withRetry(async () => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          merchantId: job.payload.merchantId,
          orderId: job.payload.orderId,
          message: messageBody,
          to: job.payload.phoneNumber,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`WhatsApp API error (${res.status}): ${errBody}`);
      }

      return true;
    });

    return {
      success: result.success,
      jobId: job.id,
      jobType: job.type,
      attempts: result.attempts,
      lastError: result.lastError,
    };
  }
}
