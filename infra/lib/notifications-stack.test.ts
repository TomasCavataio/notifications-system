import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { NotificationsStack } from "./notifications-stack.js";

describe("NotificationsStack", () => {
  it("provisions the protected, asynchronous notification pipeline", () => {
    const app = new cdk.App({
      context: {
        senderDomain: "avisos.example.org",
        webCallbackUrl: "https://internal.example.org",
        hostedUiPrefix: "sl-notify-tests",
        billingEmail: "billing@example.org",
        monthlyBudgetUsd: 50,
        allowedTestRecipients: "success@simulator.amazonses.com",
      },
    });
    const stack = new NotificationsStack(app, "TestStack", { env: { region: "sa-east-1", account: "123456789012" } });
    const template = Template.fromStack(stack);

    template.resourceCountIs("AWS::SQS::Queue", 6);
    template.resourceCountIs("AWS::DynamoDB::Table", 6);
    expect(Object.keys(template.findResources("AWS::Lambda::Function")).length).toBeGreaterThanOrEqual(7);
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      MfaConfiguration: "ON",
    });
    template.hasResourceProperties("AWS::SES::ConfigurationSetEventDestination", {
      EventDestination: Match.objectLike({
        MatchingEventTypes: Match.arrayWith(["DELIVERY", "BOUNCE", "COMPLAINT", "OPEN", "CLICK"]),
      }),
    });
  }, 120_000);
});
