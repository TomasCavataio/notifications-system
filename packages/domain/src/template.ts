const variablePattern = /{{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*}}/g;
const forbiddenMustache = /{{{?|}}}?|{{\s*[#\/^!>&]/;

export function extractTemplateVariables(...templates: string[]): string[] {
  const variables = new Set<string>();
  for (const template of templates) {
    for (const match of template.matchAll(variablePattern)) {
      if (match[1]) variables.add(match[1]);
    }
  }
  return [...variables].sort();
}

export function validateTemplateSyntax(template: string): string[] {
  const errors: string[] = [];
  const openings = (template.match(/{{/g) ?? []).length;
  const closings = (template.match(/}}/g) ?? []).length;
  if (openings !== closings) errors.push("La plantilla contiene llaves sin cerrar.");
  if (forbiddenMustache.test(template.replace(variablePattern, ""))) {
    errors.push("Solo se permiten variables simples; no se admiten bloques, helpers ni HTML sin escapar.");
  }
  if (/<script\b/i.test(template)) errors.push("No se permiten scripts en la plantilla.");
  if (/\bon\w+\s*=/i.test(template)) errors.push("No se permiten manejadores JavaScript en el HTML.");
  return errors;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function renderTemplate(template: string, variables: Record<string, unknown>): string {
  return template.replace(variablePattern, (_whole, name: string) => escapeHtml(variables[name]));
}

export function renderTextTemplate(template: string, variables: Record<string, unknown>): string {
  return template.replace(variablePattern, (_whole, name: string) => String(variables[name] ?? "").replaceAll("\0", ""));
}

export function renderHeaderTemplate(template: string, variables: Record<string, unknown>): string {
  return renderTextTemplate(template, variables).replace(/[\r\n]+/g, " ").trim();
}

export function hasUnsubscribePlaceholder(html: string, text: string): boolean {
  return html.includes("{{unsubscribe_url}}") && text.includes("{{unsubscribe_url}}");
}
