import { createHmac, timingSafeEqual } from "node:crypto";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { secrets } from "./aws.js";
import { getConfig } from "./config.js";

export interface UnsubscribePayload {
  campaignId: string;
  emailHash: string;
  exp: number;
}

let cachedSecret: string | undefined;

async function secret(): Promise<string> {
  if (cachedSecret) return cachedSecret;
  const result = await secrets.send(new GetSecretValueCommand({ SecretId: getConfig().unsubscribeSecretArn }));
  if (!result.SecretString) throw new Error("El secreto de desuscripción no contiene texto.");
  cachedSecret = result.SecretString;
  return cachedSecret;
}

const signature = (data: string, key: string): Buffer => createHmac("sha256", key).update(data).digest();

export async function createUnsubscribeToken(payload: UnsubscribePayload): Promise<string> {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = signature(data, await secret()).toString("base64url");
  return `${data}.${sig}`;
}

export async function verifyUnsubscribeToken(token: string): Promise<UnsubscribePayload> {
  const [data, encodedSignature] = token.split(".");
  if (!data || !encodedSignature) throw new Error("Token incompleto.");
  const expected = signature(data, await secret());
  const received = Buffer.from(encodedSignature, "base64url");
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw new Error("Firma inválida.");
  const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as UnsubscribePayload;
  if (!payload.campaignId || !payload.emailHash || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error("Token vencido o inválido.");
  }
  return payload;
}

export async function unsubscribeUrl(campaignId: string, emailHash: string, expiresAt: number): Promise<string> {
  const token = await createUnsubscribeToken({ campaignId, emailHash, exp: expiresAt });
  return `${getConfig().unsubscribeBaseUrl}/u/${token}`;
}
