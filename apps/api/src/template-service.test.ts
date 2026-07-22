import { describe, expect, it } from "vitest";
import { sanitizeTemplateHtml } from "./template-service.js";

describe("plantillas seguras", () => {
  it("elimina scripts y manejadores", () => {
    const result = sanitizeTemplateHtml('<p onclick="alert(1)">Hola</p><script>alert(1)</script>');
    expect(result).toBe("<p>Hola</p>");
  });

  it("conserva variables y solo HTTPS", () => {
    const result = sanitizeTemplateHtml('<a href="{{URL}}">Seguro</a><a href="javascript:bad()">Malo</a>');
    expect(result).toContain("{{URL}}");
    expect(result).not.toContain("javascript:");
  });
});
