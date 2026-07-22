import { GetObjectCommand } from "@aws-sdk/client-s3";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { z } from "zod";
import { dynamo, s3 } from "./aws.js";
import { actorFromEvent } from "./auth.js";
import {
  configureCampaign,
  createCampaign,
  createSourceUpload,
  enqueueImport,
  excludeInvalidRows,
  pauseCampaign,
  recordApproval,
  releaseCampaign,
  resumeCampaign,
  resolveUnknownRecipient,
  startCanary,
} from "./campaign-service.js";
import { getConfig } from "./config.js";
import { errorResponse, HttpError, json, parseBody } from "./http.js";
import { previewCampaign, sendInternalTest } from "./internal-test.js";
import { allRecipients, getCampaign, listCampaigns, listTemplates, queryRecipients } from "./repository.js";
import { sesPreflight } from "./ses-service.js";
import { createTemplateVersion } from "./template-service.js";

const pathMatch = (path: string, pattern: RegExp): RegExpMatchArray | null => path.match(pattern);
const decodeCursor = (value: string | undefined): Record<string, unknown> | undefined => {
  if (!value) return undefined;
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Cursor inválido.");
  }
};
const encodeCursor = (value: Record<string, unknown> | undefined): string | undefined =>
  value ? Buffer.from(JSON.stringify(value)).toString("base64url") : undefined;

async function reportLinks(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  const entries = await Promise.all(
    Object.entries(campaign.reports ?? {}).map(async ([cutoff, artifact]) => {
      if (!artifact) return undefined;
      const [pdfUrl, xlsxUrl] = await Promise.all([
        getSignedUrl(s3, new GetObjectCommand({ Bucket: getConfig().reportsBucket, Key: artifact.pdfKey }), { expiresIn: 900 }),
        getSignedUrl(s3, new GetObjectCommand({ Bucket: getConfig().reportsBucket, Key: artifact.xlsxKey }), { expiresIn: 900 }),
      ]);
      return { ...artifact, pdfUrl, xlsxUrl, expiresInSeconds: 900 };
    }),
  );
  return entries.filter(Boolean);
}

async function route(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const actor = actorFromEvent(event);
  const method = event.httpMethod.toUpperCase();
  const path = event.path.replace(/\/$/, "") || "/";

  if (method === "GET" && path === "/health") return json(200, { status: "ok", region: getConfig().region });
  if (method === "GET" && path === "/campaigns") return json(200, { items: await listCampaigns() });
  if (method === "POST" && path === "/campaigns") return json(201, await createCampaign(parseBody(event.body), actor.email));
  if (method === "GET" && path === "/templates") return json(200, { items: await listTemplates() });
  if (method === "POST" && path === "/templates") return json(201, await createTemplateVersion(parseBody(event.body), actor.email));

  let match = pathMatch(path, /^\/campaigns\/([^/]+)$/);
  if (match?.[1] && method === "GET") return json(200, await getCampaign(match[1]));
  if (match?.[1] && method === "PUT") return json(200, await configureCampaign(match[1], parseBody(event.body), actor.email));

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/upload-url$/);
  if (match?.[1] && method === "POST") {
    const input = z.object({
      filename: z.string().min(1),
      contentType: z.string().min(1),
      size: z.number().int().positive().max(50 * 1024 * 1024),
    }).parse(parseBody(event.body));
    return json(200, await createSourceUpload(match[1], input.filename, input.contentType, input.size, actor.email));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/(inspect|validate)$/);
  if (match?.[1] && match[2] && method === "POST") {
    await enqueueImport(match[1], match[2] as "inspect" | "validate", actor.email);
    return json(202, { queued: true });
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/exclude-invalid$/);
  if (match?.[1] && method === "POST") {
    const input = z.object({ reason: z.string().min(3).max(500) }).parse(parseBody(event.body));
    return json(200, await excludeInvalidRows(match[1], input.reason, actor.email));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/preview$/);
  if (match?.[1] && method === "GET") {
    return json(200, await previewCampaign(match[1], event.queryStringParameters?.after));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/internal-test$/);
  if (match?.[1] && method === "POST") {
    const input = z.object({ destination: z.string().email() }).parse(parseBody(event.body));
    return json(200, await sendInternalTest(match[1], input.destination, actor.email));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/preflight$/);
  if (match?.[1] && method === "GET") return json(200, await sesPreflight(await getCampaign(match[1]), false));

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/canary$/);
  if (match?.[1] && method === "POST") {
    const input = z.object({ target: z.number().int().min(100).max(500).optional() }).parse(parseBody(event.body));
    return json(200, await startCanary(match[1], input.target, actor.email));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/approval$/);
  if (match?.[1] && method === "POST") return json(200, await recordApproval(match[1], parseBody(event.body), actor.email));

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/(release|pause|resume)$/);
  if (match?.[1] && match[2] && method === "POST") {
    if (match[2] === "release") return json(200, await releaseCampaign(match[1], actor.email));
    if (match[2] === "pause") {
      const input = z.object({ reason: z.string().min(2).max(500).optional() }).parse(parseBody(event.body));
      return json(200, await pauseCampaign(match[1], actor.email, input.reason));
    }
    return json(200, await resumeCampaign(match[1], actor.email));
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/recipients$/);
  if (match?.[1] && method === "GET") {
    const limit = Math.min(500, Math.max(1, Number(event.queryStringParameters?.limit ?? 100)));
    const status = event.queryStringParameters?.status;
    if (status) {
      const items = (await allRecipients(match[1])).filter((recipient) => recipient.status === status).slice(0, limit);
      return json(200, { items });
    }
    const result = await queryRecipients(match[1], { limit, cursor: decodeCursor(event.queryStringParameters?.cursor) });
    return json(200, { items: result.items, cursor: encodeCursor(result.cursor) });
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/recipients\/([^/]+)\/resolve$/);
  if (match?.[1] && match[2] && method === "POST") {
    const input = z.object({
      outcome: z.enum(["confirmed_sent", "not_sent", "retry"]),
      reference: z.string().min(3).max(500),
      sesMessageId: z.string().max(200).optional(),
    }).parse(parseBody(event.body));
    await resolveUnknownRecipient(match[1], match[2], input, actor.email);
    return json(200, { resolved: true });
  }

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/reports$/);
  if (match?.[1] && method === "GET") return json(200, { items: await reportLinks(match[1]) });

  match = pathMatch(path, /^\/campaigns\/([^/]+)\/audit$/);
  if (match?.[1] && method === "GET") {
    const result = await dynamo.send(
      new QueryCommand({
        TableName: getConfig().auditTable,
        KeyConditionExpression: "campaignId = :id",
        ExpressionAttributeValues: { ":id": match[1] },
        ScanIndexForward: false,
        Limit: 200,
      }),
    );
    return json(200, { items: result.Items ?? [] });
  }
  throw new HttpError(404, "Ruta no encontrada.");
}

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  try {
    return await route(event);
  } catch (error) {
    return errorResponse(error);
  }
};
