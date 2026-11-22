import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, AppErrorBoundary } from "./app/App";
import "./styles/base.css";
// Ambient Glass appearance layer — imported after base.css so its scoped
// token overrides win the cascade when the appearance is active.
import "./styles/ambient-glass.css";

const container = document.getElementById("root");
if (!container) throw new Error("Root container missing");

createRoot(container).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
