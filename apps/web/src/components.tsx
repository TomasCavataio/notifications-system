import { useRef, type PropsWithChildren } from "react";
import type { CampaignState } from "@sl-notify/domain";

export function Card({ title, subtitle, children, actions }: PropsWithChildren<{ title: string; subtitle?: string; actions?: React.ReactNode }>) {
  return (
    <section className="card">
      <header className="card-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{actions}</header>
      {children}
    </section>
  );
}

export function StateBadge({ state }: { state: CampaignState }) {
  return <span className={`state state-${state.toLowerCase()}`}>{state.replaceAll("_", " ")}</span>;
}

export function Metric({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>;
}

export function Alert({ tone = "info", children }: PropsWithChildren<{ tone?: "info" | "warning" | "danger" | "success" }>) {
  return <div className={`alert alert-${tone}`}>{children}</div>;
}

export function RichEditor({ value, onChange, variables }: { value: string; onChange: (value: string) => void; variables: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const command = (name: string, argument?: string) => {
    ref.current?.focus();
    document.execCommand(name, false, argument);
    onChange(ref.current?.innerHTML ?? "");
  };
  return (
    <div className="rich-editor">
      <div className="toolbar">
        <button type="button" onClick={() => command("bold")}><strong>B</strong></button>
        <button type="button" onClick={() => command("italic")}><em>I</em></button>
        <button type="button" onClick={() => command("insertUnorderedList")}>• Lista</button>
        <select aria-label="Insertar variable" defaultValue="" onChange={(event) => { if (event.target.value) command("insertText", `{{${event.target.value}}}`); event.target.value = ""; }}>
          <option value="">Insertar variable…</option>
          {variables.map((variable) => <option key={variable}>{variable}</option>)}
        </select>
      </div>
      <div ref={ref} className="editor-surface" contentEditable suppressContentEditableWarning onInput={() => onChange(ref.current?.innerHTML ?? "")} dangerouslySetInnerHTML={{ __html: value }} />
    </div>
  );
}
