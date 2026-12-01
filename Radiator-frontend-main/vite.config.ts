import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error plain ESM helper without type declarations
import { legalPages } from "./legal/legalPages.mjs";

export default defineConfig(({ mode }) => ({
  base: process.env.VITE_BASE || '/',
  plugins: [react(), legalPages({ ...process.env, ...loadEnv(mode, process.cwd(), "VITE_") })],
  server: {
    port: 3000,
host: "0.0.0.0",
  }
}));
