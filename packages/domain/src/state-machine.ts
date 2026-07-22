import type { CampaignState } from "./types.js";

const transitions: Record<CampaignState, readonly CampaignState[]> = {
  DRAFT: ["VALIDATING", "FAILED"],
  VALIDATING: ["DRAFT", "READY", "FAILED"],
  READY: ["VALIDATING", "INTERNAL_TESTED", "FAILED"],
  INTERNAL_TESTED: ["CANARY_RUNNING", "VALIDATING", "FAILED"],
  CANARY_RUNNING: ["AWAITING_APPROVAL", "PAUSED", "FAILED"],
  AWAITING_APPROVAL: ["RUNNING", "VALIDATING", "FAILED"],
  RUNNING: ["PAUSED", "SEND_COMPLETE", "FAILED"],
  PAUSED: ["CANARY_RUNNING", "AWAITING_APPROVAL", "RUNNING", "SEND_COMPLETE", "FAILED"],
  SEND_COMPLETE: ["CLOSED", "FAILED"],
  CLOSED: [],
  FAILED: ["DRAFT"],
};

export function canTransition(from: CampaignState, to: CampaignState): boolean {
  return transitions[from].includes(to);
}

export function assertTransition(from: CampaignState, to: CampaignState): void {
  if (!canTransition(from, to)) {
    throw new Error(`Transición de campaña no permitida: ${from} → ${to}`);
  }
}

export function resumableState(previous: CampaignState | undefined): "CANARY_RUNNING" | "RUNNING" {
  return previous === "CANARY_RUNNING" ? "CANARY_RUNNING" : "RUNNING";
}
