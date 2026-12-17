import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { apiProxy } from "./server/api-proxy.js";

export default defineConfig(({ mode }) => {
  // Read .env on the server side only. Variables without the VITE_ prefix are never sent to the browser.
  const env = loadEnv(mode, process.cwd(), "");
  return { plugins: [react(), apiProxy(env)] };
});
