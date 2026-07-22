import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import {
  ColumnMappingSchema,
  assertTransition,
  emailDomain,
  emptyMetrics,
  isValidEmail,
  type Campaign,
  type CampaignState,
  type Recipient,
} from "@sl-notify/domain";
import { dynamo, s3, sqs } from "./aws.js";
import { audit } from "./audit.js";
import { expiryEpoch, getConfig } from "./config.js";
import { HttpError } from "./http.js";
import { allRecipients, getCampaign, getRecipient, getTemplate, putCampaign } from "./repository.js";
import { sesPreflight } from "./ses-service.js";
import { scheduleCampaignReports } from "./report-scheduler.js";
import { recordTerminalProgress } from "./progress.js";

const CreateCampaignSchema = z.object({
  name: z.string().min(3).max(120),
  senderEmail: z.string().email().optional(),
  replyToEmail: z.string().email().optional(),
  allowedLinkHosts: z.array(z.string().min(1)).default([]),
  dataResidencyAcceptanceReference: z.string().max(500).optional(),
});

const CampaignConfigurationSchema = z.object({
  mapping: ColumnMappingSchema.optional(),
  templateId: z.string().uuid().optional(),
  templateVersion: z.number().int().positive().optional(),
  senderEmail: z.string().email().optional(),
  replyToEmail: z.string().email().optional(),
  allowedLinkHosts: z.array(z.string().min(1)).optional(),
  invalidRowsAcknowledged: z.boolean().optional(),
  dataResidencyAcceptanceReference: z.string().min(3).max(500).optional(),
  canaryTarget: z.number().int().min(100).max(500).optional(),
});

const safeFilename = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-120);

export async function createCampaign(input: unknown, actor: string): Promise<Campaign> {
  const parsed = CreateCampaignSchema.parse(input);
  const now = new Date().toISOString();
  const campaign: Campaign = {
    id: randomUUID(),
    name: parsed.name,
    state: "DRAFT",
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    senderEmail: parsed.senderEmail,
    replyToEmail: parsed.replyToEmail,
    allowedLinkHosts: parsed.allowedLinkHosts.map((host) => host.toLowerCase()),
    invalidRowsAcknowledged: false,
    dataResidencyAcceptanceReference: parsed.dataResidencyAcceptanceReference,
    canaryTarget: 250,
    canaryProcessed: 0,
    fullTarget: 0,
    fullProcessed: 0,
    metrics: emptyMetrics(),
    expiresAt: expiryEpoch(),
  };
  await putCampaign(campaign);
  await audit(campaign.id, "CAMPAIGN_CREATED", actor, { name: campaign.name });
  return campaign;
}

export async function configureCampaign(id: string, input: unknown, actor: string): Promise<Campaign> {
  const patch = CampaignConfigurationSchema.parse(input);
  const campaign = await getCampaign(id, true);
  if (["CANARY_RUNNING", "RUNNING", "SEND_COMPLETE", "CLOSED"].includes(campaign.state)) {
    throw new HttpError(409, "No se puede cambiar la configuración después de iniciar los envíos.");
  }
  if ((patch.templateId && !patch.templateVersion) || (!patch.templateId && patch.templateVersion)) {
    throw new HttpError(400, "templateId y templateVersion deben enviarse juntos.");
  }
  if (patch.templateId && patch.templateVersion) await getTemplate(patch.templateId, patch.templateVersion);
  const now = new Date().toISOString();
  const next: Campaign = {
    ...campaign,
    ...patch,
    allowedLinkHosts: patch.allowedLinkHosts?.map((host) => host.toLowerCase()) ?? campaign.allowedLinkHosts,
    state: campaign.state === "FAILED" ? "DRAFT" : campaign.state,
    updatedAt: now,
  };
  await putCampaign(next);
  await audit(id, "CAMPAIGN_CONFIGURED", actor, {
    mappingChanged: Boolean(patch.mapping),
    templateChanged: Boolean(patch.templateId),
  });
  return next;
}

