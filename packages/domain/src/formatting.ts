const isoDatePattern = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/;

export function formatEsArDate(value: unknown): string {
  if (typeof value !== "string" || !isoDatePattern.test(value)) return String(value ?? "");
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(date);
}

export function formatArs(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return String(value ?? "");
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 }).format(value);
}

export function formatTemplateValue(header: string, value: string | number | boolean | null): string | number | boolean | null {
  if (value === null) return null;
  if (/(?:^|_)(?:fecha|date)(?:_|$)/i.test(header) && typeof value === "string" && isoDatePattern.test(value)) {
    return formatEsArDate(value);
  }
  if (/(?:^|_)(?:importe|monto|amount)(?:_|$)/i.test(header) && typeof value === "number") {
    return formatArs(value);
  }
  return value;
}
