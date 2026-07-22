import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import type { AuditEntry, Campaign, Recipient, ReportArtifact } from "@sl-notify/domain";
import { useApi } from "../api";
import { Alert, Card, Metric, StateBadge } from "../components";
import { useAsync } from "../hooks";
import { TemplateEditor } from "./TemplateEditor";

interface Preview { rowId: string; intendedRecipient: string; subject: string; preheader: string; html: string; text: string }
interface ReportLink extends ReportArtifact { pdfUrl: string; xlsxUrl: string; expiresInSeconds: number }
type CampaignSection = "data" | "template" | "validation" | "send" | "results";

const campaignSections: Array<{ id: CampaignSection; label: string; description: string }> = [
  { id: "data", label: "Datos", description: "Archivo y mapeo" },
  { id: "template", label: "Plantilla", description: "Contenido del email" },
  { id: "validation", label: "Validación", description: "Calidad y vista previa" },
  { id: "send", label: "Envío", description: "Prueba, canario y liberación" },
  { id: "results", label: "Resultados", description: "Métricas y reportes" },
];

const activeStates = new Set(["VALIDATING", "CANARY_RUNNING", "RUNNING", "PAUSED", "SEND_COMPLETE"]);

export function CampaignDetailPage() {
  const { campaignId = "" } = useParams();
  const api = useApi();
  const campaignRemote = useAsync(() => api.request<Campaign>(`/campaigns/${campaignId}`), [api, campaignId], 5_000);
  const campaign = campaignRemote.data;
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [reports, setReports] = useState<ReportLink[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [selectedSection, setSelectedSection] = useState<CampaignSection>();

  const action = async (work: () => Promise<unknown>) => {
    setBusy(true); setActionError(undefined);
    try { await work(); await campaignRemote.reload(); }
    catch (error) { setActionError(error instanceof Error ? error.message : "La operación falló."); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!campaign) return;
    void Promise.all([
      api.request<{ items: ReportLink[] }>(`/campaigns/${campaign.id}/reports`).then((value) => setReports(value.items)),
      api.request<{ items: AuditEntry[] }>(`/campaigns/${campaign.id}/audit`).then((value) => setAudit(value.items)),
    ]).catch(() => undefined);
  }, [campaign?.updatedAt]);

  if (campaignRemote.loading && !campaign) return <div className="empty">Cargando campaña…</div>;
  if (campaignRemote.error || !campaign) return <Alert tone="danger">{campaignRemote.error?.message ?? "Campaña no encontrada."}</Alert>;

  const deliveryRate = campaign.metrics.accepted ? campaign.metrics.delivered / campaign.metrics.accepted : 0;
  const openRate = campaign.metrics.delivered ? campaign.metrics.uniqueOpens / campaign.metrics.delivered : 0;
  const activeSection = selectedSection ?? suggestedSection(campaign.state);
  const activeSectionIndex = campaignSections.findIndex((section) => section.id === activeSection);
  const activeSectionDetails = campaignSections[activeSectionIndex] ?? campaignSections[0]!;
  const nextSection = campaignSections[activeSectionIndex + 1];
  const moveToSection = (offset: number) => {
    const next = campaignSections[activeSectionIndex + offset];
    if (next) {
      setSelectedSection(next.id);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  return (
    <>
      <header className="page-header campaign-title">
        <div><Link className="back-link" to="/">← Campañas</Link><div className="title-line"><h1>{campaign.name}</h1><StateBadge state={campaign.state} /></div><p>ID {campaign.id}</p></div>
        <div className="button-row">
          {['CANARY_RUNNING', 'RUNNING'].includes(campaign.state) && <button className="danger" disabled={busy} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/pause`, { method: "POST", body: JSON.stringify({ reason: "Pausa manual desde el panel" }) }))}>Pausar</button>}
          {campaign.state === "PAUSED" && <button className="primary" disabled={busy} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/resume`, { method: "POST" }))}>Reanudar</button>}
        </div>
      </header>
      {actionError && <Alert tone="danger">{actionError}</Alert>}
      {activeStates.has(campaign.state) && <Alert tone="info">El panel se actualiza automáticamente cada cinco segundos.</Alert>}
      {campaign.reputationWarning && <Alert tone={campaign.state === "PAUSED" ? "danger" : "warning"}>Reputación: {campaign.reputationWarning.reasons.join(" · ")}. Revise la campaña antes de continuar.</Alert>}

      <CampaignStepNavigation campaign={campaign} reports={reports} active={activeSection} onSelect={setSelectedSection} />

      <section className="campaign-step-panel" role="tabpanel" id={`campaign-panel-${activeSection}`} aria-labelledby={`campaign-tab-${activeSection}`}>
        <div className="step-context">
          <div><span>Paso {activeSectionIndex + 1} de {campaignSections.length}</span><h2>{activeSectionDetails.label}</h2></div>
          <p>{activeSectionDetails.description}</p>
        </div>

        {activeSection === "data" && <SourceAndMapping campaign={campaign} busy={busy} action={action} reload={campaignRemote.reload} />}
        {activeSection === "template" && <TemplateEditor campaign={campaign} onConfigured={campaignRemote.reload} />}
        {activeSection === "validation" && <ValidationAndPreview campaign={campaign} busy={busy} action={action} preview={preview} setPreview={setPreview} />}
        {activeSection === "send" && <><Operations campaign={campaign} busy={busy} action={action} /><UnknownRecipients campaign={campaign} action={action} /></>}
        {activeSection === "results" && <ResultsPanel campaign={campaign} reports={reports} audit={audit} deliveryRate={deliveryRate} openRate={openRate} />}

        <nav className="step-footer" aria-label="Navegación entre pasos">
          <button disabled={activeSectionIndex === 0} onClick={() => moveToSection(-1)}>← Anterior</button>
          {nextSection
            ? <button className="primary" onClick={() => moveToSection(1)}>Siguiente: {nextSection.label} →</button>
            : <Link className="button primary" to="/">Volver a campañas</Link>}
        </nav>
      </section>
    </>
  );
}

