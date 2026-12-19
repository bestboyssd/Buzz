import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeLatexAndMathFormatting,
  hasDisallowedTranscriptScript,
  resolveClientStreamHedgeStrategy,
} from "./geminiApi";
import { normalizeAndDedupeBills } from "./BillsContext";
import { getInitialBundledVersion } from "./versionCheck";

describe("Bug Fix Regression Suite", () => {
  it("converts LaTeX subscript digit 9 to Unicode subscript ₉ (not superscript ⁹)", () => {
    const out1 = sanitizeLatexAndMathFormatting("Compute $x_9 + a_{19}$");
    assert.ok(out1.includes("x₉"), `Expected x₉, got: ${out1}`);
    assert.ok(out1.includes("a₁₉"), `Expected a₁₉, got: ${out1}`);
    assert.ok(!out1.includes("⁹"), `Should not contain superscript ⁹, got: ${out1}`);
  });

  it("sanitizes non-finite (Infinity/NaN) and over-cap bill totals in normalizeAndDedupeBills", () => {
    const bills = normalizeAndDedupeBills([
      {
        id: "bill_inf",
        total: Infinity,
        date: 1700000000000,
        status: "completed",
        items: [{ productId: "p1", name: "Item", price: 100, quantity: 2 }],
      },
      {
        id: "bill_over",
        total: 99999,
        date: 1700000001000,
        status: "completed",
        items: [{ productId: "p1", name: "Item", price: 100, quantity: 1 }],
      },
      {
        id: "bill_nan",
        total: Number.NaN,
        date: 1700000002000,
        status: "completed",
        items: [{ productId: "p2", name: "Tea", price: 50, quantity: 3 }],
      },
    ]);

    const byId = new Map(bills.map((b) => [b.id, b]));
    assert.equal(Number.isFinite(byId.get("bill_inf")?.total), true);
    assert.equal(byId.get("bill_inf")?.total, 200);
    assert.equal(byId.get("bill_over")?.total, 10000);
    assert.equal(byId.get("bill_nan")?.total, 150);
  });

  it("allows English, Bengali, Hindi, and mixed transcripts while blocking Punjabi and other scripts", () => {
    // Allowed: English, Bengali, Hindi, Banglish, Hinglish, currency/digits
    assert.equal(hasDisallowedTranscriptScript("Add 10 stock for SmartRooti"), false);
    assert.equal(hasDisallowedTranscriptScript("আজকে মোট sales কত হয়েছে? ₹500।"), false);
    assert.equal(hasDisallowedTranscriptScript("आज की कुल बिक्री कितनी हुई?"), false);
    assert.equal(hasDisallowedTranscriptScript("ghop ghop এর 10 টা stock add করো"), false);

    // Blocked: Punjabi (Gurmukhi & Shahmukhi/Urdu) and other Indic scripts
    assert.equal(hasDisallowedTranscriptScript("ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਪੰਜਾਬੀ"), true);
    assert.equal(hasDisallowedTranscriptScript("ਅੱਜ ਦੀ ਵਿਕਰੀ ਕਿੰਨੀ ਹੋਈ"), true);
    assert.equal(hasDisallowedTranscriptScript("پنجابی ٹرانسکرپشن"), true);
    assert.equal(hasDisallowedTranscriptScript("નમસ્તે ગુજરાતી"), true);
    assert.equal(hasDisallowedTranscriptScript("வணக்கம்"), true);
  });

  it("reports bundled app version as 1.4.7", () => {
    assert.equal(getInitialBundledVersion(), "1.4.7");
  });

  it("avoids duplicate client SSE and early HTTP hedges against Cloudflare Workers that hedge internally", () => {
    const workerText = resolveClientStreamHedgeStrategy({
      baseUrl: "https://buzz-ai.dassusuman2009.workers.dev",
      hasAnyMedia: false,
      preferFirestoreBridge: false,
    });
    assert.deepEqual(workerText.streamDelaysMs, [0]);
    assert.ok(workerText.httpBackupDelayMs >= 4000);

    const workerMedia = resolveClientStreamHedgeStrategy({
      baseUrl: "https://buzz-ai-exp.dassusuman2009.workers.dev",
      hasAnyMedia: true,
      preferFirestoreBridge: false,
    });
    assert.deepEqual(workerMedia.streamDelaysMs, [0]);
    assert.ok(workerMedia.httpBackupDelayMs >= 7000);

    const localExpressText = resolveClientStreamHedgeStrategy({
      baseUrl: "",
      hasAnyMedia: false,
      preferFirestoreBridge: false,
    });
    assert.deepEqual(localExpressText.streamDelaysMs, [0, 1100]);
    assert.equal(localExpressText.httpBackupDelayMs, 2200);

    const bridgeFallback = resolveClientStreamHedgeStrategy({
      baseUrl: "https://buzz-ai.dassusuman2009.workers.dev",
      hasAnyMedia: false,
      preferFirestoreBridge: true,
    });
    assert.equal(bridgeFallback.httpBackupDelayMs, 0);
  });
});
