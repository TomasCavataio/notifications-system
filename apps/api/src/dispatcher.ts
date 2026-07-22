import { GetAccountCommand } from "@aws-sdk/client-sesv2";
import { SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import { ScanCommand } from "@aws-sdk/lib-dynamodb";
import type { EventBridgeHandler } from "aws-lambda";
import type { Campaign } from "@sl-notify/domain";
import { dynamo, ses, sqs } from "./aws.js";
import { getConfig } from "./config.js";
import { queryRecipients } from "./repository.js";

async function dispatchCampaign(campaign: Campaign, capacity: number, perSecond: number): Promise<number> {
  const phase = campaign.state === "CANARY_RUNNING" ? "CANARY" : "FULL";
  const page = await queryRecipients(campaign.id, {
    statusKey: `${campaign.id}#${phase}#PENDING`,
    limit: Math.min(capacity, 1_000),
  });
  const selected = page.items.slice(0, capacity);
  for (let offset = 0; offset < selected.length; offset += 10) {
    const entries = selected.slice(offset, offset + 10).map((recipient, localIndex) => {
      const globalIndex = offset + localIndex;
      return {
        Id: `${recipient.rowId}-${globalIndex}`.slice(0, 80),
        MessageBody: JSON.stringify({ campaignId: campaign.id, rowId: recipient.rowId, phase }),
        DelaySeconds: Math.min(59, Math.floor(globalIndex / perSecond)),
      };
    });
    const response = await sqs.send(new SendMessageBatchCommand({ QueueUrl: getConfig().sendQueueUrl, Entries: entries }));
    if ((response.Failed?.length ?? 0) > 0) throw new Error(`Falló el encolado de ${response.Failed?.length} destinatarios.`);
  }
  return selected.length;
}

export const handler: EventBridgeHandler<"Scheduled Event", unknown, void> = async () => {
  const account = await ses.send(new GetAccountCommand({}));
  if (!account.SendingEnabled || !account.ProductionAccessEnabled) return;
  const maxRate = Number(account.SendQuota?.MaxSendRate ?? 0);
  const availableDaily = Math.max(0, Math.floor(Number(account.SendQuota?.Max24HourSend ?? 0) - Number(account.SendQuota?.SentLast24Hours ?? 0)));
  const perSecond = Math.max(1, Math.floor(maxRate * 0.8));
  let remaining = Math.min(availableDaily, perSecond * 60, 1_000);
  if (remaining <= 0) return;
  const result = await dynamo.send(
    new ScanCommand({
      TableName: getConfig().campaignsTable,
      FilterExpression: "#state IN (:canary, :running)",
      ExpressionAttributeNames: { "#state": "state" },
      ExpressionAttributeValues: { ":canary": "CANARY_RUNNING", ":running": "RUNNING" },
      Limit: 20,
    }),
  );
  const campaigns = (result.Items as Campaign[] | undefined)?.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)) ?? [];
  for (const campaign of campaigns) {
    if (remaining <= 0) break;
    remaining -= await dispatchCampaign(campaign, remaining, perSecond);
  }
};
