import test from "node:test";
import assert from "node:assert/strict";
import {
  extractAndStripAiActions,
  stripStreamingJsonTail,
  normalizeActionCandidate,
  inferAddProductFromTurn,
  rewriteFalseSuccessActionReply,
  normalizeAudioMimeType,
  sanitizeTranscriptText,
} from "./aiActionParser";
import {
  isBillOnUdhar,
  getBillUdharBreakdown,
  getReceiptPaymentStatus,
  buildThermalReceiptHtml,
} from "./receiptHelpers";
import {
  resolveUdharPaymentSplit,
  computePartialUdharInputPair,
} from "./firestore/costBatchUtils";
import { computeCenterSquareCrop } from "./imageUtils";

test("Paid -> Put on Udhar -> Print shows UDHAR DUE and never PAID", () => {
  const paidBill = {
    id: "BILL-101",
    date: Date.UTC(2026, 10, 20, 10, 0),
    total: 250,
    isUdhar: false,
    status: "completed" as const,
    items: [{ productId: "p1", name: "Chicken Roll", price: 125, quantity: 2 }],
  };

  assert.equal(isBillOnUdhar(paidBill), false);
  assert.equal(getReceiptPaymentStatus(paidBill).isUdhar, false);
  const paidHtml = buildThermalReceiptHtml(paidBill);
  assert.match(paidHtml, /Shingh Dorjar Mor, Krishnanagar, West Bengal 741101/);
  assert.match(paidHtml, /FSSAI Lic\. No\.: 22825119000308/);
  assert.match(paidHtml, />PAID</);
  assert.match(paidHtml, /Total Paid/i);
  assert.doesNotMatch(paidHtml, /UDHAR DUE/i);

  // User puts the paid bill onto Udhar
  const udharBill = {
    ...paidBill,
    isUdhar: true,
    status: "on_hold" as const,
    customerName: "Ramesh Da",
    customerPhone: "9876543210",
    udhaarNote: "Will pay evening",
  };

  assert.equal(isBillOnUdhar(udharBill), true);
  assert.equal(getReceiptPaymentStatus(udharBill).isUdhar, true);
  const udharHtml = buildThermalReceiptHtml(udharBill);
  assert.match(udharHtml, /UDHAR DUE/i);
  assert.match(udharHtml, /Ramesh Da/);
  assert.match(udharHtml, /9876543210/);
  assert.match(udharHtml, /Will pay evening/);
  assert.doesNotMatch(udharHtml, /Total Paid/i);
  assert.doesNotMatch(udharHtml, />PAID</);

  // User settles the Udhar bill back to Paid
  const settledBill = {
    ...udharBill,
    isUdhar: false,
    status: "completed" as const,
  };
  assert.equal(isBillOnUdhar(settledBill), false);
  const settledHtml = buildThermalReceiptHtml(settledBill);
  assert.match(settledHtml, />PAID</);
  assert.match(settledHtml, /Total Paid/i);
  assert.doesNotMatch(settledHtml, /UDHAR DUE/i);
});

