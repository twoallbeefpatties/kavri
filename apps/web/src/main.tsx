import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.js";
import { Crash } from "./crash.js";
import { applyLook, savedLook } from "./use-look.js";
import "@fontsource-variable/figtree";
import "./style.css";

// Before the first paint, so the page does not flash in the wrong colors.
applyLook(savedLook());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Crash>
      <App />
    </Crash>
  </StrictMode>,
);
