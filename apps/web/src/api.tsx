import { createContext, useContext, type PropsWithChildren } from "react";
import { useSession } from "./auth";
import { demoRequest } from "./demo-api";
import { getRuntimeConfig } from "./runtime-config";

interface ApiClient {
  request<T>(path: string, init?: RequestInit): Promise<T>;
}

const ApiContext = createContext<ApiClient | null>(null);

export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly details?: unknown) {
    super(message);
  }
}

export function ApiProvider({ children }: PropsWithChildren) {
  const session = useSession();
  const baseUrl = String(getRuntimeConfig().apiUrl ?? import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
  const client: ApiClient = {
    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      if (import.meta.env.VITE_DEMO_MODE === "true") return demoRequest<T>(path, init);
      const headers = new Headers(init.headers);
      if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
      if (session.accessToken) headers.set("authorization", `Bearer ${session.accessToken}`);
      const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
      const payload = response.status === 204 ? undefined : await response.json().catch(() => undefined);
      if (!response.ok) throw new ApiError(response.status, payload?.error ?? `Error HTTP ${response.status}`, payload?.details);
      return payload as T;
    },
  };
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error("ApiProvider no está configurado.");
  return client;
}
