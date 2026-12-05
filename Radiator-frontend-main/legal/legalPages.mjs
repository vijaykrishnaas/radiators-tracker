// Public policy pages Meta asks for before a WhatsApp app can be published: /privacy.html, /terms.html and
// /data-deletion.html. They are plain HTML (no app JavaScript), so Meta's checker can read them.
// The operator's details come from build-time environment variables (Netlify › Site configuration › Environment variables):
//   VITE_LEGAL_NAME     who runs the service (person or business name)      — default: the app name
//   VITE_LEGAL_EMAIL    contact email for privacy and deletion requests      — the contact lines are left out when unset
//   VITE_LEGAL_ADDRESS  postal address (optional)
//   VITE_APP_NAME       product name shown on the pages and the browser tab   — default: Shop Billing
//   VITE_LEGAL_UPDATED  "last updated" date                                   — default: 1 December 2026
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const LEGAL_PAGES = ["privacy.html", "terms.html", "data-deletion.html"];
export const DEFAULT_APP_NAME = "Shop Billing";

const STYLE = `<style>
  :root { color-scheme: light dark; --bg: #f7f8f7; --fg: #1d2420; --muted: #5d6862; --line: #dde2de; --accent: #1f6f54; }
  @media (prefers-color-scheme: dark) { :root { --bg: #121614; --fg: #e4ebe7; --muted: #9aa7a0; --line: #2c3531; --accent: #5fc39b; } }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 40px max(16px, env(safe-area-inset-left)) 64px; }
  h1 { font-size: 1.9rem; margin: 0 0 4px; line-height: 1.25; }
  h2 { font-size: 1.15rem; margin: 28px 0 8px; }
  .eyebrow { margin: 0; color: var(--accent); font-weight: 600; letter-spacing: .04em; text-transform: uppercase; font-size: .8rem; }
  .meta { color: var(--muted); margin: 0 0 20px; font-size: .9rem; }
  a { color: var(--accent); }
  ul, ol { padding-left: 22px; }
  li { margin: 4px 0; }
  .links { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--muted); font-size: .9rem; }
</style>`;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderLegalPage(file, env = process.env) {
  const v = {
    APP_NAME: (env.VITE_APP_NAME || "").trim() || DEFAULT_APP_NAME,
    LEGAL_EMAIL: (env.VITE_LEGAL_EMAIL || "").trim(),
    LEGAL_ADDRESS: (env.VITE_LEGAL_ADDRESS || "").trim(),
    UPDATED: (env.VITE_LEGAL_UPDATED || "1 December 2026").trim(),
  };
  v.LEGAL_NAME = (env.VITE_LEGAL_NAME || "").trim() || v.APP_NAME;
  let html = readFileSync(join(here, file), "utf8").replace("<!--LEGAL_STYLE-->", STYLE);
  // Optional blocks disappear when their value is not set.
  html = html.replace(/<!--IF_EMAIL-->([\s\S]*?)<!--\/IF_EMAIL-->/g, v.LEGAL_EMAIL ? "$1" : "");
  html = html.replace(/<!--IF_ADDRESS-->([\s\S]*?)<!--\/IF_ADDRESS-->/g, v.LEGAL_ADDRESS ? "$1" : "");
  return html.replace(/\{\{(APP_NAME|LEGAL_NAME|LEGAL_EMAIL|LEGAL_ADDRESS|UPDATED)\}\}/g, (_, k) => esc(v[k]));
}

// Vite plugin: serves the pages in `vite dev` and writes them to the build output root.
export function legalPages(env) {
  return {
    name: "legal-pages",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = LEGAL_PAGES.find((f) => req.url === `/${f}` || req.url === `/${f.replace(".html", "")}`);
        if (!file) return next();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(renderLegalPage(file, env));
      });
    },
    // The app's own index.html: the product name in the browser tab before a shop's name loads.
    transformIndexHtml(html) {
      return html.replace(/%APP_NAME%/g, esc((env.VITE_APP_NAME || "").trim() || DEFAULT_APP_NAME));
    },
    generateBundle() {
      for (const file of LEGAL_PAGES) this.emitFile({ type: "asset", fileName: file, source: renderLegalPage(file, env) });
    },
  };
}
