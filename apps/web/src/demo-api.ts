import type { AuditEntry, Campaign, TemplateVersion } from "@sl-notify/domain";

const campaignId = "b4efe165-209d-4d82-9987-ef408e14ea0d";
const templateId = "84e112ab-f0f7-4adb-a832-534dbde35ab0";
const now = "2026-07-22T11:30:00.000Z";

const campaign: Campaign = {
  id: campaignId,
  name: "Notificaciones de infracciones · Julio 2026",
  state: "SEND_COMPLETE",
  createdAt: "2026-07-18T09:00:00.000Z",
  updatedAt: now,
  createdBy: "operaciones@proveedor.example",
  sourceFilename: "infracciones-julio-2026.xlsx",
  sourceHash: "a3d0f9766806a09655284c94da10ca3cb644b274d71c255bd4de12fad72f5c31",
  sourceHeaders: ["ID_Unico", "Email", "Nombre", "Dominio_Patente", "URL_Acta_Personalizada"],
  sampleRows: [
    { ID_Unico: "SL-000101", Email: "ana@example.com", Nombre: "Ana", Dominio_Patente: "AA123BB", URL_Acta_Personalizada: "https://portal.example.org/acta/101" },
    { ID_Unico: "SL-000102", Email: "juan@example.com", Nombre: "Juan", Dominio_Patente: "AC456DE", URL_Acta_Personalizada: "https://portal.example.org/acta/102" },
  ],
  mapping: {
    recordIdColumn: "ID_Unico",
    emailColumn: "Email",
    secureUrlColumn: "URL_Acta_Personalizada",
    ignoredColumns: ["Ruta_Adjunto_PDF"],
  },
  templateId,
  templateVersion: 2,
  senderEmail: "avisos@sanlorenzo.example",
  replyToEmail: "consultas@sanlorenzo.example",
  allowedLinkHosts: ["portal.example.org"],
  invalidRowsAcknowledged: true,
  dataResidencyAcceptanceReference: "Acta municipal DEMO-2026-07",
  approval: { approvedBy: "Responsable municipal (demo)", approvedAt: "2026-07-21T10:15:00.000Z", reference: "Aprobación DEMO-184" },
  canaryTarget: 250,
  canaryProcessed: 250,
  fullTarget: 54_482,
  fullProcessed: 54_482,
  sendCompletedAt: "2026-07-21T14:42:00.000Z",
  metrics: {
    sourceRows: 54_817,
    eligible: 54_732,
    invalid: 0,
    excluded: 85,
    accepted: 54_705,
    notSent: 112,
    delivered: 53_984,
    delayed: 103,
    permanentBounces: 318,
    transientBounces: 166,
    undeterminedBounces: 12,
    complaints: 9,
    uniqueOpens: 31_428,
    totalOpens: 48_902,
    uniqueClicks: 18_307,
    totalClicks: 22_611,
    unsubscribed: 27,
  },
  validationSummary: {
    sourceRows: 54_817,
    eligible: 54_732,
    invalid: 0,
    excluded: 85,
    duplicateEmails: 1_204,
    invalidDomains: [],
    warnings: ["1.204 direcciones reciben más de una notificación."],
  },
  reports: {},
  expiresAt: 1_805_820_000,
};

const template: TemplateVersion = {
  id: templateId,
  version: 2,
  name: "Notificación municipal",
  subject: "Aviso de la Municipalidad de San Lorenzo · {{Dominio_Patente}}",
  preheader: "Información importante sobre su vehículo",
  html: '<div><p>Hola {{Nombre}},</p><p>Existe una notificación para el dominio <strong>{{Dominio_Patente}}</strong>.</p><p><a href="{{secure_url}}">Consultar detalle</a></p><p><a href="{{unsubscribe_url}}">Cancelar avisos</a></p></div>',
  text: "Hola {{Nombre}}. Consultar: {{secure_url}}. Cancelar: {{unsubscribe_url}}",
  variables: ["Dominio_Patente", "Nombre", "secure_url", "unsubscribe_url"],
  createdAt: "2026-07-20T12:00:00.000Z",
  createdBy: "operaciones@proveedor.example",
  immutable: true,
};

const audit: AuditEntry[] = [
  { campaignId, sortKey: `${now}#3`, action: "SENDING_COMPLETED", actor: "system", at: now, details: {}, expiresAt: campaign.expiresAt },
  { campaignId, sortKey: "2026-07-21T10:15:00.000Z#2", action: "MUNICIPAL_APPROVAL_RECORDED", actor: "operaciones@proveedor.example", at: "2026-07-21T10:15:00.000Z", details: {}, expiresAt: campaign.expiresAt },
  { campaignId, sortKey: "2026-07-21T09:20:00.000Z#1", action: "CANARY_COMPLETED", actor: "system", at: "2026-07-21T09:20:00.000Z", details: {}, expiresAt: campaign.expiresAt },
];

const preview = {
  rowId: "0000101",
  intendedRecipient: "ana@example.com",
  subject: "Aviso de la Municipalidad de San Lorenzo · AA123BB",
  preheader: "Información importante sobre su vehículo",
  html: '<div style="font-family:Arial,sans-serif;color:#172033"><p>Hola Ana,</p><p>Existe una notificación para el dominio <strong>AA123BB</strong>.</p><p><a href="https://portal.example.org/acta/101">Consultar detalle</a></p><hr><p style="font-size:12px">Cancelar avisos de esta campaña.</p></div>',
  text: "Hola Ana. Consultar: https://portal.example.org/acta/101",
};

export async function demoRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  await new Promise((resolve) => window.setTimeout(resolve, 120));
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" && path === "/campaigns") return { items: [campaign] } as T;
  if (method === "GET" && path === "/templates") return { items: [template] } as T;
  if (method === "GET" && path === `/campaigns/${campaignId}`) return campaign as T;
  if (method === "GET" && path.startsWith(`/campaigns/${campaignId}/preview`)) return preview as T;
  if (method === "GET" && path === `/campaigns/${campaignId}/reports`) {
    return {
      items: [
        { cutoff: "24h", generatedAt: "2026-07-22T14:42:00.000Z", pdfUrl: "#demo", xlsxUrl: "#demo", expiresInSeconds: 900 },
      ],
    } as T;
  }
  if (method === "GET" && path === `/campaigns/${campaignId}/audit`) return { items: audit } as T;
  if (method === "GET" && path.startsWith(`/campaigns/${campaignId}/recipients`)) return { items: [] } as T;
  throw new Error("Esta acción no está disponible en el modo de demostración.");
}
