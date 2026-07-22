import { createHash } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Handler } from "aws-lambda";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import {
  assertTransition,
  calculateRates,
  emailDomain,
  type Campaign,
  type DomainReport,
  type LinkReport,
  type Recipient,
  type ReportCutoff,
} from "@sl-notify/domain";
import { dynamo, s3 } from "./aws.js";
import { audit } from "./audit.js";
import { getConfig } from "./config.js";
import { allRecipients, getCampaign, putCampaign } from "./repository.js";

interface ReportEvent {
  campaignId: string;
  cutoff: ReportCutoff;
  scheduledFor?: string;
}

interface StoredEvent {
  eventId: string;
  campaignId: string;
  eventType: string;
  occurredAt: string;
  recipientRowId: string;
  link?: string;
}

const hash = (value: Buffer): string => createHash("sha256").update(value).digest("hex");
const percent = (value: number): string => `${(value * 100).toFixed(2).replace(".", ",")} %`;

async function campaignEvents(campaignId: string, until: string): Promise<StoredEvent[]> {
  const items: StoredEvent[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const result = await dynamo.send(
      new QueryCommand({
        TableName: getConfig().eventsTable,
        IndexName: "ByCampaign",
        KeyConditionExpression: "campaignId = :campaignId AND occurredAt <= :until",
        ExpressionAttributeValues: { ":campaignId": campaignId, ":until": until },
        ExclusiveStartKey: cursor,
        Limit: 1_000,
      }),
    );
    items.push(...((result.Items as StoredEvent[] | undefined) ?? []));
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return items;
}

function domainReports(recipients: Recipient[]): DomainReport[] {
  const reports = new Map<string, DomainReport>();
  for (const recipient of recipients) {
    if (!recipient.email.includes("@")) continue;
    const domain = emailDomain(recipient.email);
    const report = reports.get(domain) ?? { domain, accepted: 0, delivered: 0, permanentBounces: 0, transientBounces: 0, complaints: 0 };
    if (recipient.acceptedAt) report.accepted += 1;
    if (recipient.deliveredAt) report.delivered += 1;
    if (recipient.bounceType === "PERMANENT") report.permanentBounces += 1;
    if (recipient.bounceType === "TRANSIENT") report.transientBounces += 1;
    if (recipient.complainedAt) report.complaints += 1;
    reports.set(domain, report);
  }
  return [...reports.values()].sort((a, b) => b.accepted - a.accepted);
}

function linkReports(events: StoredEvent[]): LinkReport[] {
  const map = new Map<string, { rows: Set<string>; total: number }>();
  for (const event of events.filter((item) => item.eventType === "CLICK" && item.link)) {
    const current = map.get(event.link!) ?? { rows: new Set<string>(), total: 0 };
    current.rows.add(event.recipientRowId);
    current.total += 1;
    map.set(event.link!, current);
  }
  return [...map.entries()]
    .map(([url, value]) => ({ url, uniqueClicks: value.rows.size, totalClicks: value.total }))
    .sort((a, b) => b.totalClicks - a.totalClicks);
}

function recommendations(campaign: Campaign): string[] {
  const rates = calculateRates(campaign.metrics);
  const values: string[] = [];
  if (rates.permanentBounceRate >= 0.02) values.push("Depurar direcciones con rebote permanente antes de una campaña futura.");
  if (rates.complaintRate >= 0.0005) values.push("Revisar remitente, texto y frecuencia por el nivel observado de quejas.");
  if (rates.uniqueClickRate < 0.05) values.push("Revisar claridad y visibilidad del enlace principal.");
  if (values.length === 0) values.push("Mantener la higiene de lista y la autenticación del dominio en futuras campañas.");
  return values;
}

function isNonexistentMailbox(recipient: Recipient): boolean {
  return recipient.bounceType === "PERMANENT"
    && /(?:mailbox|user|recipient|address).*(?:does not exist|not exist|unknown|invalid|not found|no such)|(?:unknown user|no such user)/i
      .test(recipient.diagnosticCode ?? "");
}

function pdfBuffer(campaign: Campaign, cutoff: ReportCutoff, domains: DomainReport[], events: StoredEvent[], recipients: Recipient[] = []): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `Informe ${cutoff} - ${campaign.name}` } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const rates = calculateRates(campaign.metrics);
    doc.fillColor("#153057").font("Helvetica-Bold").fontSize(20).text("Informe de campaña de notificaciones");
    doc.moveDown(0.4).font("Helvetica").fontSize(11).fillColor("#334155").text(`${campaign.name} · Corte ${cutoff}`);
    doc.text(`Generado: ${new Intl.DateTimeFormat("es-AR", { dateStyle: "long", timeStyle: "short", timeZone: "America/Argentina/Cordoba" }).format(new Date())}`);
    doc.moveDown().font("Helvetica-Bold").fontSize(14).fillColor("#153057").text("Resumen");
    const summary: Array<[string, string]> = [
      ["Filas fuente", campaign.metrics.sourceRows.toLocaleString("es-AR")],
      ["Elegibles", campaign.metrics.eligible.toLocaleString("es-AR")],
      ["Aceptados por SES", campaign.metrics.accepted.toLocaleString("es-AR")],
      ["Entregados al servidor", campaign.metrics.delivered.toLocaleString("es-AR")],
      ["No enviados", campaign.metrics.notSent.toLocaleString("es-AR")],
      ["Entrega", percent(rates.deliveryRate)],
      ["Rebote permanente", percent(rates.permanentBounceRate)],
      ["Buzones inexistentes confirmados", recipients.filter(isNonexistentMailbox).length.toLocaleString("es-AR")],
      ["Apertura única estimada", percent(rates.uniqueOpenRate)],
      ["Clic único estimado", percent(rates.uniqueClickRate)],
      ["Quejas reportadas", campaign.metrics.complaints.toLocaleString("es-AR")],
    ];
    for (const [label, value] of summary) {
      const y = doc.y;
      doc.font("Helvetica").fillColor("#475569").text(label, 48, y, { width: 300 });
      doc.font("Helvetica-Bold").fillColor("#0f172a").text(value, 360, y, { width: 160, align: "right" });
      doc.moveDown(0.3);
    }
    doc.addPage().font("Helvetica-Bold").fontSize(14).fillColor("#153057").text("Embudo de estados");
    const funnel: Array<[string, number]> = [
      ["Fuente", campaign.metrics.sourceRows],
      ["Elegibles", campaign.metrics.eligible],
      ["Aceptados SES", campaign.metrics.accepted],
      ["Entregados", campaign.metrics.delivered],
      ["Apertura única estimada", campaign.metrics.uniqueOpens],
      ["Clic único estimado", campaign.metrics.uniqueClicks],
    ];
    const funnelMax = Math.max(1, campaign.metrics.sourceRows);
    for (const [label, count] of funnel) {
      const y = doc.y;
      doc.font("Helvetica").fontSize(9).fillColor("#475569").text(label, 48, y, { width: 140 });
      doc.rect(192, y, Math.max(2, (count / funnelMax) * 280), 10).fill("#2563eb");
      doc.fillColor("#0f172a").text(count.toLocaleString("es-AR"), 480, y, { width: 48, align: "right" });
      doc.y = y + 18;
    }
    doc.moveDown().font("Helvetica-Bold").fontSize(14).fillColor("#153057").text("Dominios principales");
    domains.slice(0, 10).forEach((item) => {
      doc.font("Helvetica").fontSize(9).fillColor("#334155").text(
        `${item.domain}: ${item.delivered}/${item.accepted} entregados · ${item.permanentBounces} rebotes permanentes`,
      );
    });
    const eventsByHour = new Map<string, Record<string, number>>();
    for (const event of events) {
      const hour = event.occurredAt.slice(0, 13);
      const counts = eventsByHour.get(hour) ?? {};
      counts[event.eventType] = (counts[event.eventType] ?? 0) + 1;
      eventsByHour.set(hour, counts);
    }
    if (eventsByHour.size > 0) {
      doc.addPage().font("Helvetica-Bold").fontSize(14).fillColor("#153057").text("Evolución por hora");
      doc.font("Helvetica").fontSize(8).fillColor("#64748b").text("Últimas 24 horas con actividad: entregas, rebotes, aperturas y clics.");
      const top = [...eventsByHour.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-24);
      const max = Math.max(...top.map(([, counts]) => Object.values(counts).reduce((sum, count) => sum + count, 0)), 1);
      for (const [hour, counts] of top) {
        const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
        const y = doc.y;
        doc.font("Helvetica").fontSize(8).fillColor("#475569").text(hour.replace("T", " "), 48, y, { width: 100 });
        doc.rect(155, y, Math.max(2, (total / max) * 210), 8).fill("#2563eb");
        doc.fillColor("#0f172a").text(
          `E ${counts.DELIVERY ?? 0} · R ${counts.BOUNCE ?? 0} · A ${counts.OPEN ?? 0} · C ${counts.CLICK ?? 0}`,
          373,
          y - 1,
          { width: 155, align: "right" },
        );
        doc.y = y + 16;
      }
    }
    doc.moveDown().font("Helvetica-Bold").fontSize(14).fillColor("#153057").text("Recomendaciones");
    recommendations(campaign).forEach((item) => doc.font("Helvetica").fontSize(10).fillColor("#334155").text(`• ${item}`));
    doc.moveDown().font("Helvetica-Oblique").fontSize(8).fillColor("#64748b").text(
      "Entrega significa aceptación por el servidor receptor. Una apertura no equivale a lectura y puede verse afectada por privacidad, caché o bloqueo de imágenes. Las quejas son reportes recibidos; no representan un conteo de mensajes ubicados en spam.",
    );
    doc.end();
  });
}