function suggestedSection(state: Campaign["state"]): CampaignSection {
  if (["SEND_COMPLETE", "CLOSED"].includes(state)) return "results";
  if (["INTERNAL_TESTED", "CANARY_RUNNING", "AWAITING_APPROVAL", "RUNNING", "PAUSED"].includes(state)) return "send";
  if (["VALIDATING", "READY", "FAILED"].includes(state)) return "validation";
  return "data";
}

function CampaignStepNavigation({ campaign, reports, active, onSelect }: { campaign: Campaign; reports: ReportLink[]; active: CampaignSection; onSelect: (section: CampaignSection) => void }) {
  const dataReady = Boolean(campaign.sourceHash && campaign.mapping);
  const templateReady = Boolean(campaign.templateId);
  const validationReady = Boolean(campaign.validationSummary && campaign.metrics.invalid === 0);
  const sendFinished = ["SEND_COMPLETE", "CLOSED"].includes(campaign.state);
  const sendActive = ["INTERNAL_TESTED", "CANARY_RUNNING", "AWAITING_APPROVAL", "RUNNING", "PAUSED"].includes(campaign.state);
  const statuses: Record<CampaignSection, { label: string; tone: "complete" | "current" | "pending" | "warning" }> = {
    data: dataReady ? { label: "Configurado", tone: "complete" } : { label: "Pendiente", tone: "pending" },
    template: templateReady ? { label: "Configurada", tone: "complete" } : { label: "Pendiente", tone: "pending" },
    validation: validationReady ? { label: "Validada", tone: "complete" } : campaign.metrics.invalid > 0 ? { label: "Revisar", tone: "warning" } : { label: "Pendiente", tone: "pending" },
    send: sendFinished ? { label: "Finalizado", tone: "complete" } : sendActive ? { label: "En curso", tone: "current" } : { label: "Pendiente", tone: "pending" },
    results: reports.length > 0 ? { label: `${reports.length} cortes`, tone: "complete" } : sendFinished ? { label: "Disponible", tone: "current" } : { label: "Pendiente", tone: "pending" },
  };
  return (
    <div className="campaign-steps-scroll">
      <nav className="campaign-steps" role="tablist" aria-label="Etapas de la campaña">
        {campaignSections.map((section, index) => {
          const status = statuses[section.id];
          return <button key={section.id} id={`campaign-tab-${section.id}`} role="tab" aria-selected={active === section.id} aria-controls={`campaign-panel-${section.id}`} className={`campaign-step campaign-step-${status.tone}${active === section.id ? " is-active" : ""}`} onClick={() => onSelect(section.id)}><span className="step-number">{index + 1}</span><span className="step-copy"><strong>{section.label}</strong><small>{status.label}</small></span></button>;
        })}
      </nav>
    </div>
  );
}

