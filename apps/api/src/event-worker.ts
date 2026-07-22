import { sha256 } from "@sl-notify/domain";
import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { reputationDecision, type Campaign, type Recipient, type SesEventType } from "@sl-notify/domain";
import { dynamo } from "./aws.js";
import { audit } from "./audit.js";
import { expiryEpoch, getConfig } from "./config.js";
import { recordTerminalProgress } from "./progress.js";
import { getCampaign, getRecipient } from "./repository.js";

interface SesEnvelope {
  detail?: Record<string, unknown>;
  [key: string]: unknown;
}

const eventTypes: Record<string, SesEventType> = {
  send: "SEND",
  delivery: "DELIVERY",
  deliverydelay: "DELIVERY_DELAY",
  bounce: "BOUNCE",
  complaint: "COMPLAINT",
  reject: "REJECT",
  renderingfailure: "RENDERING_FAILURE",
  open: "OPEN",
  click: "CLICK",
};

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});
const firstString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

function normalizeEvent(envelope: SesEnvelope) {
  const detail = asRecord(envelope.detail ?? envelope);
  const rawType = String(detail.eventType ?? detail.notificationType ?? "").replace(/[\s_-]/g, "").toLowerCase();
  const type = eventTypes[rawType];
  if (!type) throw new Error(`Tipo de evento SES desconocido: ${rawType}`);
  const mail = asRecord(detail.mail);
  const tags = asRecord(mail.tags);
  const campaignId = firstString(tags.campaignId);
  const rowId = firstString(tags.recipientId);
  const messageId = String(mail.messageId ?? "");
  const occurredAt = String(
    asRecord(detail[type === "DELIVERY_DELAY" ? "deliveryDelay" : type.toLowerCase()]).timestamp ?? mail.timestamp ?? new Date().toISOString(),
  );
  if (!campaignId || !rowId || !messageId) throw new Error("El evento SES no contiene tags o MessageId.");
  return { detail, type, campaignId, rowId, messageId, occurredAt };
}

function eventIdFor(normalized: ReturnType<typeof normalizeEvent>): string {
  const click = asRecord(normalized.detail.click);
  const bounce = asRecord(normalized.detail.bounce);
  return sha256(
    [normalized.messageId, normalized.type, normalized.occurredAt, click.link ?? "", bounce.bounceType ?? "", bounce.diagnosticCode ?? ""].join("|"),
  );
}

async function claimEvent(normalized: ReturnType<typeof normalizeEvent>): Promise<string | undefined> {
  const eventId = eventIdFor(normalized);
  const click = asRecord(normalized.detail.click);
  const bounce = asRecord(normalized.detail.bounce);
  const nowEpoch = Math.floor(Date.now() / 1000);
  const processingUntil = nowEpoch + 120;
  try {
    await dynamo.send(
      new PutCommand({
        TableName: getConfig().eventsTable,
        Item: {
          eventId,
          campaignId: normalized.campaignId,
          recipientRowId: normalized.rowId,
          sesMessageId: normalized.messageId,
          eventType: normalized.type,
          occurredAt: normalized.occurredAt,
          link: typeof click.link === "string" ? click.link : undefined,
          bounceType: typeof bounce.bounceType === "string" ? bounce.bounceType.toUpperCase() : undefined,
          bounceSubType: bounce.bounceSubType,
          diagnosticCode: bounce.diagnosticCode,
          expiresAt: expiryEpoch(new Date(normalized.occurredAt)),
          processingUntil,
        },
        ConditionExpression: "attribute_not_exists(eventId)",
      }),
    );
    return eventId;
  } catch (error) {
    if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
    const existing = await dynamo.send(new GetCommand({
      TableName: getConfig().eventsTable,
      Key: { eventId },
      ConsistentRead: true,
    }));
    if (existing.Item?.processedAt) return undefined;
    if (Number(existing.Item?.processingUntil ?? 0) > nowEpoch) throw new Error("El evento SES ya está siendo procesado.");
    try {
      await dynamo.send(new UpdateCommand({
        TableName: getConfig().eventsTable,
        Key: { eventId },
        UpdateExpression: "SET processingUntil = :lease",
        ConditionExpression: "attribute_not_exists(processedAt) AND processingUntil <= :now",
        ExpressionAttributeValues: { ":lease": processingUntil, ":now": nowEpoch },
      }));
      return eventId;
    } catch (claimError) {
      if ((claimError as { name?: string }).name === "ConditionalCheckFailedException") {
        throw new Error("El evento SES fue reclamado por otro worker.");
      }
      throw claimError;
    }
  }
}

async function completeEvent(eventId: string): Promise<void> {
  await dynamo.send(new UpdateCommand({
    TableName: getConfig().eventsTable,
    Key: { eventId },
    UpdateExpression: "SET processedAt = :now REMOVE processingUntil",
    ExpressionAttributeValues: { ":now": new Date().toISOString() },
  }));
}

