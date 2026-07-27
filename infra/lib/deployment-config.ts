import type { Node } from "constructs";

export const DEPLOY_REGION = "sa-east-1";
export const PRODUCTION_STAGE = "prod";

export interface DeploymentConfig {
  stage: string;
  expectedAccountId?: string;
  senderDomain: string;
  hostedUiPrefix: string;
  billingEmail: string;
  monthlyBudgetUsd: number;
  allowedTestRecipients: string;
  githubRepository: string;
}

const placeholderFragments = ["example.", "example-", "replace-me", "localhost", "changeme", "todo"];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const domainPattern = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function context(node: Node, name: string, fallback = ""): string {
  const value = node.tryGetContext(name);
  return value === undefined || value === null ? fallback : String(value).trim();
}

function hasPlaceholder(value: string): boolean {
  const normalized = value.toLowerCase();
  return placeholderFragments.some((fragment) => normalized.includes(fragment));
}

function assertProduction(condition: boolean, message: string, stage: string): void {
  if (stage === PRODUCTION_STAGE && !condition) throw new Error(`Configuración de producción inválida: ${message}`);
}

export function loadDeploymentConfig(node: Node): DeploymentConfig {
  const stage = context(node, "stage", "dev").toLowerCase();
  const expectedAccountId = context(node, "expectedAccountId") || undefined;
  const senderDomain = context(node, "senderDomain").toLowerCase();
  const hostedUiPrefix = context(node, "hostedUiPrefix").toLowerCase();
  const billingEmail = context(node, "billingEmail").toLowerCase();
  const allowedTestRecipients = context(node, "allowedTestRecipients");
  const githubRepository = context(node, "githubRepository", "TomasCavataio/notifications-system");
  const monthlyBudgetUsd = Number(context(node, "monthlyBudgetUsd", "35"));

  if (!/^[a-z][a-z0-9-]{1,15}$/.test(stage)) throw new Error(`stage no válido: ${stage}`);
  if (expectedAccountId && !/^\d{12}$/.test(expectedAccountId)) throw new Error("expectedAccountId debe tener exactamente 12 dígitos.");
  if (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd < 5 || monthlyBudgetUsd > 1_000) {
    throw new Error("monthlyBudgetUsd debe ser un número entre 5 y 1000.");
  }
  if (!repositoryPattern.test(githubRepository)) throw new Error("githubRepository debe tener formato propietario/repositorio.");

  assertProduction(Boolean(expectedAccountId), "falta expectedAccountId", stage);
  assertProduction(domainPattern.test(senderDomain), "senderDomain no es un dominio válido", stage);
  assertProduction(!hasPlaceholder(senderDomain), "senderDomain contiene un placeholder", stage);
  assertProduction(/^[a-z0-9-]{3,63}$/.test(hostedUiPrefix), "hostedUiPrefix no es válido", stage);
  assertProduction(!hasPlaceholder(hostedUiPrefix), "hostedUiPrefix contiene un placeholder", stage);
  assertProduction(emailPattern.test(billingEmail), "billingEmail no es válido", stage);
  assertProduction(!hasPlaceholder(billingEmail), "billingEmail contiene un placeholder", stage);
  assertProduction(!hasPlaceholder(githubRepository), "githubRepository contiene un placeholder", stage);

  const recipients = allowedTestRecipients.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  assertProduction(recipients.length > 0, "allowedTestRecipients está vacío", stage);
  assertProduction(recipients.every((email) => emailPattern.test(email)), "allowedTestRecipients contiene un email inválido", stage);
  assertProduction(recipients.every((email) => !hasPlaceholder(email)), "allowedTestRecipients contiene placeholders", stage);

  if (stage === PRODUCTION_STAGE) {
    const discoveredAccount = process.env.CDK_DEFAULT_ACCOUNT;
    if (discoveredAccount && discoveredAccount !== expectedAccountId) {
      throw new Error(`Cuenta AWS incorrecta: CDK detectó ${discoveredAccount}, pero se autorizó ${expectedAccountId}.`);
    }
    const discoveredRegion = process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    if (discoveredRegion && discoveredRegion !== DEPLOY_REGION) {
      throw new Error(`Región AWS incorrecta: se detectó ${discoveredRegion}; producción exige ${DEPLOY_REGION}.`);
    }
  }

  return {
    stage,
    expectedAccountId,
    senderDomain: senderDomain || "notifications.example.invalid",
    hostedUiPrefix: hostedUiPrefix || "sl-notify-replace-me",
    billingEmail: billingEmail || "billing@example.invalid",
    monthlyBudgetUsd,
    allowedTestRecipients: recipients.join(","),
    githubRepository,
  };
}