export async function createSourceUpload(id: string, filename: string, contentType: string, size: number, actor: string) {
  const campaign = await getCampaign(id);
  if (!['DRAFT', 'READY', 'INTERNAL_TESTED', 'FAILED'].includes(campaign.state)) {
    throw new HttpError(409, "La campaña no admite un nuevo archivo en su estado actual.");
  }
  if (!/\.(csv|xlsx)$/i.test(filename)) throw new HttpError(400, "Solo se aceptan archivos CSV o XLSX.");
  const key = `campaigns/${id}/sources/${Date.now()}-${safeFilename(filename)}`;
  const command = new PutObjectCommand({
    Bucket: getConfig().sourceBucket,
    Key: key,
    ContentType: contentType,
    ContentLength: size,
    Metadata: { campaignId: id },
  });
  const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 900 });
  campaign.sourceKey = key;
  campaign.sourceFilename = filename;
  campaign.state = "DRAFT";
  campaign.updatedAt = new Date().toISOString();
  campaign.sourceHash = undefined;
  campaign.sourceHeaders = undefined;
  campaign.sampleRows = undefined;
  await putCampaign(campaign);
  await audit(id, "SOURCE_UPLOAD_CREATED", actor, { filename });
  return { uploadUrl, key, expiresInSeconds: 900 };
}

export async function enqueueImport(id: string, mode: "inspect" | "validate", actor: string): Promise<void> {
  const campaign = await getCampaign(id, true);
  if (!campaign.sourceKey) throw new HttpError(409, "Primero debe subir un archivo fuente.");
  if (mode === "validate") {
    if (!campaign.mapping) throw new HttpError(409, "Debe guardar el mapeo antes de validar.");
    if (!campaign.templateId || !campaign.templateVersion) throw new HttpError(409, "Debe seleccionar una plantilla antes de validar.");
    assertTransition(campaign.state, "VALIDATING");
    campaign.state = "VALIDATING";
  }
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: getConfig().importQueueUrl,
      MessageBody: JSON.stringify({ campaignId: id, mode, actor }),
    }),
  );
  await audit(id, mode === "inspect" ? "SOURCE_INSPECTION_QUEUED" : "VALIDATION_QUEUED", actor);
}

async function updateRecipientCanary(recipient: Recipient): Promise<void> {
  await dynamo.send(
    new UpdateCommand({
      TableName: getConfig().recipientsTable,
      Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
      UpdateExpression: "SET sendPhase = :phase, dispatchKey = :dispatch, updatedAt = :now",
      ConditionExpression: "#status = :pending",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":phase": "CANARY",
        ":dispatch": `${recipient.campaignId}#CANARY#PENDING`,
        ":pending": "PENDING",
        ":now": new Date().toISOString(),
      },
    }),
  );
}

export function selectCanary(recipients: Recipient[], target: number): Recipient[] {
  const groups = new Map<string, Recipient[]>();
  for (const recipient of recipients.filter((item) => item.status === "PENDING")) {
    const domain = emailDomain(recipient.email);
    const group = groups.get(domain) ?? [];
    group.push(recipient);
    groups.set(domain, group);
  }
  for (const group of groups.values()) group.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  const domains = [...groups.keys()].sort((a, b) => (groups.get(b)?.length ?? 0) - (groups.get(a)?.length ?? 0));
  const selected: Recipient[] = [];
  const total = [...groups.values()].reduce((sum, group) => sum + group.length, 0);
  for (const domain of domains) {
    const group = groups.get(domain)!;
    const allocation = Math.min(group.length, Math.floor((target * group.length) / Math.max(1, total)));
    selected.push(...group.splice(0, allocation));
  }
  // Give the largest remaining domains one slot before distributing rounding
  // leftovers. This keeps the sample representative without losing diversity.
  for (const domain of domains) {
    if (selected.length >= target) break;
    const item = groups.get(domain)?.shift();
    if (item) selected.push(item);
  }
  while (selected.length < target && domains.length > 0) {
    for (let index = 0; index < domains.length && selected.length < target; index += 1) {
      const domain = domains[index];
      if (!domain) continue;
      const item = groups.get(domain)?.shift();
      if (item) selected.push(item);
    }
    for (let index = domains.length - 1; index >= 0; index -= 1) {
      if ((groups.get(domains[index]!)?.length ?? 0) === 0) domains.splice(index, 1);
    }
  }
  return selected.slice(0, target);
}

function assertStageRecipientsAllowed(recipients: Recipient[]): void {
  const config = getConfig();
  if (config.stage === "prod") return;
  const allowed = new Set(config.allowedTestRecipients);
  const blocked = recipients.filter((recipient) => !allowed.has(recipient.email.toLowerCase()));
  if (blocked.length > 0) {
    throw new HttpError(403, `El entorno ${config.stage} bloquea ${blocked.length} destinatarios fuera de la allowlist.`);
  }
}

