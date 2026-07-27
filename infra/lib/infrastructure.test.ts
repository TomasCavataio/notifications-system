import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { ApplicationStack } from "./application-stack.js";
import { loadDeploymentConfig, type DeploymentConfig } from "./deployment-config.js";
import { EmailIdentityStack } from "./email-identity-stack.js";
import { FoundationStack } from "./foundation-stack.js";

const environment = { region: "sa-east-1", account: "123456789012" };
const config: DeploymentConfig = {
  stage: "prod",
  expectedAccountId: environment.account,
  senderDomain: "avisos.sanlorenzo.gob.ar",
  hostedUiPrefix: "sl-notificaciones-tests",
  billingEmail: "billing@proveedor.test",
  monthlyBudgetUsd: 35,
  allowedTestRecipients: "success@simulator.amazonses.com",
  githubRepository: "TomasCavataio/notifications-system",
};

describe("infraestructura separada", () => {
  it("mantiene datos, colas y OIDC en FoundationStack", () => {
    const app = new cdk.App();
    const stack = new FoundationStack(app, "FoundationTest", { config, env: environment });
    const template = Template.fromStack(stack);

    template.resourceCountIs("AWS::SQS::Queue", 6);
    template.resourceCountIs("AWS::DynamoDB::Table", 6);
    template.hasResourceProperties("AWS::IAM::Role", {
      RoleName: "SanLorenzoGithubDeployRole",
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Condition: Match.objectLike({
              StringEquals: Match.objectLike({
                "token.actions.githubusercontent.com:sub": "repo:TomasCavataio/notifications-system:environment:production",
              }),
            }),
          }),
        ]),
      }),
    });
  });

  it("aísla la identidad SES y publica todos sus eventos", () => {
    const app = new cdk.App();
    const foundation = new FoundationStack(app, "FoundationForEmail", { config, env: environment });
    const stack = new EmailIdentityStack(app, "EmailTest", { config, foundation, env: environment });
    const template = Template.fromStack(stack);

    template.resourceCountIs("AWS::SES::EmailIdentity", 1);
    template.hasResourceProperties("AWS::SES::ConfigurationSetEventDestination", {
      EventDestination: Match.objectLike({
        MatchingEventTypes: Match.arrayWith(["DELIVERY", "BOUNCE", "COMPLAINT", "OPEN", "CLICK"]),
      }),
    });
  });

  it("protege la aplicación con Cognito, WAF y health check público", () => {
    const app = new cdk.App();
    const foundation = new FoundationStack(app, "FoundationForApp", { config, env: environment });
    const email = new EmailIdentityStack(app, "EmailForApp", { config, foundation, env: environment });
    const stack = new ApplicationStack(app, "ApplicationTest", { config, foundation, emailIdentity: email, env: environment });
    const template = Template.fromStack(stack);

    expect(Object.keys(template.findResources("AWS::Lambda::Function")).length).toBeGreaterThanOrEqual(7);
    template.hasResourceProperties("AWS::Cognito::UserPool", { MfaConfiguration: "ON" });
    template.resourceCountIs("AWS::WAFv2::WebACL", 1);
    template.hasResourceProperties("AWS::ApiGateway::Method", {
      HttpMethod: "GET",
      AuthorizationType: "NONE",
    });
  }, 120_000);
});

describe("validaciones de despliegue", () => {
  it("rechaza placeholders y cuentas ausentes en producción", () => {
    const app = new cdk.App({
      context: {
        stage: "prod",
        senderDomain: "notifications.example.invalid",
        hostedUiPrefix: "replace-me",
        billingEmail: "billing@example.invalid",
        allowedTestRecipients: "success@simulator.amazonses.com",
      },
    });
    expect(() => loadDeploymentConfig(app.node)).toThrow(/expectedAccountId|placeholder/);
  });

  it("rechaza una región distinta para producción", () => {
    const previous = process.env.CDK_DEFAULT_REGION;
    process.env.CDK_DEFAULT_REGION = "us-east-1";
    const app = new cdk.App({
      context: {
        stage: "prod",
        expectedAccountId: "123456789012",
        senderDomain: "avisos.sanlorenzo.gob.ar",
        hostedUiPrefix: "sl-notificaciones-prod",
        billingEmail: "billing@proveedor.test",
        allowedTestRecipients: "success@simulator.amazonses.com",
      },
    });
    try {
      expect(() => loadDeploymentConfig(app.node)).toThrow(/Región AWS incorrecta/);
    } finally {
      if (previous === undefined) delete process.env.CDK_DEFAULT_REGION;
      else process.env.CDK_DEFAULT_REGION = previous;
    }
  });
});
