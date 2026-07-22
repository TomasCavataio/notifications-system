import { resolve4, resolve6, resolveMx } from "node:dns/promises";
import type { SQSEvent, SQSHandler } from "aws-lambda";
import {
  assertTransition,
  emailDomain,
  extractTemplateVariables,
  formatTemplateValue,
  isValidEmail,
  normalizeEmail,
  sha256,
  stableRowFingerprint,
  validateSecureUrl,
  type Campaign,
  type Recipient,
  type ValidationSummary,
} from "@sl-notify/domain";
import { audit } from "./audit.js";
import { expiryEpoch } from "./config.js";
import { batchWriteRecipients, clearCampaignRecipients, getCampaign, getTemplate, putCampaign } from "./repository.js";
import { readSource } from "./source-reader.js";

interface ImportMessage {
  campaignId: string;
  mode: "inspect" | "validate";
  actor: string;
}

const stringValue = (value: unknown): string => String(value ?? "").trim();

async function domainExists(domain: string): Promise<"valid" | "invalid" | "unknown"> {
  try {
    const records = await resolveMx(domain);
    if (records.length > 0) return "valid";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENODATA" && code !== "ENOTFOUND") return "unknown";
  }
  try {
    const [ipv4, ipv6] = await Promise.allSettled([resolve4(domain), resolve6(domain)]);
    if ((ipv4.status === "fulfilled" && ipv4.value.length > 0) || (ipv6.status === "fulfilled" && ipv6.value.length > 0)) return "valid";
    return "invalid";
  } catch {
    return "unknown";
  }
}

async function checkDomains(domains: string[]): Promise<{ invalid: Set<string>; unknown: Set<string> }> {
  const invalid = new Set<string>();
  const unknown = new Set<string>();
  for (let offset = 0; offset < domains.length; offset += 20) {
    await Promise.all(
      domains.slice(offset, offset + 20).map(async (domain) => {
        const result = await domainExists(domain);
        if (result === "invalid") invalid.add(domain);
        if (result === "unknown") unknown.add(domain);
      }),
    );
  }
  return { invalid, unknown };
}

function headersRequiredByTemplate(campaign: Campaign, variables: string[]): string[] {
  const aliases = new Set(["record_id", "email", "unsubscribe_url"]);
  if (campaign.mapping?.secureUrlColumn) aliases.add("secure_url");
  return variables.filter((variable) => !aliases.has(variable) && !campaign.sourceHeaders?.includes(variable));
}

function mappedValue(
  variable: string,
  row: Record<string, unknown>,
  mapping: Campaign["mapping"],
  recordId: string,
  email: string,
): unknown {
  if (variable === "record_id") return recordId;
  if (variable === "email") return email;
  if (variable === "secure_url") return mapping?.secureUrlColumn ? row[mapping.secureUrlColumn] : undefined;
  return row[variable];
}

async function inspect(campaign: Campaign, actor: string): Promise<void> {
  if (!campaign.sourceKey) throw new Error("La campaña no tiene archivo fuente.");
  const source = await readSource(campaign.sourceKey);
  campaign.sourceHash = source.hash;
  campaign.sourceHeaders = source.headers;
  campaign.sampleRows = source.rows.slice(0, 5);
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(campaign.id, "SOURCE_INSPECTED", actor, { rows: source.rows.length, columns: source.headers.length, hash: source.hash });
}