function ResultsPanel({ campaign, reports, audit, deliveryRate, openRate }: { campaign: Campaign; reports: ReportLink[]; audit: AuditEntry[]; deliveryRate: number; openRate: number }) {
  return (
    <>
      <div className="metrics-grid">
        <Metric label="Filas fuente" value={campaign.metrics.sourceRows.toLocaleString("es-AR")} />
        <Metric label="Elegibles" value={campaign.metrics.eligible.toLocaleString("es-AR")} detail={`${campaign.metrics.invalid} inválidas`} />
        <Metric label="Aceptados SES" value={campaign.metrics.accepted.toLocaleString("es-AR")} />
        <Metric label="Entrega" value={`${(deliveryRate * 100).toFixed(1)} %`} detail={`${campaign.metrics.delivered.toLocaleString("es-AR")} entregados`} />
        <Metric label="Apertura estimada" value={`${(openRate * 100).toFixed(1)} %`} detail="No equivale a lectura" />
        <Metric label="Quejas" value={campaign.metrics.complaints.toLocaleString("es-AR")} />
      </div>
      <Card title="Reportes" subtitle="Snapshots auditables a 24 h, 72 h y 7 días desde el fin del envío.">
        {reports.length === 0 ? <div className="empty compact">Los enlaces aparecerán cuando se genere cada corte.</div> : <div className="report-list">{reports.map((report) => <div className="report-row" key={report.cutoff}><div><strong>Corte {report.cutoff}</strong><small>{new Date(report.generatedAt).toLocaleString("es-AR")}</small></div><div className="button-row"><a className="button" href={report.pdfUrl}>PDF agregado</a><a className="button" href={report.xlsxUrl}>Excel detallado</a></div></div>)}</div>}
      </Card>
      <Card title="Auditoría" subtitle="Acciones, aprobaciones y cambios sin datos personales en logs.">
        {audit.length === 0 ? <div className="empty compact">Todavía no hay acciones registradas.</div> : <div className="audit-list">{audit.slice(0, 30).map((entry) => <div key={entry.sortKey}><time>{new Date(entry.at).toLocaleString("es-AR")}</time><strong>{entry.action.replaceAll("_", " ")}</strong><span>{entry.actor}</span></div>)}</div>}
      </Card>
    </>
  );
}

