import { describe, expect, it } from "vitest";
import { normalizeEvent } from "./event-worker.js";

describe("eventos SES", () => {
  it("extrae tags no sensibles y normaliza delivery", () => {
    const event = normalizeEvent({
      detail: {
        eventType: "Delivery",
        mail: {
          messageId: "ses-123",
          timestamp: "2026-07-21T10:00:00.000Z",
          tags: { campaignId: ["campaign-1"], recipientId: ["0000002"] },
        },
        delivery: { timestamp: "2026-07-21T10:00:01.000Z" },
      },
    });
    expect(event).toMatchObject({ type: "DELIVERY", campaignId: "campaign-1", rowId: "0000002", messageId: "ses-123" });
  });
});