test("Hold Put on Udhar partial payment split (₹150 bill -> ₹100 paid now, ₹50 on Udhar)", () => {
  const split = resolveUdharPaymentSplit(150, 100);
  assert.deepEqual(split, {
    billTotal: 150,
    paidAmount: 100,
    udharAmount: 50,
    isPartialUdhar: true,
  });

  const partialUdharBill = {
    id: "BILL-150",
    date: Date.UTC(2026, 11, 8, 12, 0),
    total: 150,
    isUdhar: true,
    status: "on_hold" as const,
    udharPaidAmount: 100,
    udharAmount: 50,
    customerName: "Suman Das",
    customerPhone: "9123456789",
    udhaarNote: "Paid 100 cash, 50 remaining",
    items: [{ productId: "p2", name: "Egg Roll", price: 50, quantity: 3 }],
  };

  const breakdown = getBillUdharBreakdown(partialUdharBill);
  assert.equal(breakdown.billTotal, 150);
  assert.equal(breakdown.paidAmount, 100);
  assert.equal(breakdown.udharAmount, 50);
  assert.equal(breakdown.isUdhar, true);
  assert.equal(breakdown.isPartialUdhar, true);

  const paymentStatus = getReceiptPaymentStatus(partialUdharBill);
  assert.equal(paymentStatus.isUdhar, true);
  assert.equal(paymentStatus.isPartialUdhar, true);
  assert.equal(paymentStatus.badgeLabel, "PARTIAL UDHAR");
  assert.equal(paymentStatus.paidAmount, 100);
  assert.equal(paymentStatus.udharAmount, 50);

  const html = buildThermalReceiptHtml(partialUdharBill);
  assert.match(html, />PARTIAL UDHAR</);
  assert.match(html, /Bill Total/);
  assert.match(html, /₹150/);
  assert.match(html, /Paid Now/);
  assert.match(html, /₹100/);
  assert.match(html, /Udhar Due/);
  assert.match(html, /₹50/);

  // Entering 999999999 into Paid Now on a ₹5 bill clamps paidInput to "4" and udharInput to "1" (never 999999999 / 0)
  const clampedFiveBill = computePartialUdharInputPair(5, "paid", "999999999", false);
  assert.equal(clampedFiveBill.paidInput, "4");
  assert.equal(clampedFiveBill.udharInput, "1");
  assert.equal(clampedFiveBill.paidAmount, 4);
  assert.equal(clampedFiveBill.udharAmount, 1);
  assert.equal(clampedFiveBill.wasClamped, true);

  // Entering 100 into Paid Now on a ₹150 bill sets paidInput="100", udharInput="50", wasClamped=false
  const valid150Split = computePartialUdharInputPair(150, "paid", "100", false);
  assert.equal(valid150Split.paidInput, "100");
  assert.equal(valid150Split.udharInput, "50");
  assert.equal(valid150Split.paidAmount, 100);
  assert.equal(valid150Split.udharAmount, 50);
  assert.equal(valid150Split.wasClamped, false);

  // Entering 999 into On Udhar on a ₹150 bill clamps udharInput to "149" and paidInput to "1"
  const clampedUdhar150 = computePartialUdharInputPair(150, "udhar", "999", false);
  assert.equal(clampedUdhar150.udharInput, "149");
  assert.equal(clampedUdhar150.paidInput, "1");
  assert.equal(clampedUdhar150.paidAmount, 1);
  assert.equal(clampedUdhar150.udharAmount, 149);
  assert.equal(clampedUdhar150.wasClamped, true);
});

