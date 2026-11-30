import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const host = process.env.SOLWIND_WEB_HOST ?? "127.0.0.1";
const port = Number(process.env.SOLWIND_WEB_PORT ?? 5180);
// 开发时把 /api、/media 转给面板后端（例如 server/test/support/panel-dev/start.ts）。
// 后端只接受同源请求，所以把 Origin 改写成后端自己的地址。
const panel = process.env.SOLWIND_PANEL_URL;
const proxy = panel
  ? Object.fromEntries(
      ["/api", "/media"].map((p) => [
        p,
        {
          target: panel,
          changeOrigin: true,
          configure: (server: { on: (e: "proxyReq", f: (req: { getHeader: (n: string) => unknown; setHeader: (n: string, v: string) => void }) => void) => void }) =>
            server.on("proxyReq", (req) => {
              if (req.getHeader("origin")) req.setHeader("origin", panel);
            }),
        },
      ]),
    )
  : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: { host, port, strictPort: true, proxy },
  preview: { host, port, strictPort: true },
  build: { target: ["es2020", "chrome100", "edge100", "firefox100", "safari15"] },
});
