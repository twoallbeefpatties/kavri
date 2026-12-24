import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The server's content policy allows files only, not inlined data.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { "/v1": "http://127.0.0.1:4170" } },
});
