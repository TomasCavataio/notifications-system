export interface RuntimeConfig {
  apiUrl?: string;
  authMode?: string;
  cognitoAuthority?: string;
  cognitoClientId?: string;
  redirectUri?: string;
}

declare global {
  interface Window {
    __SL_NOTIFICATIONS_CONFIG__?: RuntimeConfig;
  }
}

export function getRuntimeConfig(): RuntimeConfig {
  return window.__SL_NOTIFICATIONS_CONFIG__ ?? {};
}
