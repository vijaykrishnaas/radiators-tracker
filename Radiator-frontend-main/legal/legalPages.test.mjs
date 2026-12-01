// The public policy pages Meta checks before an app can be published.
// Run with: node --test legal/legalPages.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderLegalPage, LEGAL_PAGES } from "./legalPages.mjs";

const FULL = { VITE_LEGAL_NAME: "Dinesh & Co", VITE_LEGAL_EMAIL: "owner@example.com", VITE_LEGAL_ADDRESS: "12 Main Road, Salem" };

test("every page fills in the operator's details, escaped, with no placeholder left", () => {
  for (const f of LEGAL_PAGES) {
    const html = renderLegalPage(f, FULL);
    assert.doesNotMatch(html, /\{\{|<!--IF_|LEGAL_STYLE/, f);
    assert.match(html, /Dinesh &amp; Co/, f);
    assert.match(html, /mailto:owner@example\.com/, f);
    assert.match(html, /12 Main Road, Salem/, f);
    assert.match(html, /<style>/, f);
    assert.match(html, /href="\/privacy\.html".*href="\/terms\.html".*href="\/data-deletion\.html"/s, f);
  }
});

test("without an email or address those lines are left out, and the app name stands in for the operator", () => {
  const html = renderLegalPage("privacy.html", {});
  assert.doesNotMatch(html, /mailto:|\{\{|<!--IF_/);
  assert.match(html, /operated by <strong>Radiators Tracker<\/strong>\./);
});

test("the privacy policy covers WhatsApp, Meta sharing and deletion", () => {
  const html = renderLegalPage("privacy.html", FULL);
  for (const words of [/WhatsApp/, /Meta Platforms/, /do not sell/, /data-deletion\.html/, /Digital Personal Data Protection Act/]) assert.match(html, words);
});
