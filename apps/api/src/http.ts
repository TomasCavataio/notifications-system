import type { APIGatewayProxyResult } from "aws-lambda";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
  body: JSON.stringify(body),
});

export function parseBody<T = unknown>(body: string | null): T {
  if (!body) return {} as T;
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new HttpError(400, "El cuerpo JSON no es válido.");
  }
}

export function errorResponse(error: unknown): APIGatewayProxyResult {
  if (error instanceof HttpError) return json(error.statusCode, { error: error.message, details: error.details });
  if (error instanceof ZodError) return json(400, { error: "Datos inválidos.", details: error.flatten() });
  console.error("Unhandled request error", error instanceof Error ? { name: error.name, message: error.message } : { type: typeof error });
  return json(500, { error: "Error interno. Consulte el identificador de la solicitud en los registros de auditoría." });
}