async function validate(campaign: Campaign, actor: string): Promise<void> {
  if (!campaign.sourceKey || !campaign.mapping || !campaign.templateId || !campaign.templateVersion) {
    throw new Error("La campaña no tiene archivo, mapeo o plantilla.");
  }
  const source = await readSource(campaign.sourceKey);
  const mapping = campaign.mapping;
  for (const required of [mapping.recordIdColumn, mapping.emailColumn, mapping.secureUrlColumn].filter(Boolean) as string[]) {
    if (!source.headers.includes(required)) throw new Error(`La columna mapeada ${required} no existe en el archivo.`);
  }
  const template = await getTemplate(campaign.templateId, campaign.templateVersion);
  const variables = extractTemplateVariables(template.subject, template.preheader, template.html, template.text);
  const availableVariables = new Set([
    ...source.headers,
    "record_id",
    "email",
    "unsubscribe_url",
    ...(mapping.secureUrlColumn ? ["secure_url"] : []),
  ]);
  const missingHeaders = variables.filter((variable) => !availableVariables.has(variable));
  if (missingHeaders.length > 0) throw new Error(`La plantilla usa columnas inexistentes: ${missingHeaders.join(", ")}`);

  const now = new Date().toISOString();
  const expiresAt = expiryEpoch();
  const recipients: Recipient[] = [];
  const domains = new Set<string>();
  const firstByRecordId = new Map<string, number>();
  const countByEmail = new Map<string, number>();

  source.rows.forEach((row, index) => {
    const rowNumber = index + 2;
    const recordId = stringValue(row[mapping.recordIdColumn]);
    const email = normalizeEmail(row[mapping.emailColumn]);
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!recordId) errors.push("Falta el identificador único.");
    if (!email) errors.push("Falta el email.");
    else if (!isValidEmail(email)) errors.push("El formato del email no es válido.");
    else domains.add(emailDomain(email));
    if (mapping.secureUrlColumn) errors.push(...validateSecureUrl(row[mapping.secureUrlColumn], campaign.allowedLinkHosts));
    for (const variable of variables) {
      if (variable === "unsubscribe_url") continue;
      const value = mappedValue(variable, row, mapping, recordId, email);
      if (value === null || value === undefined || value === "") {
        errors.push(`Falta el valor requerido por la plantilla: ${variable}.`);
      }
    }
    const variablesForSend: Record<string, string | number | boolean | null> = Object.fromEntries(
      source.headers
        .filter((header) => !mapping.ignoredColumns.includes(header))
        .map((header) => [header, formatTemplateValue(header, row[header] ?? null)]),
    );
    variablesForSend.record_id = recordId;
    variablesForSend.email = email;
    if (mapping.secureUrlColumn) variablesForSend.secure_url = row[mapping.secureUrlColumn] ?? null;
    const fingerprint = stableRowFingerprint(variablesForSend);
    const existingIndex = firstByRecordId.get(recordId);
    let status: Recipient["status"] = errors.length > 0 ? "INVALID" : "PENDING";
    if (recordId && existingIndex !== undefined) {
      const first = recipients[existingIndex];
      if (first?.fingerprint === fingerprint) {
        status = "EXCLUDED";
        warnings.push("Fila duplicada idéntica; se excluyó del envío.");
      } else {
        status = "INVALID";
        errors.push("El identificador único aparece con datos diferentes.");
        if (first && first.status !== "INVALID") {
          first.status = "INVALID";
          first.dispatchKey = undefined;
          first.validationErrors.push("El identificador único aparece con datos diferentes.");
        }
      }
    } else if (recordId) {
      firstByRecordId.set(recordId, recipients.length);
    }
    if (email) countByEmail.set(email.toLowerCase(), (countByEmail.get(email.toLowerCase()) ?? 0) + 1);
    const rowId = String(rowNumber).padStart(7, "0");
    recipients.push({
      campaignId: campaign.id,
      rowId,
      rowNumber,
      recordId,
      email,
      emailHash: sha256(email.toLowerCase()),
      campaignEmailKey: `${campaign.id}#${sha256(email.toLowerCase())}`,
      status,
      sendPhase: "FULL",
      dispatchKey: status === "PENDING" ? `${campaign.id}#FULL#PENDING` : undefined,
      variables: variablesForSend,
      validationErrors: errors,
      validationWarnings: warnings,
      fingerprint,
      updatedAt: now,
      expiresAt,
    });
  });

  const domainCheck = await checkDomains([...domains]);
  for (const recipient of recipients) {
    if (!recipient.email || !isValidEmail(recipient.email)) continue;
    const domain = emailDomain(recipient.email);
    if (domainCheck.invalid.has(domain)) {
      recipient.validationErrors.push(`El dominio ${domain} no tiene registros de correo válidos.`);
      recipient.status = "INVALID";
      recipient.dispatchKey = undefined;
    } else if (domainCheck.unknown.has(domain)) {
      recipient.validationWarnings.push(`No se pudo confirmar DNS para ${domain}; requiere revisión.`);
    }
    const repeatCount = countByEmail.get(recipient.email.toLowerCase()) ?? 0;
    if (repeatCount > 1) recipient.validationWarnings.push(`Este email recibirá ${repeatCount} notificaciones en la campaña.`);
  }

  const summary: ValidationSummary = {
    sourceRows: recipients.length,
    eligible: recipients.filter((item) => item.status === "PENDING").length,
    invalid: recipients.filter((item) => item.status === "INVALID").length,
    excluded: recipients.filter((item) => item.status === "EXCLUDED").length,
    duplicateEmails: [...countByEmail.values()].filter((count) => count > 1).length,
    invalidDomains: [...domainCheck.invalid].sort(),
    warnings: domainCheck.unknown.size > 0 ? [`No se pudo confirmar DNS para ${domainCheck.unknown.size} dominios.`] : [],
  };
  await clearCampaignRecipients(campaign.id);
  await batchWriteRecipients(recipients);
  assertTransition(campaign.state, "READY");
  campaign.state = "READY";
  campaign.sourceHash = source.hash;
  campaign.sourceHeaders = source.headers;
  campaign.sampleRows = source.rows.slice(0, 5);
  campaign.validationSummary = summary;
  campaign.metrics = {
    ...campaign.metrics,
    sourceRows: summary.sourceRows,
    eligible: summary.eligible,
    invalid: summary.invalid,
    excluded: summary.excluded,
    accepted: 0,
    notSent: summary.invalid + summary.excluded,
    delivered: 0,
    delayed: 0,
    permanentBounces: 0,
    transientBounces: 0,
    undeterminedBounces: 0,
    complaints: 0,
    uniqueOpens: 0,
    totalOpens: 0,
    uniqueClicks: 0,
    totalClicks: 0,
    unsubscribed: 0,
  };
  campaign.invalidRowsAcknowledged = summary.invalid === 0;
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(campaign.id, "VALIDATION_COMPLETED", actor, summary as unknown as Record<string, unknown>);
}

async function processMessage(message: ImportMessage): Promise<void> {
  const campaign = await getCampaign(message.campaignId, true);
  try {
    if (message.mode === "inspect") await inspect(campaign, message.actor);
    else await validate(campaign, message.actor);
  } catch (error) {
    if (message.mode === "validate") {
      campaign.state = "FAILED";
      campaign.updatedAt = new Date().toISOString();
      await putCampaign(campaign);
      await audit(campaign.id, "VALIDATION_FAILED", message.actor, {
        error: error instanceof Error ? error.message : "Error no identificado",
      });
    }
    throw error;
  }
}

export const handler: SQSHandler = async (event: SQSEvent) => {
  for (const record of event.Records) await processMessage(JSON.parse(record.body) as ImportMessage);
};

export { checkDomains, headersRequiredByTemplate };
