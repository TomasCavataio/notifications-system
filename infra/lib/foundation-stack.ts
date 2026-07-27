import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cdk from "aws-cdk-lib";
import * as cloudtrail from "aws-cdk-lib/aws-cloudtrail";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import type { DeploymentConfig } from "./deployment-config.js";

export interface QueuePair {
  main: sqs.Queue;
  dlq: sqs.Queue;
}

export interface FoundationStackProps extends cdk.StackProps {
  config: DeploymentConfig;
}

export class FoundationStack extends cdk.Stack {
  readonly dataKey: kms.Key;
  readonly sourceBucket: s3.Bucket;
  readonly reportsBucket: s3.Bucket;
  readonly campaignsTable: dynamodb.Table;
  readonly templatesTable: dynamodb.Table;
  readonly recipientsTable: dynamodb.Table;
  readonly eventsTable: dynamodb.Table;
  readonly auditTable: dynamodb.Table;
  readonly suppressionsTable: dynamodb.Table;
  readonly importQueue: QueuePair;
  readonly sendQueue: QueuePair;
  readonly eventQueue: QueuePair;
  readonly unsubscribeSecret: secretsmanager.Secret;
  readonly githubDeployRole: iam.Role;

  constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, props);
    const { config } = props;

    this.dataKey = new kms.Key(this, "DataKey", {
      enableKeyRotation: true,
      alias: "alias/san-lorenzo-notifications",
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.dataKey.addToResourcePolicy(new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal("events.amazonaws.com")],
      actions: ["kms:Decrypt", "kms:GenerateDataKey"],
      resources: ["*"],
      conditions: {
        StringEquals: { "aws:SourceAccount": cdk.Aws.ACCOUNT_ID },
        ArnLike: { "aws:SourceArn": `arn:${cdk.Aws.PARTITION}:events:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:rule/*` },
      },
    }));

    this.sourceBucket = new s3.Bucket(this, "SourceBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(365), noncurrentVersionExpiration: cdk.Duration.days(365) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.reportsBucket = new s3.Bucket(this, "ReportsBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(365), noncurrentVersionExpiration: cdk.Duration.days(365) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const table = (logicalId: string, partitionKey: dynamodb.Attribute, sortKey?: dynamodb.Attribute) =>
      new dynamodb.Table(this, logicalId, {
        partitionKey,
        sortKey,
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
        encryptionKey: this.dataKey,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        timeToLiveAttribute: logicalId === "TemplatesTable" ? undefined : "expiresAt",
      });

    this.campaignsTable = table("CampaignsTable", { name: "id", type: dynamodb.AttributeType.STRING });
    this.campaignsTable.addGlobalSecondaryIndex({
      indexName: "ByState",
      partitionKey: { name: "state", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "updatedAt", type: dynamodb.AttributeType.STRING },
    });
    this.templatesTable = table(
      "TemplatesTable",
      { name: "id", type: dynamodb.AttributeType.STRING },
      { name: "version", type: dynamodb.AttributeType.NUMBER },
    );
    this.recipientsTable = table(
      "RecipientsTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "rowId", type: dynamodb.AttributeType.STRING },
    );
    this.recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByDispatch",
      partitionKey: { name: "dispatchKey", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "rowId", type: dynamodb.AttributeType.STRING },
    });
    this.recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByCampaignEmail",
      partitionKey: { name: "campaignEmailKey", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "rowId", type: dynamodb.AttributeType.STRING },
    });
    this.recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByMessageId",
      partitionKey: { name: "sesMessageId", type: dynamodb.AttributeType.STRING },
    });
    this.eventsTable = table("EventsTable", { name: "eventId", type: dynamodb.AttributeType.STRING });
    this.eventsTable.addGlobalSecondaryIndex({
      indexName: "ByCampaign",
      partitionKey: { name: "campaignId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "occurredAt", type: dynamodb.AttributeType.STRING },
    });
    this.auditTable = table(
      "AuditTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "sortKey", type: dynamodb.AttributeType.STRING },
    );
    this.suppressionsTable = table(
      "SuppressionsTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "emailHash", type: dynamodb.AttributeType.STRING },
    );

    this.importQueue = this.createQueuePair("ImportQueue", cdk.Duration.minutes(15));
    this.sendQueue = this.createQueuePair("SendQueue", cdk.Duration.minutes(5));
    this.eventQueue = this.createQueuePair("SesEventQueue", cdk.Duration.minutes(2));

    this.unsubscribeSecret = new secretsmanager.Secret(this, "UnsubscribeSecret", {
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      encryptionKey: this.dataKey,
    });

    const trailBucket = new s3.Bucket(this, "TrailBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(365) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const trail = new cloudtrail.Trail(this, "AuditTrail", {
      bucket: trailBucket,
      encryptionKey: this.dataKey,
      sendToCloudWatchLogs: true,
      cloudWatchLogsRetention: logs.RetentionDays.ONE_YEAR,
    });
    trail.addS3EventSelector([{ bucket: this.sourceBucket }, { bucket: this.reportsBucket }], {
      readWriteType: cloudtrail.ReadWriteType.ALL,
    });

    if (!config.billingEmail.endsWith("@example.invalid")) {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: config.monthlyBudgetUsd, unit: "USD" },
        },
        notificationsWithSubscribers: [10, 20, 30].map((threshold) => ({
          notification: {
            comparisonOperator: "GREATER_THAN",
            notificationType: "ACTUAL",
            threshold,
            thresholdType: "ABSOLUTE_VALUE",
          },
          subscribers: [{ subscriptionType: "EMAIL", address: config.billingEmail }],
        })),
      });
    }

    const githubProvider = new iam.OpenIdConnectProvider(this, "GitHubOidcProvider", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    const githubPrincipal = new iam.OpenIdConnectPrincipal(githubProvider).withConditions({
      StringEquals: {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": `repo:${config.githubRepository}:environment:production`,
      },
    });
    this.githubDeployRole = new iam.Role(this, "GitHubDeployRole", {
      roleName: "SanLorenzoGithubDeployRole",
      assumedBy: githubPrincipal,
      description: "Credenciales temporales de GitHub Actions para desplegar CDK en producción",
      maxSessionDuration: cdk.Duration.hours(1),
    });
    this.githubDeployRole.addToPolicy(new iam.PolicyStatement({
      actions: ["sts:AssumeRole", "sts:TagSession"],
      resources: [
        `arn:${cdk.Aws.PARTITION}:iam::${cdk.Aws.ACCOUNT_ID}:role/cdk-hnb659fds-deploy-role-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
        `arn:${cdk.Aws.PARTITION}:iam::${cdk.Aws.ACCOUNT_ID}:role/cdk-hnb659fds-file-publishing-role-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
        `arn:${cdk.Aws.PARTITION}:iam::${cdk.Aws.ACCOUNT_ID}:role/cdk-hnb659fds-image-publishing-role-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
        `arn:${cdk.Aws.PARTITION}:iam::${cdk.Aws.ACCOUNT_ID}:role/cdk-hnb659fds-lookup-role-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
      ],
    }));
    this.githubDeployRole.addToPolicy(new iam.PolicyStatement({
      actions: ["cloudformation:DescribeStacks"],
      resources: [`arn:${cdk.Aws.PARTITION}:cloudformation:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:stack/SanLorenzo-*/*`],
    }));
    this.githubDeployRole.addToPolicy(new iam.PolicyStatement({
      actions: ["dynamodb:DescribeTable", "sqs:GetQueueAttributes", "ses:GetEmailIdentity", "ses:GetConfigurationSet"],
      resources: ["*"],
    }));
    this.githubDeployRole.addToPolicy(new iam.PolicyStatement({
      actions: ["s3:ListBucket"],
      resources: [`arn:${cdk.Aws.PARTITION}:s3:::sanlorenzo-*`],
    }));

    new cdk.CfnOutput(this, "DataKeyArn", { value: this.dataKey.keyArn });
    new cdk.CfnOutput(this, "SourceBucketName", { value: this.sourceBucket.bucketName });
    new cdk.CfnOutput(this, "ReportsBucketName", { value: this.reportsBucket.bucketName });
    new cdk.CfnOutput(this, "CampaignsTableName", { value: this.campaignsTable.tableName });
    new cdk.CfnOutput(this, "TemplatesTableName", { value: this.templatesTable.tableName });
    new cdk.CfnOutput(this, "RecipientsTableName", { value: this.recipientsTable.tableName });
    new cdk.CfnOutput(this, "EventsTableName", { value: this.eventsTable.tableName });
    new cdk.CfnOutput(this, "AuditTableName", { value: this.auditTable.tableName });
    new cdk.CfnOutput(this, "SuppressionsTableName", { value: this.suppressionsTable.tableName });
    new cdk.CfnOutput(this, "ImportQueueUrl", { value: this.importQueue.main.queueUrl });
    new cdk.CfnOutput(this, "ImportDlqUrl", { value: this.importQueue.dlq.queueUrl });
    new cdk.CfnOutput(this, "SendQueueUrl", { value: this.sendQueue.main.queueUrl });
    new cdk.CfnOutput(this, "SendDlqUrl", { value: this.sendQueue.dlq.queueUrl });
    new cdk.CfnOutput(this, "SesEventQueueUrl", { value: this.eventQueue.main.queueUrl });
    new cdk.CfnOutput(this, "SesEventDlqUrl", { value: this.eventQueue.dlq.queueUrl });
    new cdk.CfnOutput(this, "GitHubDeployRoleArn", { value: this.githubDeployRole.roleArn });
  }

  private createQueuePair(id: string, timeout: cdk.Duration): QueuePair {
    const dlq = new sqs.Queue(this, `${id}Dlq`, {
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.dataKey,
      retentionPeriod: cdk.Duration.days(14),
    });
    const main = new sqs.Queue(this, id, {
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.dataKey,
      visibilityTimeout: timeout,
      retentionPeriod: cdk.Duration.days(4),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    });
    new cloudwatch.Alarm(this, `${id}DlqAlarm`, {
      metric: dlq.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    });
    return { main, dlq };
  }
}
