import { randomUUID } from "node:crypto";
import { expiryEpoch } from "./config.js";
import { writeAudit } from "./repository.js";

export async function audit(
  campaignId: string,
  action: string,
  actor: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  const at = new Date().toISOString();
  await writeAudit({
    campaignId,
    sortKey: `${at}#${randomUUID()}`,
    action,
    actor,
    at,
    details,
    expiresAt: expiryEpoch(),
  });
}
