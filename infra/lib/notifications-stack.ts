import path from "node:path";
import { fileURLToPath } from "node:url";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cdk from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cloudtrail from "aws-cdk-lib/aws-cloudtrail";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as eventTargets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaEventSources from "aws-cdk-lib/aws-lambda-event-sources";
import * as logs from "aws-cdk-lib/aws-logs";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { Construct } from "constructs";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, dirname.includes(`${path.sep}dist${path.sep}`) ? "../../.." : "../..");

export class NotificationsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);
    const senderDomain = this.node.tryGetContext("senderDomain") as string;
    const callbackUrl = this.node.tryGetContext("webCallbackUrl") as string;
    const hostedUiPrefix = this.node.tryGetContext("hostedUiPrefix") as string;
    const billingEmail = this.node.tryGetContext("billingEmail") as string;
    const allowedTestRecipients = this.node.tryGetContext("allowedTestRecipients") as string;
    const monthlyBudgetUsd = Number(this.node.tryGetContext("monthlyBudgetUsd") ?? 50);
    const stage = this.node.tryGetContext("stage") as string ?? "prod";

    const dataKey = new kms.Key(this, "DataKey", {
      enableKeyRotation: true,
      alias: "alias/san-lorenzo-notifications",
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const sourceBucket = new s3.Bucket(this, "SourceBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: dataKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(365), noncurrentVersionExpiration: cdk.Duration.days(365) }],
      cors: [{ allowedMethods: [s3.HttpMethods.PUT], allowedOrigins: [callbackUrl], allowedHeaders: ["*"] }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const reportsBucket = new s3.Bucket(this, "ReportsBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: dataKey,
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
        encryptionKey: dataKey,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        timeToLiveAttribute: logicalId === "TemplatesTable" ? undefined : "expiresAt",
      });

    const campaignsTable = table("CampaignsTable", { name: "id", type: dynamodb.AttributeType.STRING });
    campaignsTable.addGlobalSecondaryIndex({
      indexName: "ByState",
      partitionKey: { name: "state", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "updatedAt", type: dynamodb.AttributeType.STRING },
    });
    const templatesTable = table(
      "TemplatesTable",
      { name: "id", type: dynamodb.AttributeType.STRING },
      { name: "version", type: dynamodb.AttributeType.NUMBER },
    );
    const recipientsTable = table(
      "RecipientsTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "rowId", type: dynamodb.AttributeType.STRING },
    );
    recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByDispatch",
      partitionKey: { name: "dispatchKey", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "rowId", type: dynamodb.AttributeType.STRING },
    });
    recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByCampaignEmail",
      partitionKey: { name: "campaignEmailKey", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "rowId", type: dynamodb.AttributeType.STRING },
    });
    recipientsTable.addGlobalSecondaryIndex({
      indexName: "ByMessageId",
      partitionKey: { name: "sesMessageId", type: dynamodb.AttributeType.STRING },
    });
    const eventsTable = table("EventsTable", { name: "eventId", type: dynamodb.AttributeType.STRING });
    eventsTable.addGlobalSecondaryIndex({
      indexName: "ByCampaign",
      partitionKey: { name: "campaignId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "occurredAt", type: dynamodb.AttributeType.STRING },
    });
    const auditTable = table(
      "AuditTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "sortKey", type: dynamodb.AttributeType.STRING },
    );
    const suppressionsTable = table(
      "SuppressionsTable",
      { name: "campaignId", type: dynamodb.AttributeType.STRING },
      { name: "emailHash", type: dynamodb.AttributeType.STRING },
    );

    const queue = (id: string, timeout: cdk.Duration) => {
      const dlq = new sqs.Queue(this, `${id}Dlq`, {
        encryption: sqs.QueueEncryption.KMS,
        encryptionMasterKey: dataKey,
        retentionPeriod: cdk.Duration.days(14),
      });
      const main = new sqs.Queue(this, id, {
        encryption: sqs.QueueEncryption.KMS,
        encryptionMasterKey: dataKey,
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
    };
    const importQueue = queue("ImportQueue", cdk.Duration.minutes(15));
    const sendQueue = queue("SendQueue", cdk.Duration.minutes(5));
    const eventQueue = queue("SesEventQueue", cdk.Duration.minutes(2));

    const unsubscribeSecret = new secretsmanager.Secret(this, "UnsubscribeSecret", {
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      encryptionKey: dataKey,
    });

    const commonEnvironment = {
      STAGE: stage,
      CAMPAIGNS_TABLE: campaignsTable.tableName,
      TEMPLATES_TABLE: templatesTable.tableName,
      RECIPIENTS_TABLE: recipientsTable.tableName,
      EVENTS_TABLE: eventsTable.tableName,
      AUDIT_TABLE: auditTable.tableName,
      SUPPRESSIONS_TABLE: suppressionsTable.tableName,
      SOURCE_BUCKET: sourceBucket.bucketName,
      REPORTS_BUCKET: reportsBucket.bucketName,
      IMPORT_QUEUE_URL: importQueue.main.queueUrl,
      SEND_QUEUE_URL: sendQueue.main.queueUrl,
      SES_CONFIGURATION_SET: "san-lorenzo-notifications",
      SES_SENDER_IDENTITY: senderDomain,
      UNSUBSCRIBE_SECRET_ARN: unsubscribeSecret.secretArn,
      RETENTION_DAYS: "365",
      ALLOWED_TEST_RECIPIENTS: allowedTestRecipients,
    };

    const functionFrom = (
      id: string,
      entry: string,
      overrides: Partial<ConstructorParameters<typeof NodejsFunction>[2]> = {},
    ) => {
      const logGroup = new logs.LogGroup(this, `${id}LogGroup`, {
        retention: logs.RetentionDays.ONE_YEAR,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      });
      return new NodejsFunction(this, id, {
        entry: path.join(root, "apps/api/src", entry),
        handler: "handler",
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 1024,
        timeout: cdk.Duration.seconds(30),
        logGroup,
        environment: commonEnvironment,
        bundling: { minify: true, sourceMap: true, target: "node22", externalModules: [] },
        ...overrides,
      });
    };

    const adminFunction = functionFrom("AdminFunction", "admin-api.ts", { memorySize: 1024, timeout: cdk.Duration.seconds(60) });
    const unsubscribeFunction = functionFrom("UnsubscribeFunction", "unsubscribe-handler.ts");
    const importFunction = functionFrom("ImportFunction", "import-worker.ts", { memorySize: 4096, timeout: cdk.Duration.minutes(15) });
    const sendFunction = functionFrom("SendFunction", "send-worker.ts", { memorySize: 1024, timeout: cdk.Duration.minutes(2), reservedConcurrentExecutions: 20 });
    const eventFunction = functionFrom("EventFunction", "event-worker.ts", { memorySize: 1024, timeout: cdk.Duration.minutes(1) });
    const reportFunction = functionFrom("ReportFunction", "report-worker.ts", { memorySize: 4096, timeout: cdk.Duration.minutes(15) });
    const dispatcherFunction = functionFrom("DispatcherFunction", "dispatcher.ts", { memorySize: 512, timeout: cdk.Duration.minutes(1) });

    importFunction.addEventSource(new lambdaEventSources.SqsEventSource(importQueue.main, { batchSize: 1 }));
    sendFunction.addEventSource(new lambdaEventSources.SqsEventSource(sendQueue.main, { batchSize: 10, reportBatchItemFailures: true, maxConcurrency: 20 }));
    eventFunction.addEventSource(new lambdaEventSources.SqsEventSource(eventQueue.main, { batchSize: 10, reportBatchItemFailures: true }));
    new events.Rule(this, "DispatcherSchedule", {
      schedule: events.Schedule.rate(cdk.Duration.minutes(1)),
      targets: [new eventTargets.LambdaFunction(dispatcherFunction)],
    });

    const schedulerRole = new iam.Role(this, "ReportSchedulerRole", { assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com") });
    reportFunction.grantInvoke(schedulerRole);

    // Per-function access matrix. A compromised worker cannot read or mutate
    // unrelated campaign stores.
    campaignsTable.grantReadWriteData(adminFunction);
    templatesTable.grantReadWriteData(adminFunction);
    recipientsTable.grantReadWriteData(adminFunction);
    auditTable.grantReadWriteData(adminFunction);

    campaignsTable.grantReadWriteData(unsubscribeFunction);
    recipientsTable.grantReadWriteData(unsubscribeFunction);
    auditTable.grantWriteData(unsubscribeFunction);
    suppressionsTable.grantReadWriteData(unsubscribeFunction);

    campaignsTable.grantReadWriteData(importFunction);
    templatesTable.grantReadData(importFunction);
    recipientsTable.grantReadWriteData(importFunction);
    auditTable.grantWriteData(importFunction);

    campaignsTable.grantReadWriteData(sendFunction);
    templatesTable.grantReadData(sendFunction);
    recipientsTable.grantReadWriteData(sendFunction);
    auditTable.grantWriteData(sendFunction);
    suppressionsTable.grantReadData(sendFunction);

    campaignsTable.grantReadWriteData(eventFunction);
    recipientsTable.grantReadWriteData(eventFunction);
    eventsTable.grantReadWriteData(eventFunction);
    auditTable.grantWriteData(eventFunction);

    campaignsTable.grantReadWriteData(reportFunction);
    recipientsTable.grantReadData(reportFunction);
    eventsTable.grantReadData(reportFunction);
    auditTable.grantWriteData(reportFunction);

    campaignsTable.grantReadData(dispatcherFunction);
    recipientsTable.grantReadData(dispatcherFunction);
    sourceBucket.grantReadWrite(adminFunction);
    sourceBucket.grantRead(importFunction);
    reportsBucket.grantRead(adminFunction);
    reportsBucket.grantReadWrite(reportFunction);
    importQueue.main.grantSendMessages(adminFunction);
    sendQueue.main.grantSendMessages(dispatcherFunction);
    unsubscribeSecret.grantRead(sendFunction);
    unsubscribeSecret.grantRead(unsubscribeFunction);
    adminFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:GetAccount", "ses:GetEmailIdentity", "ses:SendEmail"], resources: ["*"] }));
    sendFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: ["*"] }));
    dispatcherFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:GetAccount"], resources: ["*"] }));
    for (const fn of [adminFunction, sendFunction, eventFunction]) {
      fn.addEnvironment("REPORT_FUNCTION_ARN", reportFunction.functionArn);
      fn.addEnvironment("SCHEDULER_ROLE_ARN", schedulerRole.roleArn);
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["scheduler:CreateSchedule"], resources: ["*"] }));
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["iam:PassRole"], resources: [schedulerRole.roleArn] }));
    }

    const configurationSet = new ses.CfnConfigurationSet(this, "SesConfigurationSet", {
      name: commonEnvironment.SES_CONFIGURATION_SET,
      reputationOptions: { reputationMetricsEnabled: true },
      sendingOptions: { sendingEnabled: true },
    });
    new ses.CfnVdmAttributes(this, "SesVdm", {
      dashboardAttributes: { engagementMetrics: "ENABLED" },
      guardianAttributes: { optimizedSharedDelivery: "ENABLED" },
    });
    const sesIdentity = new ses.CfnEmailIdentity(this, "SesIdentity", {
      emailIdentity: senderDomain,
      dkimAttributes: { signingEnabled: true },
      mailFromAttributes: { behaviorOnMxFailure: "REJECT_MESSAGE", mailFromDomain: `bounce.${senderDomain}` },
      configurationSetAttributes: { configurationSetName: configurationSet.ref },
    });
    const sesEventBus = new events.EventBus(this, "SesEventBus");
    sesEventBus.addToResourcePolicy(new iam.PolicyStatement({
      sid: "AllowSesEvents",
      actions: ["events:PutEvents"],
      principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
      resources: [sesEventBus.eventBusArn],
    }));
    new ses.CfnConfigurationSetEventDestination(this, "SesEventDestination", {
      configurationSetName: configurationSet.ref,
      eventDestination: {
        name: "application-events",
        enabled: true,
        matchingEventTypes: ["SEND", "DELIVERY", "DELIVERY_DELAY", "BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE", "OPEN", "CLICK"],
        eventBridgeDestination: { eventBusArn: sesEventBus.eventBusArn },
      },
    });
    new events.Rule(this, "SesEventRule", {
      eventBus: sesEventBus,
      eventPattern: { source: ["aws.ses"] },
      targets: [new eventTargets.SqsQueue(eventQueue.main)],
    });

    const userPool = new cognito.UserPool(this, "AdminUserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      standardAttributes: { email: { required: true, mutable: false } },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: { minLength: 14, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const userPoolClient = userPool.addClient("WebClient", {
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [callbackUrl],
        logoutUrls: [callbackUrl],
      },
      preventUserExistenceErrors: true,
    });
    const userPoolDomain = userPool.addDomain("HostedUiDomain", { cognitoDomain: { domainPrefix: hostedUiPrefix } });

    const api = new apigateway.RestApi(this, "AdminApi", {
      deployOptions: { stageName: "prod", metricsEnabled: true, loggingLevel: apigateway.MethodLoggingLevel.INFO, dataTraceEnabled: false },
      defaultCorsPreflightOptions: {
        allowOrigins: [callbackUrl],
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: ["authorization", "content-type"],
      },
    });
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, "ApiAuthorizer", { cognitoUserPools: [userPool] });
    const publicUnsubscribe = api.root.addResource("u").addResource("{token}");
    const unsubscribeIntegration = new apigateway.LambdaIntegration(unsubscribeFunction);
    publicUnsubscribe.addMethod("GET", unsubscribeIntegration, { authorizationType: apigateway.AuthorizationType.NONE });
    publicUnsubscribe.addMethod("POST", unsubscribeIntegration, { authorizationType: apigateway.AuthorizationType.NONE });
    api.root.addProxy({
      defaultIntegration: new apigateway.LambdaIntegration(adminFunction),
      anyMethod: true,
      defaultMethodOptions: { authorizationType: apigateway.AuthorizationType.COGNITO, authorizer },
    });
    // Only the asynchronous sender needs to construct public links. Referencing
    // the API stage from either integrated Lambda would create a CloudFormation
    // dependency cycle (API method -> Lambda -> API stage).
    sendFunction.addEnvironment("UNSUBSCRIBE_BASE_URL", api.url.replace(/\/$/, ""));

    const webAcl = new wafv2.CfnWebACL(this, "ApiWebAcl", {
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "SanLorenzoApi", sampledRequestsEnabled: true },
      rules: [
        {
          name: "AWSManagedCommon",
          priority: 0,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { name: "AWSManagedRulesCommonRuleSet", vendorName: "AWS" } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "Common", sampledRequestsEnabled: true },
        },
        {
          name: "RateLimit",
          priority: 1,
          action: { block: {} },
          statement: { rateBasedStatement: { aggregateKeyType: "IP", limit: 2_000 } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "RateLimit", sampledRequestsEnabled: true },
        },
      ],
    });
    new wafv2.CfnWebACLAssociation(this, "ApiWebAclAssociation", {
      resourceArn: `arn:${cdk.Aws.PARTITION}:apigateway:${cdk.Aws.REGION}::/restapis/${api.restApiId}/stages/${api.deploymentStage.stageName}`,
      webAclArn: webAcl.attrArn,
    });

    const webBucket = new s3.Bucket(this, "WebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const webOrigin = origins.S3BucketOrigin.withOriginAccessControl(webBucket);
    const distribution = new cloudfront.Distribution(this, "WebDistribution", {
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: webOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html", ttl: cdk.Duration.minutes(1) },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html", ttl: cdk.Duration.minutes(1) },
      ],
    });
    new s3deploy.BucketDeployment(this, "WebDeployment", {
      sources: [s3deploy.Source.asset(path.join(root, "apps/web/dist"))],
      destinationBucket: webBucket,
      distribution,
      distributionPaths: ["/*"],
    });

    const trailBucket = new s3.Bucket(this, "TrailBucket", {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: dataKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(365) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const trail = new cloudtrail.Trail(this, "AuditTrail", { bucket: trailBucket, encryptionKey: dataKey, sendToCloudWatchLogs: true, cloudWatchLogsRetention: logs.RetentionDays.ONE_YEAR });
    trail.addS3EventSelector([{ bucket: sourceBucket }, { bucket: reportsBucket }], { readWriteType: cloudtrail.ReadWriteType.ALL });

    if (!billingEmail.endsWith("@example.invalid")) {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: { budgetType: "COST", timeUnit: "MONTHLY", budgetLimit: { amount: monthlyBudgetUsd, unit: "USD" } },
        notificationsWithSubscribers: [
          {
            notification: { comparisonOperator: "GREATER_THAN", notificationType: "FORECASTED", threshold: 80, thresholdType: "PERCENTAGE" },
            subscribers: [{ subscriptionType: "EMAIL", address: billingEmail }],
          },
        ],
      });
    }

    new cdk.CfnOutput(this, "ApiUrl", { value: api.url });
    new cdk.CfnOutput(this, "WebUrl", { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new cdk.CfnOutput(this, "UserPoolClientId", { value: userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, "HostedUiUrl", { value: userPoolDomain.baseUrl() });
    new cdk.CfnOutput(this, "SenderIdentity", { value: senderDomain });
    new cdk.CfnOutput(this, "Dkim1Name", { value: sesIdentity.attrDkimDnsTokenName1 });
    new cdk.CfnOutput(this, "Dkim1Value", { value: sesIdentity.attrDkimDnsTokenValue1 });
    new cdk.CfnOutput(this, "Dkim2Name", { value: sesIdentity.attrDkimDnsTokenName2 });
    new cdk.CfnOutput(this, "Dkim2Value", { value: sesIdentity.attrDkimDnsTokenValue2 });
    new cdk.CfnOutput(this, "Dkim3Name", { value: sesIdentity.attrDkimDnsTokenName3 });
    new cdk.CfnOutput(this, "Dkim3Value", { value: sesIdentity.attrDkimDnsTokenValue3 });
    new cdk.CfnOutput(this, "MailFromDomain", { value: `bounce.${senderDomain}` });
  }
}
