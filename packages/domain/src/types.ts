import { z } from "zod";

export const campaignStates = [
  "DRAFT",
  "VALIDATING",
  "READY",
  "INTERNAL_TESTED",
  "CANARY_RUNNING",
  "AWAITING_APPROVAL",
  "RUNNING",
  "PAUSED",
  "SEND_COMPLETE",
  "CLOSED",
  "FAILED",
] as const;

export const recipientStates = [
  "INVALID",
  "EXCLUDED",
  "PENDING",
  "SENDING",
  "ACCEPTED",
  "DELIVERED",
  "DELAYED",
  "BOUNCED",
  "COMPLAINT",
  "UNSUBSCRIBED",
  "UNKNOWN",
  "NOT_SENT",
] as const;

export const CampaignStateSchema = z.enum(campaignStates);
export const RecipientStateSchema = z.enum(recipientStates);
export type CampaignState = z.infer<typeof CampaignStateSchema>;
export type RecipientState = z.infer<typeof RecipientStateSchema>;
export type SendPhase = "CANARY" | "FULL";
export type ReportCutoff = "24h" | "72h" | "7d";

export const ColumnMappingSchema = z.object({
  recordIdColumn: z.string().min(1),
  emailColumn: z.string().min(1),
  secureUrlColumn: z.string().min(1).optional(),
  ignoredColumns: z.array(z.string()).default([]),
});
export type ColumnMapping = z.infer<typeof ColumnMappingSchema>;

export const TemplateInputSchema = z.object({
  name: z.string().min(2).max(120),
  subject: z.string().min(1).max(998),
  preheader: z.string().max(240).default(""),
  html: z.string().min(1).max(500_000),
  text: z.string().min(1).max(500_000),
});
export type TemplateInput = z.infer<typeof TemplateInputSchema>;

export interface TemplateVersion extends TemplateInput {
  id: string;
  version: number;
  variables: string[];
  createdAt: string;
  createdBy: string;
  immutable: true;
}

export interface CampaignMetrics {
  sourceRows: number;
  eligible: number;
  invalid: number;
  excluded: number;
  accepted: number;
  notSent: number;
  delivered: number;
  delayed: number;
  permanentBounces: number;
  transientBounces: number;
  undeterminedBounces: number;
  complaints: number;
  uniqueOpens: number;
  totalOpens: number;
  uniqueClicks: number;
  totalClicks: number;
  unsubscribed: number;
}

export const emptyMetrics = (): CampaignMetrics => ({
  sourceRows: 0,
  eligible: 0,
  invalid: 0,
  excluded: 0,
  accepted: 0,
  notSent: 0,
  delivered: 0,
  delayed: 0,
  permanentBounces: 0,
  transientBounces: 0,
  undeterminedBounces: 0,
  complaints: 0,
  uniqueOpens: 0,
  totalOpens: 0,
  uniqueClicks: 0,
  totalClicks: 0,
  unsubscribed: 0,
});

export interface CampaignApproval {
  approvedBy: string;
  approvedAt: string;
  reference: string;
}

export interface ReputationWarning {
  at: string;
  reasons: string[];
}

export interface Campaign {
  id: string;
  name: string;
  state: CampaignState;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  sourceKey?: string;
  sourceFilename?: string;
  sourceHash?: string;
  sourceHeaders?: string[];
  sampleRows?: Record<string, unknown>[];
  mapping?: ColumnMapping;
  templateId?: string;
  templateVersion?: number;
  senderEmail?: string;
  replyToEmail?: string;
  allowedLinkHosts: string[];
  invalidRowsAcknowledged: boolean;
  dataResidencyAcceptanceReference?: string;
  approval?: CampaignApproval;
  reputationWarning?: ReputationWarning;
  pausedFrom?: "CANARY_RUNNING" | "RUNNING";
  pauseReason?: string;
  canaryTarget: number;
  canaryProcessed: number;
  fullTarget: number;
  fullProcessed: number;
  sendCompletedAt?: string;
  metrics: CampaignMetrics;
  validationSummary?: ValidationSummary;
  reports?: Partial<Record<ReportCutoff, ReportArtifact>>;
  expiresAt: number;
}

export interface ReportArtifact {
  generatedAt: string;
  cutoff: ReportCutoff;
  pdfKey: string;
  xlsxKey: string;
  pdfSha256: string;
  xlsxSha256: string;
}

export interface Recipient {
  campaignId: string;
  rowId: string;
  rowNumber: number;
  recordId: string;
  email: string;
  emailHash: string;
  campaignEmailKey: string;
  status: RecipientState;
  sendPhase: SendPhase;
  dispatchKey?: string;
  variables: Record<string, string | number | boolean | null>;
  validationErrors: string[];
  validationWarnings: string[];
  fingerprint: string;
  sendAttemptId?: string;
  sesMessageId?: string;
  acceptedAt?: string;
  deliveredAt?: string;
  delayedAt?: string;
  bouncedAt?: string;
  complainedAt?: string;
  failedAt?: string;
  firstOpenedAt?: string;
  firstClickedAt?: string;
  openCount?: number;
  clickCount?: number;
  bounceType?: "PERMANENT" | "TRANSIENT" | "UNDETERMINED";
  bounceSubType?: string;
  diagnosticCode?: string;
  notSentReason?: string;
  updatedAt: string;
  expiresAt: number;
}

export interface ValidationSummary {
  sourceRows: number;
  eligible: number;
  invalid: number;
  excluded: number;
  duplicateEmails: number;
  invalidDomains: string[];
  warnings: string[];
}

export interface AuditEntry {
  campaignId: string;
  sortKey: string;
  action: string;
  actor: string;
  at: string;
  details: Record<string, unknown>;
  expiresAt: number;
}

export type SesEventType =
  | "SEND"
  | "DELIVERY"
  | "DELIVERY_DELAY"
  | "BOUNCE"
  | "COMPLAINT"
  | "REJECT"
  | "RENDERING_FAILURE"
  | "OPEN"
  | "CLICK";

export interface DomainReport {
  domain: string;
  accepted: number;
  delivered: number;
  permanentBounces: number;
  transientBounces: number;
  complaints: number;
}

export interface LinkReport {
  url: string;
  uniqueClicks: number;
  totalClicks: number;
}