export async function startCanary(id: string, requestedTarget: number | undefined, actor: string): Promise<Campaign> {
  const campaign = await getCampaign(id, true);
  if (campaign.state !== "INTERNAL_TESTED") throw new HttpError(409, "Debe completar una prueba interna antes del canario.");
  const preflight = await sesPreflight(campaign, false);
  if (!preflight.ok) throw new HttpError(409, "El preflight de SES falló.", preflight);
  const target = z.number().int().min(100).max(500).parse(requestedTarget ?? campaign.canaryTarget);
  const recipients = await allRecipients(id);
  const selected = selectCanary(recipients, Math.min(target, campaign.metrics.eligible));
  assertStageRecipientsAllowed(selected);
  if (selected.length < 100) throw new HttpError(409, "El canario requiere al menos 100 destinatarios elegibles.");
  for (let offset = 0; offset < selected.length; offset += 25) {
    await Promise.all(selected.slice(offset, offset + 25).map(updateRecipientCanary));
  }
  assertTransition(campaign.state, "CANARY_RUNNING");
  campaign.state = "CANARY_RUNNING";
  campaign.canaryTarget = selected.length;
  campaign.canaryProcessed = 0;
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(id, "CANARY_STARTED", actor, { target: selected.length, quota: preflight.quota, warnings: preflight.warnings });
  return campaign;
}

export async function recordApproval(id: string, input: unknown, actor: string): Promise<Campaign> {
  const payload = z.object({ approvedBy: z.string().min(2), reference: z.string().min(2).max(500) }).parse(input);
  const campaign = await getCampaign(id, true);
  if (campaign.state !== "AWAITING_APPROVAL") throw new HttpError(409, "La campaña no está esperando aprobación.");
  campaign.approval = { approvedBy: payload.approvedBy, reference: payload.reference, approvedAt: new Date().toISOString() };
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(id, "MUNICIPAL_APPROVAL_RECORDED", actor, { ...campaign.approval });
  return campaign;
}

export async function releaseCampaign(id: string, actor: string): Promise<{ campaign: Campaign; preflight: Awaited<ReturnType<typeof sesPreflight>> }> {
  const campaign = await getCampaign(id, true);
  if (campaign.state !== "AWAITING_APPROVAL") throw new HttpError(409, "La campaña no está lista para liberarse.");
  const preflight = await sesPreflight(campaign, true);
  if (!preflight.ok) throw new HttpError(409, "El preflight final falló.", preflight);
  const recipients = await allRecipients(id);
  const pendingFull = recipients.filter((recipient) => recipient.sendPhase === "FULL" && recipient.status === "PENDING");
  if (getConfig().stage !== "prod") {
    assertStageRecipientsAllowed(pendingFull);
  }
  assertTransition(campaign.state, "RUNNING");
  campaign.state = "RUNNING";
  campaign.fullTarget = pendingFull.length;
  campaign.fullProcessed = 0;
  campaign.updatedAt = new Date().toISOString();
  if (campaign.fullTarget === 0) {
    assertTransition("RUNNING", "SEND_COMPLETE");
    campaign.state = "SEND_COMPLETE";
    campaign.sendCompletedAt = campaign.updatedAt;
  }
  await putCampaign(campaign);
  if (campaign.sendCompletedAt) await scheduleCampaignReports(campaign.id, campaign.sendCompletedAt);
  await audit(id, "CAMPAIGN_RELEASED", actor, { quota: preflight.quota, warnings: preflight.warnings });
  return { campaign, preflight };
}

export async function excludeInvalidRows(id: string, reason: string, actor: string): Promise<Campaign> {
  const campaign = await getCampaign(id, true);
  if (!['READY', 'INTERNAL_TESTED', 'AWAITING_APPROVAL'].includes(campaign.state)) {
    throw new HttpError(409, "Las filas inválidas solo pueden excluirse antes del envío.");
  }
  const recipients = await allRecipients(id);
  const invalid = recipients.filter((recipient) => recipient.status === "INVALID");
  for (let offset = 0; offset < invalid.length; offset += 25) {
    await Promise.all(invalid.slice(offset, offset + 25).map((recipient) =>
      dynamo.send(new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: id, rowId: recipient.rowId },
        UpdateExpression: "SET #status = :excluded, notSentReason = :reason, updatedAt = :now REMOVE dispatchKey",
        ConditionExpression: "#status = :invalid",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":excluded": "EXCLUDED", ":invalid": "INVALID", ":reason": reason.slice(0, 500), ":now": new Date().toISOString() },
      })),
    ));
  }
  campaign.metrics.invalid = 0;
  campaign.metrics.excluded += invalid.length;
  campaign.invalidRowsAcknowledged = true;
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(id, "INVALID_ROWS_EXCLUDED", actor, { count: invalid.length, reason });
  return campaign;
}

