import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeLatexAndMathFormatting } from "./geminiApi";
import { normalizeAndDedupeBills } from "./BillsContext";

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
});
