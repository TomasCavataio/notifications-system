import { createHash } from "node:crypto";
import { isIP } from "node:net";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const blockedHostnames = new Set(["localhost", "localhost.localdomain", "0.0.0.0"]);

export function normalizeEmail(input: unknown): string {
  const value = String(input ?? "").trim();
  const at = value.lastIndexOf("@");
  if (at < 1) return value;
  return `${value.slice(0, at)}@${value.slice(at + 1).toLowerCase()}`;
}

export function isValidEmail(email: string): boolean {
  return email.length <= 320 && emailPattern.test(email);
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function isPrivateIpv6(hostname: string): boolean {
  const value = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(value) !== 6) return false;
  if (value === "::" || value === "::1" || /^f[cd]/.test(value) || /^fe[89ab]/.test(value)) return true;
  const mappedIpv4 = value.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  return mappedIpv4 ? isPrivateIpv4(mappedIpv4) : false;
}

export function validateSecureUrl(value: unknown, allowedHosts: readonly string[]): string[] {
  const errors: string[] = [];
  if (!value) return ["Falta la URL segura requerida."];
  try {
    const url = new URL(String(value));
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:") errors.push("La URL debe usar HTTPS.");
    if (blockedHostnames.has(hostname) || hostname.endsWith(".localhost") || isPrivateIpv4(hostname) || isPrivateIpv6(hostname)) {
      errors.push("La URL apunta a un host local o privado.");
    }
    if (allowedHosts.length > 0 && !allowedHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))) {
      errors.push(`El host ${hostname} no está permitido para esta campaña.`);
    }
  } catch {
    errors.push("La URL no es válida.");
  }
  return errors;
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function stableRowFingerprint(row: Record<string, unknown>): string {
  const ordered = Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));
  return sha256(JSON.stringify(ordered));
}
