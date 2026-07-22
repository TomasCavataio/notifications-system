import { describe, expect, it } from "vitest";
import { calculateRates, canTransition, extractTemplateVariables, formatArs, formatEsArDate, normalizeEmail, renderHeaderTemplate, renderTemplate, renderTextTemplate, validateSecureUrl } from "./index.js";

describe("dominio", () => {
  it("aplica la máquina de estados", () => {
    expect(canTransition("DRAFT", "VALIDATING")).toBe(true);
    expect(canTransition("DRAFT", "RUNNING")).toBe(false);
  });

  it("renderiza variables escapadas", () => {
    expect(extractTemplateVariables("Hola {{Nombre}}", "{{Dominio_Patente}}")).toEqual(["Dominio_Patente", "Nombre"]);
    expect(renderTemplate("Hola {{Nombre}}", { Nombre: "<script>" })).toBe("Hola &lt;script&gt;");
    expect(renderTextTemplate("URL: {{URL}}", { URL: "https://example.org/?a=1&b=2" })).toContain("&b=2");
    expect(renderHeaderTemplate("Hola {{Nombre}}", { Nombre: "Ana\r\nBcc: atacante" })).toBe("Hola Ana Bcc: atacante");
  });

  it("normaliza solo el dominio del email", () => {
    expect(normalizeEmail("  Persona@EXAMPLE.COM ")).toBe("Persona@example.com");
  });

  it("formatea fechas e importes para plantillas es-AR", () => {
    expect(formatEsArDate("2026-07-21T00:00:00.000Z")).toBe("21/07/2026");
    expect(formatArs(1234.5)).toContain("1.234,50");
  });

  it("bloquea URLs locales o ajenas", () => {
    expect(validateSecureUrl("http://localhost:8080/a", [])).toHaveLength(2);
    expect(validateSecureUrl("https://[::1]/a", ["::1"])[0]).toContain("local o privado");
    expect(validateSecureUrl("https://portal.example.com/a", ["example.com"])).toEqual([]);
    expect(validateSecureUrl("https://evil.test/a", ["example.com"])[0]).toContain("no está permitido");
  });

  it("calcula ratios con denominadores explícitos", () => {
    const rates = calculateRates({
      sourceRows: 100,
      eligible: 90,
      invalid: 10,
      excluded: 0,
      accepted: 80,
      notSent: 10,
      delivered: 72,
      delayed: 0,
      permanentBounces: 8,
      transientBounces: 0,
      undeterminedBounces: 0,
      complaints: 1,
      uniqueOpens: 36,
      totalOpens: 45,
      uniqueClicks: 18,
      totalClicks: 20,
      unsubscribed: 0,
    });
    expect(rates.deliveryRate).toBe(0.9);
    expect(rates.uniqueOpenRate).toBe(0.5);
  });
});
