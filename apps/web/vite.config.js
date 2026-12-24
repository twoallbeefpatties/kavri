import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The server's content policy allows files only, not inlined data.
  build: {
    assetsInlineLimit: 0,
    // The first versions with light-dark(). For older ones the build swaps it for the system's theme,
    // which would ignore the theme chosen on the page.
    cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"],
  },
  server: { proxy: { "/v1": "http://127.0.0.1:4170", "/docs": "http://127.0.0.1:4170" } },
});
