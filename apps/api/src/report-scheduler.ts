import { CreateScheduleCommand } from "@aws-sdk/client-scheduler";
import type { ReportCutoff } from "@sl-notify/domain";
import { scheduler } from "./aws.js";
import { getConfig } from "./config.js";

const cutoffs: Array<{ cutoff: ReportCutoff; hours: number }> = [
  { cutoff: "24h", hours: 24 },
  { cutoff: "72h", hours: 72 },
  { cutoff: "7d", hours: 168 },
];

const atExpression = (date: Date): string => `at(${date.toISOString().replace(/\.\d{3}Z$/, "")})`;

export async function scheduleCampaignReports(campaignId: string, completedAt: string): Promise<void> {
  const config = getConfig();
  if (!config.reportFunctionArn || !config.schedulerRoleArn) throw new Error("Falta configurar el destino de reportes.");
  for (const { cutoff, hours } of cutoffs) {
    const when = new Date(new Date(completedAt).getTime() + hours * 3_600_000);
    try {
      await scheduler.send(
        new CreateScheduleCommand({
          Name: `sl-${campaignId.slice(0, 8)}-${cutoff}`,
          Description: `Reporte ${cutoff} de la campaña ${campaignId}`,
          ScheduleExpression: atExpression(when),
          ScheduleExpressionTimezone: "UTC",
          FlexibleTimeWindow: { Mode: "OFF" },
          ActionAfterCompletion: "DELETE",
          Target: {
            Arn: config.reportFunctionArn,
            RoleArn: config.schedulerRoleArn,
            Input: JSON.stringify({ campaignId, cutoff, scheduledFor: when.toISOString() }),
          },
        }),
      );
    } catch (error) {
      if ((error as { name?: string }).name !== "ConflictException") throw error;
    }
  }
}
