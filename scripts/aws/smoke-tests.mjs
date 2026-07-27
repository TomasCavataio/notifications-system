#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const outputFile = process.argv[2] ?? "outputs/cdk-outputs.json";
const expectedAccountId = process.env.AWS_ACCOUNT_ID;
const region = process.env.AWS_REGION ?? "sa-east-1";
if (!expectedAccountId || !/^\d{12}$/.test(expectedAccountId)) throw new Error("Falta AWS_ACCOUNT_ID válido.");
if (region !== "sa-east-1") throw new Error(`Región inesperada: ${region}`);

const outputs = JSON.parse(readFileSync(outputFile, "utf8"));
const foundation = outputs["SanLorenzo-Foundation"] ?? {};
const email = outputs["SanLorenzo-EmailIdentity"] ?? {};
const application = outputs["SanLorenzo-Application"] ?? {};

function aws(service, args) {
  const result = spawnSync("aws", [service, ...args, "--region", region], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Falló aws ${service} ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
}

const actualAccount = aws("sts", ["get-caller-identity", "--query", "Account", "--output", "text"]);
if (actualAccount !== expectedAccountId) throw new Error(`Cuenta AWS incorrecta: ${actualAccount}`);

const deployedStacks = ["SanLorenzo-Foundation", "SanLorenzo-EmailIdentity"];
if (application.WebUrl) deployedStacks.push("SanLorenzo-Application");
for (const stackName of deployedStacks) {
  const protectedValue = aws("cloudformation", [
    "describe-stacks", "--stack-name", stackName, "--query", "Stacks[0].EnableTerminationProtection", "--output", "text",
  ]);
  if (protectedValue !== "True") throw new Error(`${stackName} no tiene termination protection.`);
}

for (const bucket of [foundation.SourceBucketName, foundation.ReportsBucketName, application.WebBucketName].filter(Boolean)) {
  if (!bucket) throw new Error("Falta un output de bucket.");
  aws("s3api", ["head-bucket", "--bucket", bucket]);
}
for (const table of [
  foundation.CampaignsTableName,
  foundation.TemplatesTableName,
  foundation.RecipientsTableName,
  foundation.EventsTableName,
  foundation.AuditTableName,
  foundation.SuppressionsTableName,
]) {
  if (!table) throw new Error("Falta un output de DynamoDB.");
  aws("dynamodb", ["describe-table", "--table-name", table, "--query", "Table.TableStatus", "--output", "text"]);
}
for (const queueUrl of [
  foundation.ImportQueueUrl,
  foundation.ImportDlqUrl,
  foundation.SendQueueUrl,
  foundation.SendDlqUrl,
  foundation.SesEventQueueUrl,
  foundation.SesEventDlqUrl,
]) {
  if (!queueUrl) throw new Error("Falta un output de SQS.");
  aws("sqs", ["get-queue-attributes", "--queue-url", queueUrl, "--attribute-names", "QueueArn"]);
}

aws("sesv2", ["get-email-identity", "--email-identity", email.SenderIdentity]);
aws("sesv2", ["get-configuration-set", "--configuration-set-name", email.ConfigurationSetName]);

async function fetchWithRetry(url, assertion, label) {
  let lastError;
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000) });
      const body = await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!assertion(body)) throw new Error("contenido inesperado");
      process.stdout.write(`✓ ${label}\n`);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 10) await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  throw new Error(`${label}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

if (application.WebUrl) {
  await fetchWithRetry(application.HealthUrl, (body) => body.includes("ok"), "API health");
  await fetchWithRetry(application.WebUrl, (body) => body.includes("Notificaciones San Lorenzo"), "CloudFront web");
  process.stdout.write("✓ Recursos, protección, SES, API y web verificados.\n");
} else {
  process.stdout.write("✓ Foundation, protección e identidad SES verificadas; la aplicación permanece sin desplegar.\n");
}
