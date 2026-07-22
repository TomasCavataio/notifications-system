import fs from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";

const count = Number(process.argv[2] ?? 70_000);
if (!Number.isInteger(count) || count < 1 || count > 70_000) throw new Error("El número de filas debe estar entre 1 y 70.000.");
const output = path.resolve(process.argv[3] ?? `tmp/synthetic-${count}.xlsx`);
await fs.mkdir(path.dirname(output), { recursive: true });
const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: output, useStyles: false, useSharedStrings: false });
const sheet = workbook.addWorksheet("Datos");
sheet.addRow(["ID_Unico", "Email", "Nombre", "Dominio_Patente", "URL_Acta_Personalizada"]).commit();
for (let index = 1; index <= count; index += 1) {
  sheet.addRow([
    `TEST-${String(index).padStart(7, "0")}`,
    `persona${index}@example.com`,
    `Persona ${index}`,
    `AA${String(index).padStart(3, "0")}AA`,
    `https://portal.example.com/acta/${index}`,
  ]).commit();
}
sheet.commit();
await workbook.commit();
console.log(output);
