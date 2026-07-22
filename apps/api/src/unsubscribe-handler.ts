import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { dynamo } from "./aws.js";
import { audit } from "./audit.js";
import { getConfig } from "./config.js";
import { recordTerminalProgress } from "./progress.js";
import { queryRecipients } from "./repository.js";
import { verifyUnsubscribeToken } from "./unsubscribe-token.js";

const page = (statusCode: number, title: string, body: string, token?: string): APIGatewayProxyResult => ({
  statusCode,
  headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  },
  body: `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px system-ui;max-width:640px;margin:10vh auto;padding:24px;color:#172033}button{background:#155eef;color:white;border:0;border-radius:8px;padding:12px 18px;font-weight:700}</style></head><body><h1>${title}</h1><p>${body}</p>${token ? `<form method="post"><button type="submit">Confirmar desuscripción</button></form>` : ""}</body></html>`,
});

async function unsubscribe(token: string): Promise<void> {
  const payload = await verifyUnsubscribeToken(token);
  try {
    await dynamo.send(
      new PutCommand({
        TableName: getConfig().suppressionsTable,
        Item: { campaignId: payload.campaignId, emailHash: payload.emailHash, createdAt: new Date().toISOString(), expiresAt: payload.exp },
        ConditionExpression: "attribute_not_exists(campaignId) AND attribute_not_exists(emailHash)",
      }),
    );
  } catch (error) {
    if ((error as { name?: string }).name === "ConditionalCheckFailedException") return;
    throw error;
  }
  let cursor: Record<string, unknown> | undefined;
  let affected = 0;
  do {
    const result = await queryRecipients(payload.campaignId, {
      campaignEmailKey: `${payload.campaignId}#${payload.emailHash}`,
      limit: 100,
      cursor,
    });
    for (const recipient of result.items) {
      if (recipient.status !== "PENDING") continue;
      try {
        await dynamo.send(
          new UpdateCommand({
            TableName: getConfig().recipientsTable,
            Key: { campaignId: recipient.campaignId, rowId: recipient.rowId },
            UpdateExpression: "SET #status = :status, notSentReason = :reason, updatedAt = :now REMOVE dispatchKey",
            ConditionExpression: "#status = :pending",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":status": "UNSUBSCRIBED",
              ":reason": "Desuscripción limitada a la campaña",
              ":now": new Date().toISOString(),
              ":pending": "PENDING",
            },
          }),
        );
        await recordTerminalProgress(payload.campaignId, recipient.sendPhase, "unsubscribed", "unsubscribe-endpoint");
        affected += 1;
      } catch (error) {
        if ((error as { name?: string }).name !== "ConditionalCheckFailedException") throw error;
      }
    }
    cursor = result.cursor;
  } while (cursor);
  await audit(payload.campaignId, "CAMPAIGN_UNSUBSCRIBED", "public-endpoint", { emailHash: payload.emailHash, affected });
}

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const token = event.pathParameters?.token;
  if (!token) return page(400, "Enlace inválido", "El enlace no contiene un token de desuscripción.");
  try {
    await verifyUnsubscribeToken(token);
    if (event.httpMethod === "GET") {
      return page(200, "Cancelar avisos de esta campaña", "Esta acción solo afecta a los emails pendientes de la campaña actual.", token);
    }
    if (event.httpMethod === "POST") {
      await unsubscribe(token);
      return page(200, "Desuscripción registrada", "No se enviarán más avisos pendientes de esta campaña a esta dirección.");
    }
    return page(405, "Método no permitido", "Utilice el enlace de desuscripción del email.");
  } catch {
    return page(400, "Enlace inválido o vencido", "No fue posible validar este enlace de desuscripción.");
  }
};