export async function resolveUnknownRecipient(
  id: string,
  rowId: string,
  input: { outcome: "confirmed_sent" | "not_sent" | "retry"; reference: string; sesMessageId?: string },
  actor: string,
): Promise<void> {
  const recipient = await getRecipient(id, rowId);
  if (!recipient || recipient.status !== "UNKNOWN") throw new HttpError(409, "La fila no está en estado UNKNOWN.");
  const now = new Date().toISOString();
  if (input.outcome === "retry") {
    await dynamo.send(new UpdateCommand({
      TableName: getConfig().recipientsTable,
      Key: { campaignId: id, rowId },
      UpdateExpression: "SET #status = :pending, dispatchKey = :dispatch, updatedAt = :now REMOVE sendAttemptId, notSentReason",
      ConditionExpression: "#status = :unknown",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":pending": "PENDING", ":unknown": "UNKNOWN", ":dispatch": `${id}#${recipient.sendPhase}#PENDING`, ":now": now },
    }));
  } else {
    if (input.outcome === "confirmed_sent") {
      await dynamo.send(new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: id, rowId },
        UpdateExpression: "SET #status = :status, acceptedAt = :now, sesMessageId = :messageId, updatedAt = :now",
        ConditionExpression: "#status = :unknown",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": "ACCEPTED", ":unknown": "UNKNOWN", ":now": now, ":messageId": input.sesMessageId ?? `manual-${rowId}` },
      }));
    } else {
      await dynamo.send(new UpdateCommand({
        TableName: getConfig().recipientsTable,
        Key: { campaignId: id, rowId },
        UpdateExpression: "SET #status = :status, notSentReason = :reason, updatedAt = :now",
        ConditionExpression: "#status = :unknown",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": "NOT_SENT", ":unknown": "UNKNOWN", ":now": now, ":reason": `Confirmado no enviado: ${input.reference}` },
      }));
    }
    await recordTerminalProgress(id, recipient.sendPhase, input.outcome === "confirmed_sent" ? "accepted" : "notSent", actor);
  }
  await audit(id, "UNKNOWN_RECIPIENT_RESOLVED", actor, { rowId, outcome: input.outcome, reference: input.reference });
}

export async function pauseCampaign(id: string, actor: string, reason = "Pausa manual"): Promise<Campaign> {
  const campaign = await getCampaign(id, true);
  if (!['CANARY_RUNNING', 'RUNNING'].includes(campaign.state)) throw new HttpError(409, "La campaña no está enviando.");
  const previousState = campaign.state;
  campaign.state = "PAUSED";
  campaign.updatedAt = new Date().toISOString();
  campaign.pausedFrom = previousState as "CANARY_RUNNING" | "RUNNING";
  campaign.pauseReason = reason;
  await putCampaign(campaign);
  await audit(id, "CAMPAIGN_PAUSED", actor, { previousState, reason });
  return campaign;
}

export async function resumeCampaign(id: string, actor: string): Promise<Campaign> {
  const campaign = await getCampaign(id, true);
  if (campaign.state !== "PAUSED") throw new HttpError(409, "La campaña no está pausada.");
  let next: CampaignState = campaign.pausedFrom === "CANARY_RUNNING" ? "CANARY_RUNNING" : "RUNNING";
  if (next === "CANARY_RUNNING" && campaign.canaryProcessed >= campaign.canaryTarget) next = "AWAITING_APPROVAL";
  if (next === "RUNNING" && campaign.fullProcessed >= campaign.fullTarget) {
    next = "SEND_COMPLETE";
    campaign.sendCompletedAt = new Date().toISOString();
  }
  assertTransition("PAUSED", next);
  campaign.state = next;
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  if (campaign.sendCompletedAt) await scheduleCampaignReports(campaign.id, campaign.sendCompletedAt);
  await audit(id, "CAMPAIGN_RESUMED", actor, { state: next });
  return campaign;
}

export function assertTestRecipientAllowed(email: string): void {
  if (!isValidEmail(email)) throw new HttpError(400, "Destinatario de prueba inválido.");
  const config = getConfig();
  if (config.allowedTestRecipients.length === 0 || !config.allowedTestRecipients.includes(email.toLowerCase())) {
    throw new HttpError(403, "El destinatario no está en la allowlist de pruebas.");
  }
}