async function addMetric(campaignId: string, metric: string, amount = 1): Promise<Campaign> {
  const result = await dynamo.send(
    new UpdateCommand({
      TableName: getConfig().campaignsTable,
      Key: { id: campaignId },
      UpdateExpression: "ADD metrics.#metric :amount SET updatedAt = :now",
      ExpressionAttributeNames: { "#metric": metric },
      ExpressionAttributeValues: { ":amount": amount, ":now": new Date().toISOString() },
      ReturnValues: "ALL_NEW",
    }),
  );
  return result.Attributes as Campaign;
}

async function updateOnce(
  recipient: Recipient,
  field: string,
  updateExpression: string,
  values: Record<string, unknown>,
  conditionExpression = `attribute_not_exists(${field})`,
): Promise<boolean> {
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: updateExpression,
        ConditionExpression: conditionExpression,
        ExpressionAttributeNames: updateExpression.includes("#status") || conditionExpression.includes("#status")
          ? { "#status": "status" }
          : undefined,
        ExpressionAttributeValues: values,
      }),
    );
    return true;
  } catch (error) {
    if ((error as { name?: string }).name === "ConditionalCheckFailedException") return false;
    throw error;
  }
}

async function resolveAmbiguousSend(recipient: Recipient, messageId: string, occurredAt: string): Promise<Recipient> {
  if (!['UNKNOWN', 'SENDING'].includes(recipient.status)) return recipient;
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :accepted, acceptedAt = if_not_exists(acceptedAt, :now), sesMessageId = if_not_exists(sesMessageId, :messageId), updatedAt = :now",
        ConditionExpression: "#status = :unknown OR #status = :sending",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":accepted": "ACCEPTED",
          ":unknown": "UNKNOWN",
          ":sending": "SENDING",
          ":messageId": messageId,
          ":now": occurredAt,
        },
      }),
    );
    await recordTerminalProgress(recipient.campaignId, recipient.sendPhase, "accepted", "ses-event");
    return { ...recipient, status: "ACCEPTED", sesMessageId: messageId, acceptedAt: occurredAt };
  } catch (error) {
    if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
    return (await getRecipient(recipient.campaignId, recipient.rowId)) ?? recipient;
  }
}

async function maybePause(campaign: Campaign): Promise<void> {
  const decision = reputationDecision(campaign.metrics);
  if (!decision.warning || !["RUNNING", "CANARY_RUNNING"].includes(campaign.state)) return;
  const warningChanged = campaign.reputationWarning?.reasons.join("|") !== decision.reasons.join("|");
  if (warningChanged) {
    const warning = { at: new Date().toISOString(), reasons: decision.reasons };
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().campaignsTable,
        Key: { id: campaign.id },
        UpdateExpression: "SET reputationWarning = :warning, updatedAt = :now",
        ExpressionAttributeValues: { ":warning": warning, ":now": warning.at },
      }),
    );
    await audit(campaign.id, "REPUTATION_WARNING", "ses-event", { reasons: decision.reasons });
  }
  if (!decision.pause) return;
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: getConfig().campaignsTable,
        Key: { id: campaign.id },
        UpdateExpression: "SET #state = :paused, pausedFrom = :previous, pauseReason = :reason, updatedAt = :now",
        ConditionExpression: "#state = :previous",
        ExpressionAttributeNames: { "#state": "state" },
        ExpressionAttributeValues: {
          ":paused": "PAUSED",
          ":previous": campaign.state,
          ":reason": `Umbral automático: ${decision.reasons.join(", ")}`,
          ":now": new Date().toISOString(),
        },
      }),
    );
    await audit(campaign.id, "CAMPAIGN_AUTO_PAUSED", "ses-event", { reasons: decision.reasons });
  } catch (error) {
    if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
  }
}