async function xlsxBuffer(campaign: Campaign, cutoff: ReportCutoff, recipients: Recipient[], domains: DomainReport[], links: LinkReport[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "San Lorenzo Notificaciones";
  workbook.created = new Date();
  const summary = workbook.addWorksheet("Resumen", { views: [{ state: "frozen", ySplit: 1 }] });
  summary.columns = [{ width: 34 }, { width: 24 }];
  summary.addRows([
    ["Métrica", `Corte ${cutoff}`],
    ["Filas fuente", campaign.metrics.sourceRows],
    ["Elegibles", campaign.metrics.eligible],
    ["Inválidos", campaign.metrics.invalid],
    ["Excluidos", campaign.metrics.excluded],
    ["Aceptados por SES", campaign.metrics.accepted],
    ["Entregados", campaign.metrics.delivered],
    ["No enviados", campaign.metrics.notSent],
    ["Rebotes permanentes", campaign.metrics.permanentBounces],
    ["Rebotes transitorios", campaign.metrics.transientBounces],
    ["Quejas", campaign.metrics.complaints],
    ["Aperturas únicas estimadas", campaign.metrics.uniqueOpens],
    ["Aperturas totales", campaign.metrics.totalOpens],
    ["Clics únicos estimados", campaign.metrics.uniqueClicks],
    ["Clics totales", campaign.metrics.totalClicks],
    ["Desuscripciones", campaign.metrics.unsubscribed],
  ]);
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF153057" } };
  const detail = workbook.addWorksheet("Detalle", { views: [{ state: "frozen", ySplit: 1 }] });
  detail.columns = [
    { header: "ID", key: "recordId", width: 22 },
    { header: "Email", key: "email", width: 34 },
    { header: "Estado", key: "status", width: 18 },
    { header: "Fila", key: "rowNumber", width: 10 },
    { header: "Aceptado", key: "acceptedAt", width: 24 },
    { header: "Entregado", key: "deliveredAt", width: 24 },
    { header: "Demorado", key: "delayedAt", width: 24 },
    { header: "Rebotado", key: "bouncedAt", width: 24 },
    { header: "Queja", key: "complainedAt", width: 24 },
    { header: "Primera apertura", key: "firstOpenedAt", width: 24 },
    { header: "Aperturas", key: "openCount", width: 12 },
    { header: "Primer clic", key: "firstClickedAt", width: 24 },
    { header: "Clics", key: "clickCount", width: 12 },
    { header: "Tipo rebote", key: "bounceType", width: 18 },
    { header: "Subtipo", key: "bounceSubType", width: 22 },
    { header: "Diagnóstico", key: "diagnosticCode", width: 55 },
    { header: "Motivo no enviado", key: "notSentReason", width: 40 },
  ];
  recipients.forEach((recipient) => detail.addRow(recipient));
  detail.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  detail.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF153057" } };
  detail.autoFilter = { from: "A1", to: "Q1" };
  const domainsSheet = workbook.addWorksheet("Dominios");
  domainsSheet.columns = [
    { header: "Dominio", key: "domain", width: 34 },
    { header: "Aceptados", key: "accepted", width: 14 },
    { header: "Entregados", key: "delivered", width: 14 },
    { header: "Rebotes permanentes", key: "permanentBounces", width: 22 },
    { header: "Rebotes transitorios", key: "transientBounces", width: 22 },
    { header: "Quejas", key: "complaints", width: 12 },
  ];
  domainsSheet.addRows(domains);
  const linksSheet = workbook.addWorksheet("Enlaces");
  linksSheet.columns = [
    { header: "URL", key: "url", width: 80 },
    { header: "Clics únicos", key: "uniqueClicks", width: 16 },
    { header: "Clics totales", key: "totalClicks", width: 16 },
  ];
  linksSheet.addRows(links);
  for (const sheet of [domainsSheet, linksSheet]) {
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF153057" } };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  }
  const data = await workbook.xlsx.writeBuffer();
  return Buffer.from(data);
}

export const handler: Handler<ReportEvent, void> = async (event) => {
  const campaign = await getCampaign(event.campaignId, true);
  if (!campaign.sendCompletedAt) throw new Error("La campaña no tiene fecha de finalización de envío.");
  const scheduledFor = event.scheduledFor ?? new Date().toISOString();
  const [recipients, events] = await Promise.all([allRecipients(campaign.id), campaignEvents(campaign.id, scheduledFor)]);
  const domains = domainReports(recipients);
  const links = linkReports(events);
  const [pdf, xlsx] = await Promise.all([
    pdfBuffer(campaign, event.cutoff, domains, events, recipients),
    xlsxBuffer(campaign, event.cutoff, recipients, domains, links),
  ]);
  const prefix = `campaigns/${campaign.id}/reports/${event.cutoff}`;
  const pdfKey = `${prefix}.pdf`;
  const xlsxKey = `${prefix}.xlsx`;
  await Promise.all([
    s3.send(new PutObjectCommand({ Bucket: getConfig().reportsBucket, Key: pdfKey, Body: pdf, ContentType: "application/pdf" })),
    s3.send(
      new PutObjectCommand({
        Bucket: getConfig().reportsBucket,
        Key: xlsxKey,
        Body: xlsx,
        ContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    ),
  ]);
  campaign.reports = {
    ...campaign.reports,
    [event.cutoff]: {
      generatedAt: new Date().toISOString(),
      cutoff: event.cutoff,
      pdfKey,
      xlsxKey,
      pdfSha256: hash(pdf),
      xlsxSha256: hash(xlsx),
    },
  };
  if (event.cutoff === "7d" && campaign.state === "SEND_COMPLETE") {
    assertTransition(campaign.state, "CLOSED");
    campaign.state = "CLOSED";
  }
  campaign.updatedAt = new Date().toISOString();
  await putCampaign(campaign);
  await audit(campaign.id, "REPORT_GENERATED", "report-scheduler", { cutoff: event.cutoff, pdfKey, xlsxKey });
};

export { domainReports, isNonexistentMailbox, linkReports, pdfBuffer, recommendations, xlsxBuffer };
