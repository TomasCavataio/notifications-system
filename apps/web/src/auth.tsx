import { createContext, useContext, type PropsWithChildren } from "react";
import { AuthProvider, useAuth } from "react-oidc-context";
import { getRuntimeConfig } from "./runtime-config";

interface Session {
  accessToken?: string;
  email: string;
  signOut: () => void;
}

const SessionContext = createContext<Session>({ email: "", signOut: () => undefined });

function CognitoGate({ children }: PropsWithChildren) {
  const auth = useAuth();
  if (auth.isLoading) return <div className="auth-screen">Comprobando sesión segura…</div>;
  if (auth.error) return <div className="auth-screen error">No se pudo iniciar sesión: {auth.error.message}</div>;
  if (!auth.isAuthenticated) {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="brand-mark">SL</div>
          <h1>Notificaciones</h1>
          <p>Acceso interno protegido con MFA.</p>
          <button className="primary" onClick={() => void auth.signinRedirect()}>Ingresar con Cognito</button>
        </div>
      </div>
    );
  }
  return (
    <SessionContext.Provider
      value={{
        // The Cognito ID token carries the operator email used by the audit log.
        // API Gateway's Cognito authorizer validates it before invoking Lambda.
        accessToken: auth.user?.id_token ?? auth.user?.access_token,
        email: String(auth.user?.profile.email ?? "usuario"),
        signOut: () => void auth.signoutRedirect(),
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function SessionProvider({ children }: PropsWithChildren) {
  const runtimeConfig = getRuntimeConfig();
  const authMode = runtimeConfig.authMode ?? import.meta.env.VITE_AUTH_MODE;
  if (authMode === "mock") {
    return <SessionContext.Provider value={{ email: "desarrollo@localhost", signOut: () => undefined }}>{children}</SessionContext.Provider>;
  }
  const authority = runtimeConfig.cognitoAuthority ?? import.meta.env.VITE_COGNITO_AUTHORITY;
  const clientId = runtimeConfig.cognitoClientId ?? import.meta.env.VITE_COGNITO_CLIENT_ID;
  const redirectUri = runtimeConfig.redirectUri ?? import.meta.env.VITE_REDIRECT_URI ?? window.location.origin;
  if (!authority || !clientId) return <div className="auth-screen error">Falta configurar Cognito.</div>;
  return (
    <AuthProvider
      authority={authority}
      client_id={clientId}
      redirect_uri={redirectUri}
      post_logout_redirect_uri={redirectUri}
      response_type="code"
      scope="openid email profile"
      onSigninCallback={() => window.history.replaceState({}, document.title, window.location.pathname)}
    >
      <CognitoGate>{children}</CognitoGate>
    </AuthProvider>
  );
}

export const useSession = (): Session => useContext(SessionContext);
