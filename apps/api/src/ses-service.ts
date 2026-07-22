import { resolveTxt } from "node:dns/promises";
import { GetAccountCommand, GetEmailIdentityCommand, SendEmailCommand } from "@aws-sdk/client-sesv2";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { isValidEmail, renderHeaderTemplate, renderTemplate, renderTextTemplate, type Campaign, type Recipient, type TemplateVersion } from "@sl-notify/domain";
import { ses } from "./aws.js";
import { getConfig } from "./config.js";

export interface SesPreflight {
  ok: boolean;
  errors: string[];
  warnings: string[];
  quota?: { max24HourSend: number; maxSendRate: number; sentLast24Hours: number };
}

const hasTxtPrefix = async (name: string, prefix: string): Promise<boolean> => {
  try {
    const records = await resolveTxt(name);
    return records.some((record) => record.join("").toLowerCase().startsWith(prefix));
  } catch {
    return false;
  }
};

export async function sesPreflight(campaign: Campaign, requireApproval: boolean): Promise<SesPreflight> {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!campaign.senderEmail || !isValidEmail(campaign.senderEmail)) errors.push("El remitente no es válido.");
  if (!campaign.replyToEmail || !isValidEmail(campaign.replyToEmail)) errors.push("El Reply-To no es válido.");
  if (!campaign.templateId || !campaign.templateVersion) errors.push("Falta una versión de plantilla.");
  if (!campaign.mapping) errors.push("Falta el mapeo de columnas.");
  if (!campaign.sourceHash) errors.push("El archivo todavía no fue inspeccionado.");
  if (!campaign.dataResidencyAcceptanceReference) errors.push("Falta documentar la aceptación de residencia de datos.");
  if (campaign.metrics.invalid > 0) errors.push("Las filas inválidas deben corregirse o excluirse explícitamente.");
  if (requireApproval && !campaign.approval) errors.push("Falta registrar la aprobación municipal.");

  const account = await ses.send(new GetAccountCommand({}));
  if (!account.SendingEnabled) errors.push("SES tiene los envíos deshabilitados en sa-east-1.");
  if (!account.ProductionAccessEnabled) errors.push("La cuenta SES todavía está en sandbox en sa-east-1.");
  const max24HourSend = Number(account.SendQuota?.Max24HourSend ?? 0);
  const maxSendRate = Number(account.SendQuota?.MaxSendRate ?? 0);
  const sentLast24Hours = Number(account.SendQuota?.SentLast24Hours ?? 0);
  if (max24HourSend - sentLast24Hours <= 0) errors.push("No queda cuota diaria disponible en SES.");
  if (maxSendRate <= 0) errors.push("SES no informó una tasa de envío utilizable.");

  if (campaign.senderEmail) {
    const domain = campaign.senderEmail.split("@")[1]?.toLowerCase();
    const identity = getConfig().senderIdentity ?? domain;
    if (identity) {
      const details = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: identity }));
      if (!details.VerifiedForSendingStatus) errors.push(`La identidad SES ${identity} no está verificada.`);
      if (details.DkimAttributes?.Status !== "SUCCESS") errors.push(`DKIM no está verificado para ${identity}.`);
      if (details.MailFromAttributes?.MailFromDomainStatus !== "SUCCESS") {
        errors.push(`El Custom MAIL FROM de ${identity} no está verificado.`);
      }
      const mailFromDomain = details.MailFromAttributes?.MailFromDomain ?? `bounce.${identity}`;
      if (!(await hasTxtPrefix(mailFromDomain, "v=spf1"))) {
        errors.push(`No se encontró SPF para el MAIL FROM ${mailFromDomain}.`);
      }
    }
    if (domain) {
      if (!(await hasTxtPrefix(`_dmarc.${domain}`, "v=dmarc1"))) errors.push(`No se encontró DMARC para ${domain}.`);
    }
  }
  return { ok: errors.length === 0, errors, warnings, quota: { max24HourSend, maxSendRate, sentLast24Hours } };
}

export interface SendRenderedInput {
  campaign: Campaign;
  recipient: Recipient;
  template: TemplateVersion;
  unsubscribeUrl: string;
  subjectPrefix?: string;
  destinationOverride?: string;
}

export async function sendRenderedEmail(input: SendRenderedInput): Promise<string> {
  const { campaign, recipient, template, unsubscribeUrl } = input;
  if (!campaign.senderEmail || !campaign.replyToEmail) throw new Error("La campaña no tiene remitente configurado.");
  const variables = { ...recipient.variables, unsubscribe_url: unsubscribeUrl };
  const subject = `${input.subjectPrefix ?? ""}${renderHeaderTemplate(template.subject, variables)}`;
  const preheader = renderTemplate(template.preheader, variables);
  const html = `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${preheader}</div>${renderTemplate(template.html, variables)}`;
  const text = renderTextTemplate(template.text, variables);
  const destination = input.destinationOverride ?? recipient.email;
  const headers = {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    "X-Entity-Ref-ID": `${campaign.id}:${recipient.rowId}`,
  };
  const composer = new MailComposer({
    from: campaign.senderEmail,
    to: destination,
    replyTo: campaign.replyToEmail,
    subject,
    html,
    text,
    headers,
  });
  const raw = await composer.compile().build();
  const result = await ses.send(
    new SendEmailCommand({
      FromEmailAddress: campaign.senderEmail,
      Destination: { ToAddresses: [destination] },
      ReplyToAddresses: [campaign.replyToEmail],
      Content: { Raw: { Data: raw } },
      ConfigurationSetName: getConfig().configurationSetName,
      EmailTags: [
        { Name: "campaignId", Value: campaign.id },
        { Name: "recipientId", Value: recipient.rowId },
      ],
    }),
  );
  if (!result.MessageId) throw new Error("SES aceptó la solicitud sin devolver MessageId.");
  return result.MessageId;
}
