import { Link, Navigate, Route, Routes } from "react-router-dom";
import { useSession } from "../auth";
import { CampaignDetailPage } from "./CampaignDetailPage";
import { CampaignsPage } from "./CampaignsPage";

export function App() {
  const session = useSession();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" to="/"><span className="brand-mark">SL</span><span>Notificaciones<small>Operación interna</small></span></Link>
        <nav><Link to="/">Campañas</Link></nav>
        <div className="sidebar-user"><span>{session.email}</span><button className="ghost" onClick={session.signOut}>Cerrar sesión</button></div>
      </aside>
      <main className="main-content">
        <Routes>
          <Route path="/" element={<CampaignsPage />} />
          <Route path="/campaigns/:campaignId" element={<CampaignDetailPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
