#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";

const outputFile = process.argv[2] ?? "outputs/cdk-outputs.json";
const outputs = JSON.parse(readFileSync(outputFile, "utf8"));
const foundation = outputs["SanLorenzo-Foundation"] ?? {};
const email = outputs["SanLorenzo-EmailIdentity"] ?? {};
const application = outputs["SanLorenzo-Application"] ?? {};

const required = [
  ["Foundation/GitHubDeployRoleArn", foundation.GitHubDeployRoleArn],
  ["Email/SenderIdentity", email.SenderIdentity],
];
const missing = required.filter(([, value]) => !value).map(([name]) => name);
if (missing.length > 0) throw new Error(`Faltan outputs obligatorios: ${missing.join(", ")}`);

const markdown = [
  "## Despliegue de San Lorenzo",
  "",
  ...(application.WebUrl ? [
    `- Web: ${application.WebUrl}`,
    `- API: ${application.ApiUrl}`,
    `- Cognito User Pool: \`${application.UserPoolId}\``,
  ] : ["- Aplicación: todavía no desplegada (solo identidad de email)"]),
  `- Identidad SES: \`${email.SenderIdentity}\``,
  "",
  "### Registros DNS a entregar",
  "",
  "| Tipo | Nombre | Valor |",
  "|---|---|---|",
  ...[1, 2, 3].map((index) => `| CNAME | \`${email[`Dkim${index}Name`]}\` | \`${email[`Dkim${index}Value`]}\` |`),
  `| MX | \`${email.MailFromMxName}\` | \`${email.MailFromMxValue}\` |`,
  `| TXT | \`${email.MailFromSpfName}\` | \`${email.MailFromSpfValue}\` |`,
  `| TXT | \`${email.DmarcName}\` | \`${email.DmarcSuggestedValue}\` |`,
  "",
  "> La política DMARC y su dirección rua deben confirmarse con la Municipalidad antes de publicar el registro definitivo.",
  "",
].join("\n");

process.stdout.write(markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
if (process.env.GITHUB_OUTPUT && application.WebUrl) appendFileSync(process.env.GITHUB_OUTPUT, `web_url=${application.WebUrl}\n`);