test("Buzz AI parser strips fenced JSON missing type and normalizes quantity -> stock and ₹ price", () => {
  const raw = `Sure! Here is the product:
\`\`\`json
{
  "name": "Pepsi 500ml",
  "price": "₹40",
  "quantity": "15 pcs",
  "category": "cold drinks"
}
\`\`\``;

  const res = extractAndStripAiActions(raw);
  assert.doesNotMatch(res.cleanText, /```|Pepsi 500ml|"quantity"/);
  assert.ok(res.action);
  assert.equal(res.action!.type, "ADD_PRODUCT");
  assert.equal(res.action!.name, "Pepsi 500ml");
  assert.equal(res.action!.price, 40);
  assert.equal(res.action!.stock, 15);
});

test("Buzz AI parser strips bare unfenced JSON so code never leaks into chat bubble", () => {
  const raw = `I have prepared this product for you.
{"name": "Cold Coffee", "price": 60, "qty": 10, "category": "cold drinks"}`;

  const res = extractAndStripAiActions(raw);
  assert.doesNotMatch(res.cleanText, /\{|\}|"qty"|"price"/);
  assert.ok(res.action);
  assert.equal(res.action!.type, "ADD_PRODUCT");
  assert.equal(res.action!.name, "Cold Coffee");
  assert.equal(res.action!.price, 60);
  assert.equal(res.action!.stock, 10);
});

test("stripStreamingJsonTail hides in-progress JSON while SSE chunks stream", () => {
  const partial1 = 'Ready to add **Sprite**. Tap Confirm below:\n```json\n{"name": "Sprite", "pri';
  assert.equal(stripStreamingJsonTail(partial1), "Ready to add **Sprite**. Tap Confirm below:");

  const partial2 = 'Adding product now {"name": "Sprite", "price": 35';
  assert.equal(stripStreamingJsonTail(partial2), "Adding product now");
});

test("inferAddProductFromTurn recovers ADD_PRODUCT when AI claims it added without action block", () => {
  const inferred = inferAddProductFromTurn(
    "add a new product Momo Platter price 120 stock 25",
    "I have added Momo Platter to your catalog!"
  );
  assert.ok(inferred);
  assert.equal(inferred!.type, "ADD_PRODUCT");
  assert.equal(inferred!.name, "Momo Platter");
  assert.equal(inferred!.price, 120);
  assert.equal(inferred!.stock, 25);

  const rewritten = rewriteFalseSuccessActionReply(
    "I have added Momo Platter to your catalog!",
    inferred
  );
  assert.match(rewritten, /Tap \*\*Confirm\*\*/i);
  assert.doesNotMatch(rewritten, /I have added/i);
});

test("normalizeActionCandidate handles CREATE_PRODUCT alias and wrapped action envelopes", () => {
  const wrapped = normalizeActionCandidate({
    action: {
      type: "CREATE_PRODUCT",
      productName: "Fanta",
      mrp: "₹45",
      qty: 12,
    },
  });
  assert.ok(wrapped);
  assert.equal(wrapped!.type, "ADD_PRODUCT");
  assert.equal(wrapped!.name, "Fanta");
  assert.equal(wrapped!.price, 45);
  assert.equal(wrapped!.stock, 12);
});

test("computeCenterSquareCrop keeps full square image and crops exact center for landscape/portrait", () => {
  // Square 800x800 -> full image, resized to maxSize 420
  assert.deepEqual(computeCenterSquareCrop(800, 800, 420), {
    sx: 0,
    sy: 0,
    sw: 800,
    sh: 800,
    outputSize: 420,
  });

  // Small square 300x300 -> full image without upscaling
  assert.deepEqual(computeCenterSquareCrop(300, 300, 420), {
    sx: 0,
    sy: 0,
    sw: 300,
    sh: 300,
    outputSize: 300,
  });

  // Landscape 1920x1080 -> middle 1080x1080 (sx = (1920-1080)/2 = 420)
  assert.deepEqual(computeCenterSquareCrop(1920, 1080, 420), {
    sx: 420,
    sy: 0,
    sw: 1080,
    sh: 1080,
    outputSize: 420,
  });

  // Portrait 1080x1920 -> middle 1080x1080 (sy = 420)
  assert.deepEqual(computeCenterSquareCrop(1080, 1920, 420), {
    sx: 0,
    sy: 420,
    sw: 1080,
    sh: 1080,
    outputSize: 420,
  });
});

test("normalizeAudioMimeType and sanitizeTranscriptText clean voice payloads", () => {
  assert.equal(normalizeAudioMimeType("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(normalizeAudioMimeType("audio/x-m4a"), "audio/mp4");
  assert.equal(normalizeAudioMimeType(""), "audio/webm");

  assert.equal(
    sanitizeTranscriptText('Transcript: "আজকে [silence] 10 টা stock add করো"'),
    "আজকে 10 টা stock add করো"
  );
});

test("normalizeActionCandidate maps udhar/udhaar ADD_EXPENSE category to borrow (Udhar ledger)", () => {
  const udharAction = normalizeActionCandidate({
    type: "ADD_EXPENSE",
    description: "Rahul Milk Udhar",
    amount: 50,
    category: "udhar",
  });
  assert.ok(udharAction);
  assert.equal(udharAction!.type, "ADD_EXPENSE");
  assert.equal(udharAction!.category, "borrow");

  const udhaarAction = normalizeActionCandidate({
    type: "ADD_EXPENSE",
    description: "Rohan Udhaar",
    amount: 120,
    category: "udhaar",
  });
  assert.ok(udhaarAction);
  assert.equal(udhaarAction!.category, "borrow");
});

