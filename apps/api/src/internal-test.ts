import { renderHeaderTemplate, renderTemplate, renderTextTemplate, sha256, type Campaign, type Recipient } from "@sl-notify/domain";
import { audit } from "./audit.js";
import { assertTestRecipientAllowed } from "./campaign-service.js";
import { HttpError } from "./http.js";
import { getCampaign, getTemplate, putCampaign, queryRecipients } from "./repository.js";
import { sendRenderedEmail } from "./ses-service.js";

async function sample(campaign: Campaign, afterRowId?: string): Promise<Recipient> {
  const dispatchKey = `${campaign.id}#FULL#PENDING`;
  let page = await queryRecipients(campaign.id, {
    statusKey: dispatchKey,
    limit: 1,
    cursor: afterRowId ? { campaignId: campaign.id, rowId: afterRowId, dispatchKey } : undefined,
  });
  if (!page.items[0] && afterRowId) page = await queryRecipients(campaign.id, { statusKey: dispatchKey, limit: 1 });
  const recipient = page.items[0];
  if (!recipient) throw new HttpError(409, "No hay filas elegibles para previsualizar.");
  return recipient;
}

export async function previewCampaign(campaignId: string, afterRowId?: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign.templateId || !campaign.templateVersion) throw new HttpError(409, "La campaña no tiene plantilla.");
  const [recipient, template] = await Promise.all([sample(campaign, afterRowId), getTemplate(campaign.templateId, campaign.templateVersion)]);
  const variables = { ...recipient.variables, unsubscribe_url: "https://example.invalid/desuscripcion" };
  const preheader = renderTextTemplate(template.preheader, variables);
  return {
    rowId: recipient.rowId,
    intendedRecipient: recipient.email,
    subject: renderHeaderTemplate(template.subject, variables),
    preheader,
    html: `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${renderTemplate(template.preheader, variables)}</div>${renderTemplate(template.html, variables)}`,
    text: renderTextTemplate(template.text, variables),
  };
}

export async function sendInternalTest(campaignId: string, destination: string, actor: string): Promise<{ messageId: string }> {
  assertTestRecipientAllowed(destination);
  const campaign = await getCampaign(campaignId, true);
  if (!['READY', 'INTERNAL_TESTED'].includes(campaign.state)) throw new HttpError(409, "La campaña debe estar validada antes de probar.");
  if (!campaign.templateId || !campaign.templateVersion) throw new HttpError(409, "La campaña no tiene plantilla.");
  const [recipient, template] = await Promise.all([sample(campaign), getTemplate(campaign.templateId, campaign.templateVersion)]);
  const messageId = await sendRenderedEmail({
    campaign,
    recipient,
    template,
    unsubscribeUrl: "https://example.invalid/desuscripcion-de-prueba",
    subjectPrefix: "[TEST] ",
    destinationOverride: destination,
  });
  campaign.state = "INTERNAL_TESTED";
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(campaign.id, "INTERNAL_TEST_SENT", actor, { destinationHash: sha256(destination.toLowerCase()), sesMessageId: messageId });
  return { messageId };
}
