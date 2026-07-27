import path from "node:path";
import { fileURLToPath } from "node:url";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as cdk from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as cr from "aws-cdk-lib/custom-resources";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as eventTargets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaEventSources from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import type { Construct } from "constructs";
import type { DeploymentConfig } from "./deployment-config.js";
import { DEPLOY_REGION } from "./deployment-config.js";
import type { EmailIdentityStack } from "./email-identity-stack.js";
import type { FoundationStack } from "./foundation-stack.js";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, dirname.includes(`${path.sep}dist${path.sep}`) ? "../../.." : "../..");

export interface ApplicationStackProps extends cdk.StackProps {
  config: DeploymentConfig;
  foundation: FoundationStack;
  emailIdentity: EmailIdentityStack;
}

export class ApplicationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ApplicationStackProps) {
    super(scope, id, props);
    const { config, foundation, emailIdentity } = props;

    // Import persistent resources into this stack before granting access. This
    // keeps every IAM policy with the Lambda role and prevents FoundationStack
    // from acquiring a reverse dependency on replaceable application code.
    const dataKey = kms.Key.fromKeyArn(this, "FoundationDataKey", foundation.dataKey.keyArn);
    const table = (logicalId: string, source: dynamodb.ITable, hasIndexes = false) =>
      dynamodb.Table.fromTableAttributes(this, logicalId, {
        tableArn: source.tableArn,
        encryptionKey: dataKey,
        grantIndexPermissions: hasIndexes,
      });
    const campaignsTable = table("CampaignsTable", foundation.campaignsTable, true);
    const templatesTable = table("TemplatesTable", foundation.templatesTable);
    const recipientsTable = table("RecipientsTable", foundation.recipientsTable, true);
    const eventsTable = table("EventsTable", foundation.eventsTable, true);
    const auditTable = table("AuditTable", foundation.auditTable);
    const suppressionsTable = table("SuppressionsTable", foundation.suppressionsTable);
    const sourceBucket = s3.Bucket.fromBucketAttributes(this, "SourceBucket", {
      bucketArn: foundation.sourceBucket.bucketArn,
      encryptionKey: dataKey,
    });
    const reportsBucket = s3.Bucket.fromBucketAttributes(this, "ReportsBucket", {
      bucketArn: foundation.reportsBucket.bucketArn,
      encryptionKey: dataKey,
    });
    const queue = (logicalId: string, source: sqs.IQueue) => sqs.Queue.fromQueueAttributes(this, logicalId, {
      queueArn: source.queueArn,
      queueUrl: source.queueUrl,
      keyArn: dataKey.keyArn,
    });
    const importQueue = queue("ImportQueue", foundation.importQueue.main);
    const sendQueue = queue("SendQueue", foundation.sendQueue.main);
    const eventQueue = queue("SesEventQueue", foundation.eventQueue.main);
    const unsubscribeSecret = secretsmanager.Secret.fromSecretAttributes(this, "UnsubscribeSecret", {
      secretCompleteArn: foundation.unsubscribeSecret.secretArn,
      encryptionKey: dataKey,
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
    const webUrl = `https://${distribution.distributionDomainName}`;

    const userPool = new cognito.UserPool(this, "AdminUserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      standardAttributes: { email: { required: true, mutable: false } },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      passwordPolicy: {
        minLength: 14,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: true,
      },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const userPoolClient = userPool.addClient("WebClient", {
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [webUrl],
        logoutUrls: [webUrl],
      },
      preventUserExistenceErrors: true,
    });
    const userPoolDomain = userPool.addDomain("HostedUiDomain", {
      cognitoDomain: { domainPrefix: config.hostedUiPrefix },
    });

    const commonEnvironment = {
      STAGE: config.stage,
      CAMPAIGNS_TABLE: campaignsTable.tableName,
      TEMPLATES_TABLE: templatesTable.tableName,
      RECIPIENTS_TABLE: recipientsTable.tableName,
      EVENTS_TABLE: eventsTable.tableName,
      AUDIT_TABLE: auditTable.tableName,
      SUPPRESSIONS_TABLE: suppressionsTable.tableName,
      SOURCE_BUCKET: sourceBucket.bucketName,
      REPORTS_BUCKET: reportsBucket.bucketName,
      IMPORT_QUEUE_URL: importQueue.queueUrl,
      SEND_QUEUE_URL: sendQueue.queueUrl,
      SES_CONFIGURATION_SET: emailIdentity.configurationSetName,
      SES_SENDER_IDENTITY: emailIdentity.senderDomain,
      UNSUBSCRIBE_SECRET_ARN: unsubscribeSecret.secretArn,
      RETENTION_DAYS: "365",
      ALLOWED_TEST_RECIPIENTS: config.allowedTestRecipients,
    };

    const functionFrom = (
      logicalId: string,
      entry: string,
      overrides: Partial<ConstructorParameters<typeof NodejsFunction>[2]> = {},
    ) => {
      const logGroup = new logs.LogGroup(this, `${logicalId}LogGroup`, {
        retention: logs.RetentionDays.ONE_YEAR,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      });
      return new NodejsFunction(this, logicalId, {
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

    const adminFunction = functionFrom("AdminFunction", "admin-api.ts", {
      memorySize: 1024,
      timeout: cdk.Duration.seconds(60),
    });
    const unsubscribeFunction = functionFrom("UnsubscribeFunction", "unsubscribe-handler.ts");
    const importFunction = functionFrom("ImportFunction", "import-worker.ts", {
      memorySize: 4096,
      timeout: cdk.Duration.minutes(15),
    });
    const sendFunction = functionFrom("SendFunction", "send-worker.ts", {
      memorySize: 1024,
      timeout: cdk.Duration.minutes(2),
      reservedConcurrentExecutions: 20,
    });
    const eventFunction = functionFrom("EventFunction", "event-worker.ts", {
      memorySize: 1024,
      timeout: cdk.Duration.minutes(1),
    });
    const reportFunction = functionFrom("ReportFunction", "report-worker.ts", {
      memorySize: 4096,
      timeout: cdk.Duration.minutes(15),
    });
    const dispatcherFunction = functionFrom("DispatcherFunction", "dispatcher.ts", {
      memorySize: 512,
      timeout: cdk.Duration.minutes(1),
    });

    importFunction.addEventSource(new lambdaEventSources.SqsEventSource(importQueue, { batchSize: 1 }));
    sendFunction.addEventSource(new lambdaEventSources.SqsEventSource(sendQueue, {
      batchSize: 10,
      reportBatchItemFailures: true,
      maxConcurrency: 20,
    }));
    eventFunction.addEventSource(new lambdaEventSources.SqsEventSource(eventQueue, {
      batchSize: 10,
      reportBatchItemFailures: true,
    }));
    new events.Rule(this, "DispatcherSchedule", {
      schedule: events.Schedule.rate(cdk.Duration.minutes(1)),
      targets: [new eventTargets.LambdaFunction(dispatcherFunction)],
    });

    const schedulerRole = new iam.Role(this, "ReportSchedulerRole", {
      assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
    });
    reportFunction.grantInvoke(schedulerRole);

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
    importQueue.grantSendMessages(adminFunction);
    sendQueue.grantSendMessages(dispatcherFunction);
    unsubscribeSecret.grantRead(sendFunction);
    unsubscribeSecret.grantRead(unsubscribeFunction);

    adminFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ["ses:GetAccount", "ses:GetEmailIdentity", "ses:SendEmail"],
      resources: ["*"],
    }));
    sendFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: ["*"] }));
    dispatcherFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:GetAccount"], resources: ["*"] }));
    for (const fn of [adminFunction, sendFunction, eventFunction]) {
      fn.addEnvironment("REPORT_FUNCTION_ARN", reportFunction.functionArn);
      fn.addEnvironment("SCHEDULER_ROLE_ARN", schedulerRole.roleArn);
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["scheduler:CreateSchedule"], resources: ["*"] }));
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["iam:PassRole"], resources: [schedulerRole.roleArn] }));
    }

    const api = new apigateway.RestApi(this, "AdminApi", {
      deployOptions: {
        stageName: "prod",
        metricsEnabled: true,
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        dataTraceEnabled: false,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: [webUrl],
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: ["authorization", "content-type"],
      },
    });
    const health = api.root.addResource("health");
    health.addMethod("GET", new apigateway.MockIntegration({
      integrationResponses: [{
        statusCode: "200",
        responseTemplates: { "application/json": JSON.stringify({ status: "ok" }) },
      }],
      passthroughBehavior: apigateway.PassthroughBehavior.NEVER,
      requestTemplates: { "application/json": "{\"statusCode\": 200}" },
    }), {
      authorizationType: apigateway.AuthorizationType.NONE,
      methodResponses: [{ statusCode: "200" }],
    });
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, "ApiAuthorizer", {
      cognitoUserPools: [userPool],
    });
    const publicUnsubscribe = api.root.addResource("u").addResource("{token}");
    const unsubscribeIntegration = new apigateway.LambdaIntegration(unsubscribeFunction);
    publicUnsubscribe.addMethod("GET", unsubscribeIntegration, { authorizationType: apigateway.AuthorizationType.NONE });
    publicUnsubscribe.addMethod("POST", unsubscribeIntegration, { authorizationType: apigateway.AuthorizationType.NONE });
    api.root.addProxy({
      defaultIntegration: new apigateway.LambdaIntegration(adminFunction),
      anyMethod: true,
      defaultMethodOptions: { authorizationType: apigateway.AuthorizationType.COGNITO, authorizer },
    });
    sendFunction.addEnvironment("UNSUBSCRIBE_BASE_URL", api.url.replace(/\/$/, ""));

    const webAcl = new wafv2.CfnWebACL(this, "ApiWebAcl", {
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: "SanLorenzoApi",
        sampledRequestsEnabled: true,
      },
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

    new cr.AwsCustomResource(this, "SourceBucketCors", {
      installLatestAwsSdk: false,
      onCreate: {
        service: "S3",
        action: "putBucketCors",
        parameters: {
          Bucket: sourceBucket.bucketName,
          CORSConfiguration: {
            CORSRules: [{
              AllowedHeaders: ["*"],
              AllowedMethods: ["PUT"],
              AllowedOrigins: [webUrl],
              MaxAgeSeconds: 900,
            }],
          },
        },
        physicalResourceId: cr.PhysicalResourceId.of("san-lorenzo-source-cors"),
      },
      onUpdate: {
        service: "S3",
        action: "putBucketCors",
        parameters: {
          Bucket: sourceBucket.bucketName,
          CORSConfiguration: {
            CORSRules: [{
              AllowedHeaders: ["*"],
              AllowedMethods: ["PUT"],
              AllowedOrigins: [webUrl],
              MaxAgeSeconds: 900,
            }],
          },
        },
        physicalResourceId: cr.PhysicalResourceId.of("san-lorenzo-source-cors"),
      },
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: [sourceBucket.bucketArn] }),
    });

    const runtimeConfig = `window.__SL_NOTIFICATIONS_CONFIG__ = ${JSON.stringify({
      apiUrl: api.url.replace(/\/$/, ""),
      authMode: "cognito",
      cognitoAuthority: `https://cognito-idp.${DEPLOY_REGION}.amazonaws.com/${userPool.userPoolId}`,
      cognitoClientId: userPoolClient.userPoolClientId,
      redirectUri: webUrl,
    })};`;
    new s3deploy.BucketDeployment(this, "WebDeployment", {
      sources: [
        s3deploy.Source.asset(path.join(root, "apps/web/dist")),
        s3deploy.Source.data("runtime-config.js", runtimeConfig),
      ],
      destinationBucket: webBucket,
      distribution,
      distributionPaths: ["/*"],
      prune: true,
    });

    new cdk.CfnOutput(this, "ApiUrl", { value: api.url });
    new cdk.CfnOutput(this, "HealthUrl", { value: `${api.url}health` });
    new cdk.CfnOutput(this, "WebUrl", { value: webUrl });
    new cdk.CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new cdk.CfnOutput(this, "UserPoolClientId", { value: userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, "HostedUiUrl", { value: userPoolDomain.baseUrl() });
    new cdk.CfnOutput(this, "WebBucketName", { value: webBucket.bucketName });
    new cdk.CfnOutput(this, "DistributionId", { value: distribution.distributionId });
  }
}
