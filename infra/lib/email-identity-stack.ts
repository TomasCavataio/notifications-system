import * as cdk from "aws-cdk-lib";
import * as events from "aws-cdk-lib/aws-events";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import type { DeploymentConfig } from "./deployment-config.js";
import type { FoundationStack } from "./foundation-stack.js";

export interface EmailIdentityStackProps extends cdk.StackProps {
  config: DeploymentConfig;
  foundation: FoundationStack;
}

export class EmailIdentityStack extends cdk.Stack {
  readonly configurationSetName = "san-lorenzo-notifications";
  readonly senderDomain: string;

  constructor(scope: Construct, id: string, props: EmailIdentityStackProps) {
    super(scope, id, props);
    const { config, foundation } = props;
    this.senderDomain = config.senderDomain;
    const eventQueue = sqs.Queue.fromQueueAttributes(this, "SesEventQueue", {
      queueArn: foundation.eventQueue.main.queueArn,
      queueUrl: foundation.eventQueue.main.queueUrl,
      keyArn: foundation.dataKey.keyArn,
    });

    const configurationSet = new ses.CfnConfigurationSet(this, "SesConfigurationSet", {
      name: this.configurationSetName,
      reputationOptions: { reputationMetricsEnabled: true },
      sendingOptions: { sendingEnabled: true },
    });
    new ses.CfnVdmAttributes(this, "SesVdm", {
      dashboardAttributes: { engagementMetrics: "ENABLED" },
      guardianAttributes: { optimizedSharedDelivery: "ENABLED" },
    });
    const identity = new ses.CfnEmailIdentity(this, "SesIdentity", {
      emailIdentity: this.senderDomain,
      dkimAttributes: { signingEnabled: true },
      mailFromAttributes: {
        behaviorOnMxFailure: "REJECT_MESSAGE",
        mailFromDomain: `bounce.${this.senderDomain}`,
      },
      configurationSetAttributes: { configurationSetName: configurationSet.ref },
    });

    const eventBus = new events.EventBus(this, "SesEventBus");
    eventBus.addToResourcePolicy(new iam.PolicyStatement({
      sid: "AllowSesEvents",
      actions: ["events:PutEvents"],
      principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
      resources: [eventBus.eventBusArn],
    }));
    new ses.CfnConfigurationSetEventDestination(this, "SesEventDestination", {
      configurationSetName: configurationSet.ref,
      eventDestination: {
        name: "application-events",
        enabled: true,
        matchingEventTypes: [
          "SEND",
          "DELIVERY",
          "DELIVERY_DELAY",
          "BOUNCE",
          "COMPLAINT",
          "REJECT",
          "RENDERING_FAILURE",
          "OPEN",
          "CLICK",
        ],
        eventBridgeDestination: { eventBusArn: eventBus.eventBusArn },
      },
    });
    const eventRule = new events.CfnRule(this, "SesEventRule", {
      eventBusName: eventBus.eventBusName,
      eventPattern: { source: ["aws.ses"] },
      state: "ENABLED",
      targets: [{ arn: eventQueue.queueArn, id: "SesEventQueue" }],
    });
    new sqs.CfnQueuePolicy(this, "SesEventQueuePolicy", {
      queues: [eventQueue.queueUrl],
      policyDocument: {
        Version: "2012-10-17",
        Statement: [{
          Sid: "AllowEventBridgeSesRule",
          Effect: "Allow",
          Principal: { Service: "events.amazonaws.com" },
          Action: "sqs:SendMessage",
          Resource: eventQueue.queueArn,
          Condition: { ArnEquals: { "aws:SourceArn": eventRule.attrArn } },
        }],
      },
    });

    const mailFromDomain = `bounce.${this.senderDomain}`;
    new cdk.CfnOutput(this, "ConfigurationSetName", { value: this.configurationSetName });
    new cdk.CfnOutput(this, "SenderIdentity", { value: this.senderDomain });
    new cdk.CfnOutput(this, "Dkim1Name", { value: identity.attrDkimDnsTokenName1 });
    new cdk.CfnOutput(this, "Dkim1Value", { value: identity.attrDkimDnsTokenValue1 });
    new cdk.CfnOutput(this, "Dkim2Name", { value: identity.attrDkimDnsTokenName2 });
    new cdk.CfnOutput(this, "Dkim2Value", { value: identity.attrDkimDnsTokenValue2 });
    new cdk.CfnOutput(this, "Dkim3Name", { value: identity.attrDkimDnsTokenName3 });
    new cdk.CfnOutput(this, "Dkim3Value", { value: identity.attrDkimDnsTokenValue3 });
    new cdk.CfnOutput(this, "MailFromDomain", { value: mailFromDomain });
    new cdk.CfnOutput(this, "MailFromMxName", { value: mailFromDomain });
    new cdk.CfnOutput(this, "MailFromMxValue", { value: "10 feedback-smtp.sa-east-1.amazonses.com" });
    new cdk.CfnOutput(this, "MailFromSpfName", { value: mailFromDomain });
    new cdk.CfnOutput(this, "MailFromSpfValue", { value: "v=spf1 include:amazonses.com ~all" });
    new cdk.CfnOutput(this, "DmarcName", { value: `_dmarc.${this.senderDomain}` });
    new cdk.CfnOutput(this, "DmarcSuggestedValue", { value: "v=DMARC1; p=none" });
  }
}
