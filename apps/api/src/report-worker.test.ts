import { describe, expect, it } from "vitest";
import { domainReports, isNonexistentMailbox, linkReports } from "./report-worker.js";
import type { Recipient } from "@sl-notify/domain";

const recipient = (overrides: Partial<Recipient>): Recipient => ({
  campaignId: "campaign",
  rowId: "1",
  rowNumber: 2,
  recordId: "a",
  email: "persona@example.com",
  emailHash: "hash",
  campaignEmailKey: "campaign#hash",
  status: "DELIVERED",
  sendPhase: "FULL",
  variables: {},
  validationErrors: [],
  validationWarnings: [],
  fingerprint: "fp",
  updatedAt: "2026-01-01T00:00:00Z",
  expiresAt: 1,
  acceptedAt: "2026-01-01T00:00:00Z",
  deliveredAt: "2026-01-01T00:00:01Z",
  ...overrides,
});

describe("reportes", () => {
  it("agrupa resultados por dominio", () => {
    const result = domainReports([recipient({}), recipient({ rowId: "2", recordId: "b", bounceType: "PERMANENT", deliveredAt: undefined })]);
    expect(result[0]).toMatchObject({ domain: "example.com", accepted: 2, delivered: 1, permanentBounces: 1 });
  });

  it("calcula clics únicos y totales por URL", () => {
    const result = linkReports([
      { eventId: "1", campaignId: "c", eventType: "CLICK", occurredAt: "1", recipientRowId: "a", link: "https://example.com" },
      { eventId: "2", campaignId: "c", eventType: "CLICK", occurredAt: "2", recipientRowId: "a", link: "https://example.com" },
      { eventId: "3", campaignId: "c", eventType: "CLICK", occurredAt: "3", recipientRowId: "b", link: "https://example.com" },
    ]);
    expect(result[0]).toMatchObject({ uniqueClicks: 2, totalClicks: 3 });
  });

  it("solo denomina inexistente a un buzón con diagnóstico permanente explícito", () => {
    expect(isNonexistentMailbox(recipient({ bounceType: "PERMANENT", diagnosticCode: "550 5.1.1 user does not exist" }))).toBe(true);
    expect(isNonexistentMailbox(recipient({ bounceType: "TRANSIENT", diagnosticCode: "mailbox temporarily unavailable" }))).toBe(false);
  });
});
