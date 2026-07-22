import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseCsv, parseXlsx } from "./source-reader.js";

describe("lector de fuentes", () => {
  it("lee CSV con cabeceras y filas", () => {
    const result = parseCsv(Buffer.from("ID_Unico,Email,Nombre\n1,persona@example.com,Ana\n"));
    expect(result.headers).toEqual(["ID_Unico", "Email", "Nombre"]);
    expect(result.rows[0]?.Nombre).toBe("Ana");
  });

  it("detecta CSV separado por punto y coma", () => {
    const result = parseCsv(Buffer.from("ID;Email\n1;persona@example.org\n"));
    expect(result.headers).toEqual(["ID", "Email"]);
    expect(result.rows[0]?.Email).toBe("persona@example.org");
  });

  it("lee XLSX sin materializar filas vacías", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Datos");
    sheet.addRow(["ID_Unico", "Email", "Fecha"]);
    sheet.addRow(["1", "persona@example.com", new Date("2026-01-01T00:00:00Z")]);
    sheet.addRow([]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const result = await parseXlsx(buffer);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.Fecha).toBe("2026-01-01T00:00:00.000Z");
  });

  it("rechaza más de 70.000 registros", () => {
    const lines = ["ID,Email"];
    for (let index = 0; index < 70_001; index += 1) lines.push(`${index},p${index}@example.com`);
    expect(() => parseCsv(Buffer.from(lines.join("\n")))).toThrow("70.000");
  });
});
