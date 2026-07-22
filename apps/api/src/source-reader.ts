import { GetObjectCommand } from "@aws-sdk/client-s3";
import { parse } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { sha256 } from "@sl-notify/domain";
import { s3 } from "./aws.js";
import { getConfig } from "./config.js";

export interface ParsedSource {
  headers: string[];
  rows: Record<string, string | number | boolean | null>[];
  hash: string;
}

function cellValue(value: ExcelJS.CellValue): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if ("result" in value) return cellValue(value.result as ExcelJS.CellValue);
  if ("text" in value) return String(value.text);
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("hyperlink" in value) return String(value.hyperlink);
  return String(value);
}

function validateHeaders(headers: string[]): void {
  if (headers.length === 0) throw new Error("El archivo no contiene encabezados.");
  if (headers.length > 250) throw new Error("El archivo supera el límite de 250 columnas.");
  if (headers.some((header) => !header)) throw new Error("Todos los encabezados deben tener nombre.");
  const normalized = headers.map((header) => header.toLowerCase());
  if (new Set(normalized).size !== headers.length) throw new Error("Los encabezados deben ser únicos.");
}

export function parseCsv(data: Buffer): Omit<ParsedSource, "hash"> {
  const records = parse(data, {
    bom: true,
    columns: true,
    delimiter: [",", ";", "\t"],
    skip_empty_lines: true,
    relax_column_count: false,
    trim: false,
  }) as Record<string, string>[];
  if (records.length > 70_000) throw new Error("El archivo supera el límite de 70.000 filas.");
  const headers = records[0] ? Object.keys(records[0]) : [];
  validateHeaders(headers);
  return { headers, rows: records };
}

export async function parseXlsx(data: Buffer): Promise<Omit<ParsedSource, "hash">> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("El XLSX no contiene hojas.");
  const headerRow = sheet.getRow(1);
  const columnCount = headerRow.cellCount;
  const headers = Array.from({ length: columnCount }, (_, index) => String(cellValue(headerRow.getCell(index + 1).value) ?? "").trim());
  validateHeaders(headers);
  if (sheet.actualRowCount - 1 > 70_000) throw new Error("El archivo supera el límite de 70.000 filas.");
  const rows: Record<string, string | number | boolean | null>[] = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const values = headers.map((_header, index) => cellValue(row.getCell(index + 1).value));
    if (values.every((value) => value === null || value === "")) continue;
    rows.push(Object.fromEntries(headers.map((header, index) => [header, values[index] ?? null])));
    if (rows.length > 70_000) throw new Error("El archivo supera el límite de 70.000 filas.");
  }
  return { headers, rows };
}

export async function readSource(key: string): Promise<ParsedSource> {
  const object = await s3.send(new GetObjectCommand({ Bucket: getConfig().sourceBucket, Key: key }));
  if (!object.Body) throw new Error("El archivo fuente está vacío.");
  if (Number(object.ContentLength ?? 0) > 50 * 1024 * 1024) throw new Error("El archivo supera el límite de 50 MB.");
  const data = Buffer.from(await object.Body.transformToByteArray());
  const parsed = key.toLowerCase().endsWith(".csv") ? parseCsv(data) : await parseXlsx(data);
  return { ...parsed, hash: sha256(data) };
}
