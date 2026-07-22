import { randomUUID } from "node:crypto";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Campaign, Recipient, SendPhase } from "@sl-notify/domain";
import { dynamo } from "./aws.js";
import { getConfig } from "./config.js";
import { recordTerminalProgress } from "./progress.js";
import { getCampaign, getRecipient, getTemplate } from "./repository.js";
import { sendRenderedEmail } from "./ses-service.js";
import { unsubscribeUrl } from "./unsubscribe-token.js";

interface SendMessage {
  campaignId: string;
  rowId: string;
  phase: SendPhase;
}

const safeRetryable = new Set(["TooManyRequestsException", "ThrottlingException", "ServiceUnavailableException"]);
const explicitFailure = new Set([
  "AccountSuspendedException",
  "BadRequestException",
  "MailFromDomainNotVerifiedException",
  "MessageRejected",
  "SendingPausedException",
]);

async function suppressionExists(campaignId: string, emailHash: string): Promise<boolean> {
  const result = await dynamo.send(
    new GetCommand({ TableName: getConfig().suppressionsTable, Key: { campaignId, emailHash }, ConsistentRead: true }),
  );
  return Boolean(result.Item);
}

async function claimRecipient(recipient: Recipient, attemptId: string): Promise<boolean> {
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :sending, sendAttemptId = :attempt, updatedAt = :now REMOVE dispatchKey",
        ConditionExpression: "#status = :pending AND attribute_not_exists(sendAttemptId)",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":sending": "SENDING", ":pending": "PENDING", ":attempt": attemptId, ":now": new Date().toISOString() },
      }),
    );
    return true;
  } catch (error) {
    if ((error as { name?: string }).name === "ConditionalCheckFailedException") return false;
    throw error;
  }
}

async function markNotSent(recipient: Recipient, reason: string): Promise<void> {
  await dynamo.send(
    new UpdateCommand({
      TableName: getConfig().recipientsTable,
      Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
      UpdateExpression: "SET #status = :status, notSentReason = :reason, updatedAt = :now REMOVE dispatchKey",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":status": "NOT_SENT", ":reason": reason.slice(0, 500), ":now": new Date().toISOString() },
    }),
  );
  await recordTerminalProgress(recipient.campaignId, recipient.sendPhase, "notSent");
}

async function processSend(message: SendMessage): Promise<void> {
  const [campaign, recipient] = await Promise.all([
    getCampaign(message.campaignId, true),
    getRecipient(message.campaignId, message.rowId),
  ]);
  if (!recipient || recipient.status !== "PENDING") return;
  const expectedState = message.phase === "CANARY" ? "CANARY_RUNNING" : "RUNNING";
  if (campaign.state !== expectedState) throw new Error(`La campaña está ${campaign.state}; se difiere el envío.`);
  if (await suppressionExists(campaign.id, recipient.emailHash)) {
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :status, notSentReason = :reason, updatedAt = :now REMOVE dispatchKey",
        ConditionExpression: "#status = :pending",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": "UNSUBSCRIBED", ":reason": "Desuscripción de campaña", ":now": new Date().toISOString(), ":pending": "PENDING" },
      }),
    );
    await recordTerminalProgress(campaign.id, recipient.sendPhase, "unsubscribed");
    return;
  }
  const attemptId = randomUUID();
  if (!(await claimRecipient(recipient, attemptId))) return;
  const config = getConfig();
  if (config.stage !== "prod" && !config.allowedTestRecipients.includes(recipient.email.toLowerCase())) {
    await markNotSent(recipient, `Bloqueado por allowlist del entorno ${config.stage}`);
    return;
  }
  const template = await getTemplate(campaign.templateId!, campaign.templateVersion!);
  try {
    const link = await unsubscribeUrl(campaign.id, recipient.emailHash, recipient.expiresAt);
    const sesMessageId = await sendRenderedEmail({ campaign, recipient, template, unsubscribeUrl: link });
    const acceptedAt = new Date().toISOString();
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :accepted, sesMessageId = :messageId, acceptedAt = :now, updatedAt = :now",
        ConditionExpression: "sendAttemptId = :attempt",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":accepted": "ACCEPTED", ":messageId": sesMessageId, ":now": acceptedAt, ":attempt": attemptId },
      }),
    );
    await recordTerminalProgress(campaign.id, recipient.sendPhase, "accepted");
  } catch (error) {
    const name = (error as { name?: string }).name ?? "UnknownError";
    if (safeRetryable.has(name)) {
      await dynamo.send(
        new UpdateCommand({
          TableName: getConfig().recipientsTable,
          Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
          UpdateExpression: "SET #status = :pending, dispatchKey = :dispatch, updatedAt = :now REMOVE sendAttemptId",
          ConditionExpression: "sendAttemptId = :attempt",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":pending": "PENDING",
            ":dispatch": `${campaign.id}#${recipient.sendPhase}#PENDING`,
            ":now": new Date().toISOString(),
            ":attempt": attemptId,
          },
        }),
      );
      throw error;
    }
    if (explicitFailure.has(name)) {
      await markNotSent(recipient, `${name}: ${(error as Error).message}`);
      return;
    }
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :unknown, notSentReason = :reason, updatedAt = :now",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":unknown": "UNKNOWN", ":reason": `Resultado ambiguo: ${name}`.slice(0, 500), ":now": new Date().toISOString() },
      }),
    );
  }
}

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  for (const record of event.Records) {
    try {
      await processSend(JSON.parse(record.body) as SendMessage);
    } catch (error) {
      console.error("Send worker retry", { messageId: record.messageId, error: error instanceof Error ? error.name : "unknown" });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
