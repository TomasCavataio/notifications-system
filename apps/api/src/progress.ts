import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { Campaign, SendPhase } from "@sl-notify/domain";
import { dynamo } from "./aws.js";
import { audit } from "./audit.js";
import { getConfig } from "./config.js";
import { scheduleCampaignReports } from "./report-scheduler.js";

type MetricName = "accepted" | "notSent" | "unsubscribed";

export async function recordTerminalProgress(
  campaignId: string,
  phase: SendPhase,
  metric: MetricName,
  actor = "system",
): Promise<Campaign> {
  const counter = phase === "CANARY" ? "canaryProcessed" : "fullProcessed";
  const metricUpdate = metric === "unsubscribed"
    ? "metrics.#metric :one, metrics.notSent :one"
    : "metrics.#metric :one";
  const result = await dynamo.send(
    new UpdateCommand({
      TableName: getConfig().campaignsTable,
      Key: { id: campaignId },
      UpdateExpression: `ADD ${counter} :one, ${metricUpdate} SET updatedAt = :now`,
      ExpressionAttributeNames: { "#metric": metric },
      ExpressionAttributeValues: { ":one": 1, ":now": new Date().toISOString() },
      ReturnValues: "ALL_NEW",
    }),
  );
  const campaign = result.Attributes as Campaign;
  if (phase === "CANARY" && campaign.state === "CANARY_RUNNING" && campaign.canaryProcessed >= campaign.canaryTarget) {
    try {
      await dynamo.send(
        new UpdateCommand({
          TableName: getConfig().campaignsTable,
          Key: { id: campaignId },
          UpdateExpression: "SET #state = :next, updatedAt = :now",
          ConditionExpression: "#state = :current",
          ExpressionAttributeNames: { "#state": "state" },
          ExpressionAttributeValues: { ":next": "AWAITING_APPROVAL", ":current": "CANARY_RUNNING", ":now": new Date().toISOString() },
        }),
      );
      await audit(campaignId, "CANARY_COMPLETED", actor, { processed: campaign.canaryProcessed });
      campaign.state = "AWAITING_APPROVAL";
    } catch (error) {
      if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
    }
  }
  if (phase === "FULL" && campaign.state === "RUNNING" && campaign.fullProcessed >= campaign.fullTarget) {
    const completedAt = new Date().toISOString();
    try {
      await dynamo.send(
        new UpdateCommand({
          TableName: getConfig().campaignsTable,
          Key: { id: campaignId },
          UpdateExpression: "SET #state = :next, sendCompletedAt = :completedAt, updatedAt = :completedAt",
          ConditionExpression: "#state = :current",
          ExpressionAttributeNames: { "#state": "state" },
          ExpressionAttributeValues: { ":next": "SEND_COMPLETE", ":current": "RUNNING", ":completedAt": completedAt },
        }),
      );
      await scheduleCampaignReports(campaignId, completedAt);
      await audit(campaignId, "SENDING_COMPLETED", actor, { completedAt });
      campaign.state = "SEND_COMPLETE";
      campaign.sendCompletedAt = completedAt;
    } catch (error) {
      if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
    }
  }
  return campaign;
}
