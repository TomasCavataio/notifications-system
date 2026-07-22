export interface AppConfig {
  region: string;
  stage: string;
  campaignsTable: string;
  templatesTable: string;
  recipientsTable: string;
  eventsTable: string;
  auditTable: string;
  suppressionsTable: string;
  sourceBucket: string;
  reportsBucket: string;
  importQueueUrl: string;
  sendQueueUrl: string;
  configurationSetName: string;
  senderIdentity?: string;
  unsubscribeSecretArn: string;
  unsubscribeBaseUrl: string;
  reportFunctionArn?: string;
  schedulerRoleArn?: string;
  allowedTestRecipients: string[];
  retentionDays: number;
}

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno obligatoria ${name}`);
  return value;
};

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  cached ??= {
    region: process.env.AWS_REGION ?? "sa-east-1",
    stage: process.env.STAGE ?? "dev",
    campaignsTable: required("CAMPAIGNS_TABLE"),
    templatesTable: required("TEMPLATES_TABLE"),
    recipientsTable: required("RECIPIENTS_TABLE"),
    eventsTable: required("EVENTS_TABLE"),
    auditTable: required("AUDIT_TABLE"),
    suppressionsTable: required("SUPPRESSIONS_TABLE"),
    sourceBucket: required("SOURCE_BUCKET"),
    reportsBucket: required("REPORTS_BUCKET"),
    importQueueUrl: required("IMPORT_QUEUE_URL"),
    sendQueueUrl: required("SEND_QUEUE_URL"),
    configurationSetName: required("SES_CONFIGURATION_SET"),
    senderIdentity: process.env.SES_SENDER_IDENTITY,
    unsubscribeSecretArn: required("UNSUBSCRIBE_SECRET_ARN"),
    // Only the admin, send and public-unsubscribe Lambdas need this value. Keeping
    // it optional here lets workers share the same strict configuration loader
    // without granting them knowledge of the public endpoint.
    unsubscribeBaseUrl: (process.env.UNSUBSCRIBE_BASE_URL ?? "").replace(/\/$/, ""),
    reportFunctionArn: process.env.REPORT_FUNCTION_ARN,
    schedulerRoleArn: process.env.SCHEDULER_ROLE_ARN,
    allowedTestRecipients: (process.env.ALLOWED_TEST_RECIPIENTS ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
    retentionDays: Number(process.env.RETENTION_DAYS ?? "365"),
  };
  return cached;
}

export const expiryEpoch = (from = new Date(), extraDays = 0): number => {
  const { retentionDays } = getConfig();
  return Math.floor(from.getTime() / 1000) + (retentionDays + extraDays) * 86_400;
};

export function resetConfigForTests(): void {
  cached = undefined;
}
