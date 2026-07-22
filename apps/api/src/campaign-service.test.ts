import type { Recipient } from "@sl-notify/domain";
import { describe, expect, it } from "vitest";
import { selectCanary } from "./campaign-service.js";

const recipients = (domain: string, count: number, offset: number): Recipient[] => Array.from({ length: count }, (_, index) => ({
  campaignId: "campaign",
  rowId: String(offset + index).padStart(7, "0"),
  rowNumber: offset + index + 2,
  recordId: `R-${offset + index}`,
  email: `persona${offset + index}@${domain}`,
  emailHash: `h-${offset + index}`,
  campaignEmailKey: `campaign#h-${offset + index}`,
  status: "PENDING",
  sendPhase: "FULL",
  dispatchKey: "campaign#FULL#PENDING",
  variables: {},
  validationErrors: [],
  validationWarnings: [],
  fingerprint: String(offset + index).padStart(7, "0"),
  updatedAt: "2026-07-21T00:00:00.000Z",
  expiresAt: 0,
}));

describe("canario", () => {
  it("mantiene una muestra proporcional entre los dominios principales", () => {
    const source = [
      ...recipients("gmail.com", 900, 0),
      ...recipients("hotmail.com", 90, 900),
      ...recipients("otro.test", 10, 990),
    ];
    const sample = selectCanary(source, 100);
    const byDomain = sample.reduce<Record<string, Recipient[]>>((groups, recipient) => {
      const domain = recipient.email.split("@")[1]!;
      (groups[domain] ??= []).push(recipient);
      return groups;
    }, {});
    expect(sample).toHaveLength(100);
    expect(byDomain["gmail.com"]).toHaveLength(90);
    expect(byDomain["hotmail.com"]).toHaveLength(9);
    expect(byDomain["otro.test"]).toHaveLength(1);
  });
});