async function applyEvent(normalized: ReturnType<typeof normalizeEvent>): Promise<void> {
  let recipient = await getRecipient(normalized.campaignId, normalized.rowId);
  if (!recipient) throw new Error("No se encontró el destinatario del evento.");
  recipient = await resolveAmbiguousSend(recipient, normalized.messageId, normalized.occurredAt);
  const now = normalized.occurredAt;
  let campaign: Campaign | undefined;
  switch (normalized.type) {
    case "SEND":
      return;
    case "DELIVERY": {
      const changed = await updateOnce(
        recipient,
        "deliveredAt",
        "SET deliveredAt = :now, updatedAt = :now, #status = :status",
        {
          ":now": now,
          ":status": "DELIVERED",
          ":bounced": "BOUNCED",
          ":complaint": "COMPLAINT",
          ":notSent": "NOT_SENT",
          ":unsubscribed": "UNSUBSCRIBED",
        },
        "attribute_not_exists(deliveredAt) AND (attribute_not_exists(#status) OR #status NOT IN (:bounced, :complaint, :notSent, :unsubscribed))",
      );
      if (changed) campaign = await addMetric(recipient.campaignId, "delivered");
      break;
    }
    case "DELIVERY_DELAY": {
      const changed = await updateOnce(
        recipient,
        "delayedAt",
        "SET delayedAt = :now, updatedAt = :now, #status = :status",
        {
          ":now": now,
          ":status": "DELAYED",
          ":delivered": "DELIVERED",
          ":bounced": "BOUNCED",
          ":complaint": "COMPLAINT",
          ":notSent": "NOT_SENT",
          ":unsubscribed": "UNSUBSCRIBED",
        },
        "attribute_not_exists(delayedAt) AND (attribute_not_exists(#status) OR #status NOT IN (:delivered, :bounced, :complaint, :notSent, :unsubscribed))",
      );
      if (changed) campaign = await addMetric(recipient.campaignId, "delayed");
      break;
    }
    case "BOUNCE": {
      const bounce = asRecord(normalized.detail.bounce);
      const bounceType = String(bounce.bounceType ?? "UNDETERMINED").toUpperCase();
      const metric = bounceType === "PERMANENT" ? "permanentBounces" : bounceType === "TRANSIENT" ? "transientBounces" : "undeterminedBounces";
      const changed = await updateOnce(
        recipient,
        "bouncedAt",
        "SET bouncedAt = :now, updatedAt = :now, bounceType = :type, bounceSubType = :subtype, diagnosticCode = :diagnostic",
        {
          ":now": now,
          ":type": bounceType,
          ":subtype": String(bounce.bounceSubType ?? ""),
          ":diagnostic": String(bounce.diagnosticCode ?? "").slice(0, 1000),
        },
      );
      if (changed) {
        try {
          await dynamo.send(new UpdateCommand({
            TableName: getConfig().recipientsTable,
            Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
            UpdateExpression: "SET #status = :status, updatedAt = :now",
            ConditionExpression: "attribute_not_exists(complainedAt)",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: { ":status": "BOUNCED", ":now": now },
          }));
        } catch (error) {
          if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
        }
        campaign = await addMetric(recipient.campaignId, metric);
      }
      break;
    }
    case "COMPLAINT": {
      const changed = await updateOnce(
        recipient,
        "complainedAt",
        "SET complainedAt = :now, updatedAt = :now, #status = :status",
        { ":now": now, ":status": "COMPLAINT" },
      );
      if (changed) campaign = await addMetric(recipient.campaignId, "complaints");
      break;
    }
    case "OPEN": {
      const result = await dynamo.send(
        new UpdateCommand({
          TableName: getConfig().recipientsTable,
          Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
          UpdateExpression: "ADD openCount :one SET firstOpenedAt = if_not_exists(firstOpenedAt, :now), updatedAt = :now",
          ExpressionAttributeValues: { ":one": 1, ":now": now },
          ReturnValues: "ALL_OLD",
        }),
      );
      const first = !result.Attributes?.firstOpenedAt;
      campaign = await addMetric(recipient.campaignId, "totalOpens");
      if (first) campaign = await addMetric(recipient.campaignId, "uniqueOpens");
      break;
    }
    case "CLICK": {
      const result = await dynamo.send(
        new UpdateCommand({
          TableName: getConfig().recipientsTable,
          Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
          UpdateExpression: "ADD clickCount :one SET firstClickedAt = if_not_exists(firstClickedAt, :now), updatedAt = :now",
          ExpressionAttributeValues: { ":one": 1, ":now": now },
          ReturnValues: "ALL_OLD",
        }),
      );
      const first = !result.Attributes?.firstClickedAt;
      campaign = await addMetric(recipient.campaignId, "totalClicks");
      if (first) campaign = await addMetric(recipient.campaignId, "uniqueClicks");
      break;
    }
    case "REJECT":
    case "RENDERING_FAILURE": {
      const changed = await updateOnce(
        recipient,
        "failedAt",
        "SET failedAt = :now, updatedAt = :now, #status = :status, notSentReason = :reason",
        { ":now": now, ":status": "NOT_SENT", ":reason": normalized.type },
      );
      if (changed) {
        campaign = await addMetric(recipient.campaignId, "notSent");
        if (recipient.acceptedAt) campaign = await addMetric(recipient.campaignId, "accepted", -1);
      }
      break;
    }
  }
  if (campaign) await maybePause(campaign);
}

async function processRecord(body: string): Promise<void> {
  const normalized = normalizeEvent(JSON.parse(body) as SesEnvelope);
  const eventId = await claimEvent(normalized);
  if (!eventId) return;
  await applyEvent(normalized);
  await completeEvent(eventId);
}

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  for (const record of event.Records) {
    try {
      await processRecord(record.body);
    } catch (error) {
      console.error("SES event processing failed", { messageId: record.messageId, error: error instanceof Error ? error.message : "unknown" });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};

export { normalizeEvent };
