#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { ApplicationStack } from "../lib/application-stack.js";
import { DEPLOY_REGION, loadDeploymentConfig, PRODUCTION_STAGE } from "../lib/deployment-config.js";
import { EmailIdentityStack } from "../lib/email-identity-stack.js";
import { FoundationStack } from "../lib/foundation-stack.js";

const app = new cdk.App();
const config = loadDeploymentConfig(app.node);
const environment = {
  account: config.expectedAccountId ?? process.env.CDK_DEFAULT_ACCOUNT,
  region: DEPLOY_REGION,
};
const protectProduction = config.stage === PRODUCTION_STAGE;
const protectFoundation = protectProduction || config.stage === "bootstrap";

const foundation = new FoundationStack(app, "SanLorenzo-Foundation", {
  config,
  env: environment,
  terminationProtection: protectFoundation,
  description: "Datos, cifrado, colas, auditoría y acceso de despliegue de San Lorenzo",
});
const emailIdentity = new EmailIdentityStack(app, "SanLorenzo-EmailIdentity", {
  config,
  foundation,
  env: environment,
  terminationProtection: protectProduction,
  description: "Identidad, autenticación y eventos de Amazon SES para San Lorenzo",
});
const application = new ApplicationStack(app, "SanLorenzo-Application", {
  config,
  foundation,
  emailIdentity,
  env: environment,
  terminationProtection: protectProduction,
  description: "Aplicación interna y auditable de notificaciones masivas de San Lorenzo",
});

emailIdentity.addDependency(foundation);
application.addDependency(foundation);
application.addDependency(emailIdentity);
