import { useEffect, useState, type FormEvent } from "react";
import type { Campaign, TemplateVersion } from "@sl-notify/domain";
import { useApi } from "../api";
import { Alert, Card, RichEditor } from "../components";

const defaultHtml = `<div style="font-family:Arial,sans-serif;color:#172033"><p>Hola {{Nombre}},</p><p>Le notificamos que existe información disponible para el vehículo con dominio <strong>{{Dominio_Patente}}</strong>.</p><p><a href="{{secure_url}}">Consultar detalle</a></p><hr><p style="font-size:12px">Este es un aviso complementario. <a href="{{unsubscribe_url}}">Cancelar avisos de esta campaña</a>.</p></div>`;
const defaultText = `Hola {{Nombre}},\n\nLe notificamos que existe información disponible para el vehículo con dominio {{Dominio_Patente}}.\n\nConsultar: {{secure_url}}\n\nCancelar avisos de esta campaña: {{unsubscribe_url}}`;

export function TemplateEditor({ campaign, onConfigured }: { campaign: Campaign; onConfigured: () => Promise<void> }) {
  const api = useApi();
  const [templates, setTemplates] = useState<TemplateVersion[]>([]);
  const [name, setName] = useState("Notificación de infracción");
  const [subject, setSubject] = useState("Aviso de la Municipalidad de San Lorenzo · {{Dominio_Patente}}");
  const [preheader, setPreheader] = useState("Información importante sobre su vehículo");
  const [html, setHtml] = useState(defaultHtml);
  const [text, setText] = useState(defaultText);
  const [editingId, setEditingId] = useState<string>();
  const [message, setMessage] = useState<string>();
  const variables = [
    "record_id",
    "email",
    ...(campaign.mapping?.secureUrlColumn ? ["secure_url"] : []),
    ...(campaign.sourceHeaders ?? ["Nombre", "Dominio_Patente", "URL_Acta_Personalizada"]),
  ];

  const reload = async () => setTemplates((await api.request<{ items: TemplateVersion[] }>("/templates")).items);
  useEffect(() => { void reload(); }, []);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setMessage(undefined);
    try {
      const template = await api.request<TemplateVersion>("/templates", {
        method: "POST",
        body: JSON.stringify({ id: editingId, name, subject, preheader, html, text }),
      });
      await api.request(`/campaigns/${campaign.id}`, {
        method: "PUT",
        body: JSON.stringify({ templateId: template.id, templateVersion: template.version }),
      });
      setMessage(`Plantilla v${template.version} creada y vinculada.`);
      await reload();
      await onConfigured();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo guardar la plantilla.");
    }
  };

  const select = async (value: string) => {
    const [templateId, version] = value.split(":");
    if (!templateId || !version) return;
    const selected = templates.find((template) => template.id === templateId && template.version === Number(version));
    if (selected) {
      setEditingId(selected.id);
      setName(selected.name);
      setSubject(selected.subject);
      setPreheader(selected.preheader);
      setHtml(selected.html);
      setText(selected.text);
    }
    await api.request(`/campaigns/${campaign.id}`, { method: "PUT", body: JSON.stringify({ templateId, templateVersion: Number(version) }) });
    await onConfigured();
  };

  const reset = () => {
    setEditingId(undefined);
    setName("Notificación de infracción");
    setSubject("Aviso de la Municipalidad de San Lorenzo · {{Dominio_Patente}}");
    setPreheader("Información importante sobre su vehículo");
    setHtml(defaultHtml);
    setText(defaultText);
  };

  return (
    <Card title="Plantilla" subtitle="Cada guardado crea una versión inmutable; las variables siempre se escapan.">
      {message && <Alert tone={message.includes("creada") ? "success" : "warning"}>{message}</Alert>}
      <label>Usar versión existente<select value={campaign.templateId ? `${campaign.templateId}:${campaign.templateVersion}` : ""} onChange={(event) => void select(event.target.value)}><option value="">Sin seleccionar</option>{templates.map((template) => <option key={`${template.id}:${template.version}`} value={`${template.id}:${template.version}`}>{template.name} · v{template.version}</option>)}</select></label>
      <div className="button-row"><button type="button" onClick={reset}>Nueva plantilla</button>{editingId && <small>El guardado creará la siguiente versión de la plantilla seleccionada.</small>}</div>
      <form className="stack" onSubmit={(event) => void create(event)}>
        <div className="form-grid"><label>Nombre<input value={name} onChange={(event) => setName(event.target.value)} /></label><label>Preencabezado<input value={preheader} onChange={(event) => setPreheader(event.target.value)} /></label></div>
        <label>Asunto<input value={subject} onChange={(event) => setSubject(event.target.value)} /></label>
        <label>Cuerpo visual<RichEditor value={html} onChange={setHtml} variables={variables} /></label>
        <label>Versión de texto<textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} /></label>
        <Alert>Las versiones HTML y texto deben conservar <code>{"{{unsubscribe_url}}"}</code>.</Alert>
        <button className="primary" type="submit">Crear versión y vincular</button>
      </form>
    </Card>
  );
}