function SourceAndMapping({ campaign, busy, action, reload }: { campaign: Campaign; busy: boolean; action: (work: () => Promise<unknown>) => Promise<void>; reload: () => Promise<void> }) {
  const api = useApi();
  const [file, setFile] = useState<File>();
  const [recordIdColumn, setRecordIdColumn] = useState(campaign.mapping?.recordIdColumn ?? "");
  const [emailColumn, setEmailColumn] = useState(campaign.mapping?.emailColumn ?? "");
  const [secureUrlColumn, setSecureUrlColumn] = useState(campaign.mapping?.secureUrlColumn ?? "");
  const [senderEmail, setSenderEmail] = useState(campaign.senderEmail ?? "");
  const [replyToEmail, setReplyToEmail] = useState(campaign.replyToEmail ?? "");
  const [hosts, setHosts] = useState(campaign.allowedLinkHosts.join(", "));
  const [residency, setResidency] = useState(campaign.dataResidencyAcceptanceReference ?? "");

  useEffect(() => {
    setRecordIdColumn(campaign.mapping?.recordIdColumn ?? ""); setEmailColumn(campaign.mapping?.emailColumn ?? ""); setSecureUrlColumn(campaign.mapping?.secureUrlColumn ?? "");
  }, [campaign.sourceHash]);

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    await action(async () => {
      const upload = await api.request<{ uploadUrl: string }>(`/campaigns/${campaign.id}/upload-url`, { method: "POST", body: JSON.stringify({ filename: file.name, contentType: file.type || "application/octet-stream", size: file.size }) });
      const response = await fetch(upload.uploadUrl, { method: "PUT", body: file, headers: { "content-type": file.type || "application/octet-stream" } });
      if (!response.ok) throw new Error("No se pudo subir el archivo a S3.");
      await api.request(`/campaigns/${campaign.id}/inspect`, { method: "POST" });
      window.setTimeout(() => void reload(), 2_000);
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    await action(() => api.request(`/campaigns/${campaign.id}`, {
      method: "PUT",
      body: JSON.stringify({
        mapping: { recordIdColumn, emailColumn, secureUrlColumn: secureUrlColumn || undefined, ignoredColumns: ["Ruta_Adjunto_PDF"] },
        senderEmail, replyToEmail,
        allowedLinkHosts: hosts.split(",").map((host) => host.trim()).filter(Boolean),
        dataResidencyAcceptanceReference: residency,
      }),
    }));
  };
  return (
    <Card title="Fuente y mapeo" subtitle="CSV/XLSX, máximo 70.000 filas. El archivo se cifra y conserva 365 días.">
      <form className="inline-form" onSubmit={(event) => void upload(event)}><label>Archivo<input type="file" accept=".csv,.xlsx" onChange={(event) => setFile(event.target.files?.[0])} /></label><button className="primary" disabled={!file || busy}>Subir e inspeccionar</button></form>
      {campaign.sourceFilename && <Alert tone="success">{campaign.sourceFilename} {campaign.sourceHash ? `· SHA-256 ${campaign.sourceHash.slice(0, 12)}…` : "· inspección en curso"}</Alert>}
      {campaign.sourceHeaders && (
        <form className="stack" onSubmit={(event) => void save(event)}>
          <div className="form-grid three">
            <label>ID único<select value={recordIdColumn} onChange={(event) => setRecordIdColumn(event.target.value)} required><option value="">Seleccionar…</option>{campaign.sourceHeaders.map((header) => <option key={header}>{header}</option>)}</select></label>
            <label>Email<select value={emailColumn} onChange={(event) => setEmailColumn(event.target.value)} required><option value="">Seleccionar…</option>{campaign.sourceHeaders.map((header) => <option key={header}>{header}</option>)}</select></label>
            <label>URL segura<select value={secureUrlColumn} onChange={(event) => setSecureUrlColumn(event.target.value)}><option value="">Sin URL</option>{campaign.sourceHeaders.map((header) => <option key={header}>{header}</option>)}</select></label>
          </div>
          <div className="form-grid"><label>Remitente<input type="email" value={senderEmail} onChange={(event) => setSenderEmail(event.target.value)} required placeholder="avisos@dominio-municipal.gob.ar" /></label><label>Reply-To monitoreado<input type="email" value={replyToEmail} onChange={(event) => setReplyToEmail(event.target.value)} required /></label></div>
          <label>Hosts permitidos, separados por coma<input value={hosts} onChange={(event) => setHosts(event.target.value)} placeholder="sanlorenzo.gob.ar" /></label>
          <label>Referencia de aceptación de residencia en São Paulo<input value={residency} onChange={(event) => setResidency(event.target.value)} required placeholder="Acta/reunión/contrato y fecha" /></label>
          <button className="primary" disabled={busy}>Guardar configuración</button>
        </form>
      )}
      {campaign.sampleRows && <details><summary>Ver cinco filas de muestra</summary><div className="table-scroll"><table><thead><tr>{campaign.sourceHeaders?.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{campaign.sampleRows.map((row, index) => <tr key={index}>{campaign.sourceHeaders?.map((header) => <td key={header}>{String(row[header] ?? "")}</td>)}</tr>)}</tbody></table></div></details>}
    </Card>
  );
}

function ValidationAndPreview({ campaign, busy, action, preview, setPreview }: { campaign: Campaign; busy: boolean; action: (work: () => Promise<unknown>) => Promise<void>; preview?: Preview; setPreview: (value: Preview) => void }) {
  const api = useApi();
  const [exclusionReason, setExclusionReason] = useState("Datos inválidos en la lista entregada por la Municipalidad");
  return (
    <Card title="Validación y previsualización" subtitle="No se corrigen direcciones dudosas de forma silenciosa.">
      <div className="button-row">
        <button disabled={busy || !campaign.mapping || !campaign.templateId} className="primary" onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/validate`, { method: "POST" }))}>Validar lista completa</button>
        <button disabled={campaign.metrics.eligible === 0} onClick={() => void action(async () => setPreview(await api.request<Preview>(`/campaigns/${campaign.id}/preview${preview ? `?after=${encodeURIComponent(preview.rowId)}` : ""}`)))}>{preview ? "Previsualizar otra fila" : "Previsualizar fila"}</button>
        {campaign.metrics.invalid > 0 && <><input className="reason-input" value={exclusionReason} onChange={(event) => setExclusionReason(event.target.value)} aria-label="Motivo de exclusión" /><button disabled={exclusionReason.length < 3} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/exclude-invalid`, { method: "POST", body: JSON.stringify({ reason: exclusionReason }) }))}>Excluir {campaign.metrics.invalid} inválidas con motivo</button></>}
      </div>
      {campaign.validationSummary && <div className="validation-summary"><span>{campaign.validationSummary.eligible} elegibles</span><span>{campaign.validationSummary.invalid} inválidas</span><span>{campaign.validationSummary.excluded} excluidas</span><span>{campaign.validationSummary.duplicateEmails} emails repetidos</span></div>}
      {preview && <div className="preview-panel"><div><strong>{preview.subject}</strong><small>Destino previsto: {preview.intendedRecipient}</small></div><iframe sandbox="" title="Previsualización segura" srcDoc={preview.html} /></div>}
    </Card>
  );
}

