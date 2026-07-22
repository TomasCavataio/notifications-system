import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ApiProvider } from "./api";
import { SessionProvider } from "./auth";
import { App } from "./pages/App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SessionProvider>
      <ApiProvider>
        <BrowserRouter><App /></BrowserRouter>
      </ApiProvider>
    </SessionProvider>
  </StrictMode>,
);
