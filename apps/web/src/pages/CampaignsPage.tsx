import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Campaign } from "@sl-notify/domain";
import { useApi } from "../api";
import { Card, StateBadge } from "../components";
import { useAsync } from "../hooks";

export function CampaignsPage() {
  const api = useApi();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useAsync(() => api.request<{ items: Campaign[] }>("/campaigns"), [api]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const campaign = await api.request<Campaign>("/campaigns", { method: "POST", body: JSON.stringify({ name }) });
    setCreating(false);
    await reload();
    navigate(`/campaigns/${campaign.id}`);
  };

  return (
    <>
      <header className="page-header">
        <div><span className="eyebrow">Operación</span><h1>Campañas</h1><p>Preparación, envío y trazabilidad de notificaciones municipales.</p></div>
        <button className="primary" onClick={() => setCreating(true)}>Nueva campaña</button>
      </header>
      {creating && (
        <Card title="Crear campaña" subtitle="El envío seguirá bloqueado hasta completar validación, prueba y aprobación.">
          <form className="inline-form" onSubmit={(event) => void create(event)}>
            <label>Nombre<input autoFocus value={name} onChange={(event) => setName(event.target.value)} minLength={3} required placeholder="Infracciones · agosto 2026" /></label>
            <div className="button-row"><button className="primary" type="submit">Crear</button><button type="button" onClick={() => setCreating(false)}>Cancelar</button></div>
          </form>
        </Card>
      )}
      {error && <div className="alert alert-danger">{error.message}</div>}
      <div className="campaign-grid">
        {loading && !data ? <div className="empty">Cargando campañas…</div> : data?.items.map((campaign) => (
          <Link className="campaign-card" key={campaign.id} to={`/campaigns/${campaign.id}`}>
            <div className="campaign-card-top"><StateBadge state={campaign.state} /><time>{new Date(campaign.createdAt).toLocaleDateString("es-AR")}</time></div>
            <h2>{campaign.name}</h2>
            <div className="campaign-card-metrics"><span><strong>{campaign.metrics.eligible.toLocaleString("es-AR")}</strong> elegibles</span><span><strong>{campaign.metrics.delivered.toLocaleString("es-AR")}</strong> entregados</span></div>
          </Link>
        ))}
        {!loading && data?.items.length === 0 && <div className="empty">Todavía no hay campañas.</div>}
      </div>
    </>
  );
}
