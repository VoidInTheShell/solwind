import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const host = process.env.SOLWIND_WEB_HOST ?? "127.0.0.1";
const port = Number(process.env.SOLWIND_WEB_PORT ?? 5180);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: { host, port, strictPort: true },
  preview: { host, port, strictPort: true },
  build: { target: ["es2020", "chrome100", "edge100", "firefox100", "safari15"] },
});
