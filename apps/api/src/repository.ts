import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  type BatchWriteCommandInput,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { AuditEntry, Campaign, Recipient, TemplateVersion } from "@sl-notify/domain";
import { dynamo } from "./aws.js";
import { getConfig } from "./config.js";
import { HttpError } from "./http.js";

export async function getCampaign(id: string, consistent = false): Promise<Campaign> {
  const { campaignsTable } = getConfig();
  const result = await dynamo.send(new GetCommand({ TableName: campaignsTable, Key: { id }, ConsistentRead: consistent }));
  if (!result.Item) throw new HttpError(404, "Campaña no encontrada.");
  return result.Item as Campaign;
}

export async function putCampaign(campaign: Campaign): Promise<void> {
  await dynamo.send(new PutCommand({ TableName: getConfig().campaignsTable, Item: campaign }));
}

export async function listCampaigns(): Promise<Campaign[]> {
  const result = await dynamo.send(new ScanCommand({ TableName: getConfig().campaignsTable, Limit: 100 }));
  return (result.Items as Campaign[] | undefined)?.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) ?? [];
}

export async function getTemplate(id: string, version: number): Promise<TemplateVersion> {
  const result = await dynamo.send(
    new GetCommand({ TableName: getConfig().templatesTable, Key: { id, version }, ConsistentRead: true }),
  );
  if (!result.Item) throw new HttpError(404, "Versión de plantilla no encontrada.");
  return result.Item as TemplateVersion;
}

export async function latestTemplateVersion(id: string): Promise<number> {
  const result = await dynamo.send(
    new QueryCommand({
      TableName: getConfig().templatesTable,
      KeyConditionExpression: "id = :id",
      ExpressionAttributeValues: { ":id": id },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  return Number(result.Items?.[0]?.version ?? 0);
}

export async function putTemplate(template: TemplateVersion): Promise<void> {
  await dynamo.send(
    new PutCommand({
      TableName: getConfig().templatesTable,
      Item: template,
      ConditionExpression: "attribute_not_exists(id) AND attribute_not_exists(version)",
    }),
  );
}

export async function listTemplates(): Promise<TemplateVersion[]> {
  const result = await dynamo.send(new ScanCommand({ TableName: getConfig().templatesTable, Limit: 200 }));
  return (result.Items as TemplateVersion[] | undefined)?.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) ?? [];
}

export async function getRecipient(campaignId: string, rowId: string): Promise<Recipient | undefined> {
  const result = await dynamo.send(
    new GetCommand({ TableName: getConfig().recipientsTable, Key: { campaignId, rowId }, ConsistentRead: true }),
  );
  return result.Item as Recipient | undefined;
}

export async function queryRecipients(
  campaignId: string,
  options: { statusKey?: string; campaignEmailKey?: string; limit?: number; cursor?: Record<string, unknown> } = {},
): Promise<{ items: Recipient[]; cursor?: Record<string, unknown> }> {
  const input: QueryCommandInput = options.statusKey
    ? {
        TableName: getConfig().recipientsTable,
        IndexName: "ByDispatch",
        KeyConditionExpression: "dispatchKey = :key",
        ExpressionAttributeValues: { ":key": options.statusKey },
        Limit: options.limit ?? 100,
        ExclusiveStartKey: options.cursor,
      }
    : options.campaignEmailKey
      ? {
          TableName: getConfig().recipientsTable,
          IndexName: "ByCampaignEmail",
          KeyConditionExpression: "campaignEmailKey = :key",
          ExpressionAttributeValues: { ":key": options.campaignEmailKey },
          Limit: options.limit ?? 100,
          ExclusiveStartKey: options.cursor,
        }
      : {
          TableName: getConfig().recipientsTable,
          KeyConditionExpression: "campaignId = :campaignId",
          ExpressionAttributeValues: { ":campaignId": campaignId },
          Limit: options.limit ?? 100,
          ExclusiveStartKey: options.cursor,
        };
  const result = await dynamo.send(new QueryCommand(input));
  return { items: (result.Items as Recipient[] | undefined) ?? [], cursor: result.LastEvaluatedKey };
}

export async function allRecipients(campaignId: string): Promise<Recipient[]> {
  const items: Recipient[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const page = await queryRecipients(campaignId, { limit: 1_000, cursor });
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items;
}

export async function batchWriteRecipients(items: Recipient[]): Promise<void> {
  const table = getConfig().recipientsTable;
  for (let offset = 0; offset < items.length; offset += 25) {
    let pending: NonNullable<BatchWriteCommandInput["RequestItems"]>[string] = items
      .slice(offset, offset + 25)
      .map((Item) => ({ PutRequest: { Item: Item as unknown as Record<string, unknown> } }));
    for (let attempt = 0; pending.length > 0 && attempt < 8; attempt += 1) {
      const result = await dynamo.send(new BatchWriteCommand({ RequestItems: { [table]: pending } }));
      pending = result.UnprocessedItems?.[table] ?? [];
      if (pending.length > 0) await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
    }
    if (pending.length > 0) throw new Error("No se pudieron persistir todas las filas importadas.");
  }
}

export async function clearCampaignRecipients(campaignId: string): Promise<void> {
  const items = await allRecipients(campaignId);
  const table = getConfig().recipientsTable;
  for (let offset = 0; offset < items.length; offset += 25) {
    await dynamo.send(
      new BatchWriteCommand({
        RequestItems: {
          [table]: items.slice(offset, offset + 25).map(({ rowId }) => ({ DeleteRequest: { Key: { campaignId, rowId } } })),
        },
      }),
    );
  }
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  await dynamo.send(new PutCommand({ TableName: getConfig().auditTable, Item: entry }));
}

export async function deleteSuppression(campaignId: string, emailHash: string): Promise<void> {
  await dynamo.send(new DeleteCommand({ TableName: getConfig().suppressionsTable, Key: { campaignId, emailHash } }));
}

export { PutCommand, UpdateCommand, QueryCommand, ScanCommand, GetCommand };
