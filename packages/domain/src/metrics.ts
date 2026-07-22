import type { CampaignMetrics } from "./types.js";

export interface CalculatedRates {
  deliveryRate: number;
  uniqueOpenRate: number;
  uniqueClickRate: number;
  permanentBounceRate: number;
  complaintRate: number;
}

const rate = (value: number, denominator: number): number => (denominator > 0 ? value / denominator : 0);

export function calculateRates(metrics: CampaignMetrics): CalculatedRates {
  return {
    deliveryRate: rate(metrics.delivered, metrics.accepted),
    uniqueOpenRate: rate(metrics.uniqueOpens, metrics.delivered),
    uniqueClickRate: rate(metrics.uniqueClicks, metrics.delivered),
    permanentBounceRate: rate(metrics.permanentBounces, metrics.accepted),
    complaintRate: rate(metrics.complaints, metrics.delivered),
  };
}

export function reputationDecision(metrics: CampaignMetrics): { warning: boolean; pause: boolean; reasons: string[] } {
  if (metrics.accepted < 500) return { warning: false, pause: false, reasons: [] };
  const rates = calculateRates(metrics);
  const reasons: string[] = [];
  if (rates.permanentBounceRate >= 0.025) reasons.push("rebotes permanentes ≥ 2,5 %");
  if (rates.complaintRate >= 0.0005) reasons.push("quejas ≥ 0,05 %");
  return {
    warning: reasons.length > 0,
    pause: rates.permanentBounceRate >= 0.05 || rates.complaintRate >= 0.001,
    reasons,
  };
}