function UnknownRecipients({ campaign, action }: { campaign: Campaign; action: (work: () => Promise<unknown>) => Promise<void> }) {
  const api = useApi();
  const remote = useAsync(
    () => api.request<{ items: Recipient[] }>(`/campaigns/${campaign.id}/recipients?status=UNKNOWN&limit=200`),
    [api, campaign.id, campaign.updatedAt],
  );
  const [reference, setReference] = useState("Revisión manual en SES");
  if (!remote.data?.items.length) return null;
  const resolve = async (recipient: Recipient, outcome: "confirmed_sent" | "not_sent" | "retry") => {
    await action(() => api.request(`/campaigns/${campaign.id}/recipients/${recipient.rowId}/resolve`, {
      method: "POST",
      body: JSON.stringify({ outcome, reference }),
    }));
    await remote.reload();
  };
  return (
    <Card title="Resultados ambiguos" subtitle="Nunca se reintentan automáticamente; requieren evidencia y decisión auditada.">
      <label>Referencia de revisión<input value={reference} onChange={(event) => setReference(event.target.value)} /></label>
      <div className="report-list">{remote.data.items.map((recipient) => <div className="report-row" key={recipient.rowId}><div><strong>{recipient.recordId}</strong><small>Fila {recipient.rowNumber} · {recipient.status}</small></div><div className="button-row"><button onClick={() => void resolve(recipient, "confirmed_sent")}>Confirmar enviado</button><button onClick={() => void resolve(recipient, "not_sent")}>Confirmar no enviado</button><button className="danger" onClick={() => void resolve(recipient, "retry")}>Autorizar reintento</button></div></div>)}</div>
    </Card>
  );
}

function Operations({ campaign, busy, action }: { campaign: Campaign; busy: boolean; action: (work: () => Promise<unknown>) => Promise<void> }) {
  const api = useApi();
  const [testEmail, setTestEmail] = useState("success@simulator.amazonses.com");
  const [canaryTarget, setCanaryTarget] = useState(campaign.canaryTarget || 250);
  const [approvedBy, setApprovedBy] = useState("");
  const [reference, setReference] = useState("");
  return (
    <Card title="Prueba, canario y liberación" subtitle="El envío completo requiere prueba interna, canario real y aprobación municipal registrada.">
      <div className="operation-steps">
        <div><span>1</span><div><strong>Prueba interna</strong><p>Solo allowlist; asunto prefijado con TEST.</p><div className="inline-controls"><input type="email" value={testEmail} onChange={(event) => setTestEmail(event.target.value)} /><button disabled={busy || !['READY', 'INTERNAL_TESTED'].includes(campaign.state)} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/internal-test`, { method: "POST", body: JSON.stringify({ destination: testEmail }) }))}>Enviar prueba</button></div></div></div>
        <div><span>2</span><div><strong>Canario real</strong><p>Estratificado por dominios y pausa automática.</p><div className="inline-controls"><input type="number" min={100} max={500} value={canaryTarget} onChange={(event) => setCanaryTarget(Number(event.target.value))} /><button disabled={busy || campaign.state !== "INTERNAL_TESTED"} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/canary`, { method: "POST", body: JSON.stringify({ target: canaryTarget }) }))}>Lanzar canario</button></div><small>{campaign.canaryProcessed}/{campaign.canaryTarget} procesados</small></div></div>
        <div><span>3</span><div><strong>Aprobación municipal</strong><p>Registrar evidencia externa antes de liberar.</p><div className="form-grid"><input placeholder="Persona que aprueba" value={approvedBy} onChange={(event) => setApprovedBy(event.target.value)} /><input placeholder="Referencia del acta/email" value={reference} onChange={(event) => setReference(event.target.value)} /></div><button disabled={busy || campaign.state !== "AWAITING_APPROVAL" || !approvedBy || !reference} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/approval`, { method: "POST", body: JSON.stringify({ approvedBy, reference }) }))}>Registrar aprobación</button></div></div>
        <div><span>4</span><div><strong>Envío completo</strong><p>Preflight final y despacho al 80 % de la cuota SES.</p><button className="primary" disabled={busy || campaign.state !== "AWAITING_APPROVAL" || !campaign.approval} onClick={() => void action(() => api.request(`/campaigns/${campaign.id}/release`, { method: "POST" }))}>Liberar campaña</button><small>{campaign.fullProcessed}/{campaign.fullTarget || "—"} procesados</small></div></div>
      </div>
      {campaign.approval && <Alert tone="success">Aprobado por {campaign.approval.approvedBy} · {campaign.approval.reference}</Alert>}
    </Card>
  );
}
