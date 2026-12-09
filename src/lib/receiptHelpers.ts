import type { Bill } from "./firestoreHooks";
import { formatPrice } from "./utils";

/**
 * Authoritative check for whether a bill is currently on Udhar (unpaid credit).
 * Supports both modern boolean `isUdhar` and legacy `status === 'on_udhar'`.
 */
export function isBillOnUdhar(bill: Partial<Bill> | null | undefined): boolean {
  if (!bill) return false;
  return Boolean(bill.isUdhar || (bill.status as string) === "on_udhar");
}

export interface BillUdharBreakdown {
  billTotal: number;
  paidAmount: number;
  udharAmount: number;
  isUdhar: boolean;
  isPartialUdhar: boolean;
}

/**
 * Resolves the exact paid vs. unpaid Udhar split for any bill.
 * - For normal paid bills: `paidAmount = billTotal`, `udharAmount = 0`.
 * - For 100% Udhar bills: `paidAmount = 0`, `udharAmount = billTotal`.
 * - For partial-payment Udhar bills (e.g. ₹150 total, ₹100 paid, ₹50 Udhar):
 *   `paidAmount = 100`, `udharAmount = 50`, `isPartialUdhar = true`.
 */
export function getBillUdharBreakdown(
  bill: Partial<Bill> | null | undefined
): BillUdharBreakdown {
  const billTotal = Math.max(0, Math.round((Number(bill?.total) || 0) * 100) / 100);
  const udhar = isBillOnUdhar(bill);
  if (!udhar || billTotal <= 0) {
    return {
      billTotal,
      paidAmount: billTotal,
      udharAmount: 0,
      isUdhar: false,
      isPartialUdhar: false,
    };
  }

  const rawPaid = Number((bill as any)?.udharPaidAmount);
  const rawUdhar = Number((bill as any)?.udharAmount);
  let paidAmount = 0;

  if (Number.isFinite(rawPaid) && rawPaid > 0 && rawPaid < billTotal) {
    paidAmount = Math.round(rawPaid * 100) / 100;
  } else if (Number.isFinite(rawUdhar) && rawUdhar > 0 && rawUdhar < billTotal) {
    paidAmount = Math.max(0, Math.round((billTotal - rawUdhar) * 100) / 100);
  }

  const udharAmount = Math.max(0, Math.round((billTotal - paidAmount) * 100) / 100);
  const isPartialUdhar = paidAmount > 0 && udharAmount > 0;

  return {
    billTotal,
    paidAmount,
    udharAmount,
    isUdhar: true,
    isPartialUdhar,
  };
}

export interface ReceiptPaymentStatus {
  isUdhar: boolean;
  isPartialUdhar: boolean;
  isOnHold: boolean;
  paidAmount: number;
  udharAmount: number;
  badgeLabel: string;
  escPosStatusLabel: string;
  totalLabel: string;
  escPosTotalLabel: string;
  statusClass: "status-outline" | "status-solid";
}

export function getReceiptPaymentStatus(
  bill: Partial<Bill> | null | undefined
): ReceiptPaymentStatus {
  const breakdown = getBillUdharBreakdown(bill);
  const onHold = !breakdown.isUdhar && bill?.status === "on_hold";

  if (breakdown.isUdhar) {
    return {
      isUdhar: true,
      isPartialUdhar: breakdown.isPartialUdhar,
      isOnHold: false,
      paidAmount: breakdown.paidAmount,
      udharAmount: breakdown.udharAmount,
      badgeLabel: breakdown.isPartialUdhar ? "PARTIAL UDHAR" : "UDHAR DUE",
      escPosStatusLabel: breakdown.isPartialUdhar ? "PARTIAL UDHAR" : "UDHAR (UNPAID)",
      totalLabel: "Udhar Due",
      escPosTotalLabel: "UDHAR DUE",
      statusClass: "status-outline",
    };
  }

  if (onHold) {
    return {
      isUdhar: false,
      isPartialUdhar: false,
      isOnHold: true,
      paidAmount: 0,
      udharAmount: 0,
      badgeLabel: "ON HOLD",
      escPosStatusLabel: "ON HOLD",
      totalLabel: "Hold Total",
      escPosTotalLabel: "HOLD TOTAL",
      statusClass: "status-outline",
    };
  }

  return {
    isUdhar: false,
    isPartialUdhar: false,
    isOnHold: false,
    paidAmount: breakdown.billTotal,
    udharAmount: 0,
    badgeLabel: "PAID",
    escPosStatusLabel: "PAID",
    totalLabel: "Total Paid",
    escPosTotalLabel: "TOTAL PAID",
    statusClass: "status-solid",
  };
}

export function formatReceiptDateDMY(timestamp: number | string | Date): string {
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

/**
 * Pure HTML builder for 58mm/80mm thermal receipt printing (Web iframe & Android PrintManager).
 * Always reflects the live Udhar / Hold / Paid status of the provided bill.
 */
export function buildThermalReceiptHtml(bill: Bill): string {
  const escapeHtml = (val: unknown) =>
    String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const dateStr = formatReceiptDateDMY(bill.date);
  const timeStr = new Date(bill.date).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const shortId = bill.id?.slice(-6).toUpperCase() || "000000";
  const items = Array.isArray(bill.items) ? bill.items : [];
  const totalUnits = items.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0);
  const itemsSubtotal = items.reduce(
    (sum, i) => sum + (Number(i.quantity) || 0) * (Number(i.price) || 0),
    0
  );
  const discountAmount = Math.max(0, Number((bill as any).discount) || 0);
  const cashierName = String((bill as any).userName || (bill as any).billerName || "").trim();
  const paymentStatus = getReceiptPaymentStatus(bill);

  const rowsHtml = items
    .map((item) => {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.price) || 0;
      const lineTotal = formatPrice(qty * price);
      const safeName = escapeHtml(item.name || "Item");
      return `
          <tr>
            <td class="item-name">
              <div class="item-title">${safeName}</div>
              <div class="item-sub">${qty} × ₹${formatPrice(price)}</div>
            </td>
            <td class="item-qty"><span class="qty-pill">${qty}</span></td>
            <td class="item-amt">₹${lineTotal}</td>
          </tr>
        `;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>SmartRooti Receipt #${shortId}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 3mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      background: #ffffff;
      color: #000000;
      width: 100%;
      max-width: 76mm;
      margin: 0 auto;
      padding: 8px 4px 20px;
      font-size: 11.5px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .mono {
      font-family: 'JetBrains Mono', 'SFMono-Regular', Consolas, 'Courier New', monospace;
      font-variant-numeric: tabular-nums;
    }
    .header {
      text-align: center;
      padding-bottom: 10px;
      margin-bottom: 10px;
      border-bottom: 2px solid #000;
    }
    .brand {
      font-size: 22px;
      font-weight: 900;
      letter-spacing: -0.4px;
      line-height: 1.1;
    }
    .sub-pill {
      display: inline-block;
      margin-top: 4px;
      padding: 2px 8px;
      border: 1px solid #000;
      border-radius: 999px;
      font-size: 8.5px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 1.2px;
    }
    .meta-box {
      border: 1.25px solid #000;
      border-radius: 6px;
      padding: 7px 9px;
      margin-bottom: 10px;
      background: #fafafa;
    }
    .meta-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 5px;
      margin-bottom: 5px;
      border-bottom: 1px dashed #666;
    }
    .receipt-id {
      font-size: 13px;
      font-weight: 800;
    }
    .status-solid {
      background: #000;
      color: #fff;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.8px;
    }
    .status-outline {
      border: 1.5px solid #000;
      color: #000;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.8px;
    }
    .meta-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 10.5px;
      margin-bottom: 2px;
    }
    .meta-row:last-child {
      margin-bottom: 0;
    }
    .meta-label {
      color: #444;
      font-weight: 600;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 10px;
    }
    th {
      font-size: 9.5px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      border-top: 1.5px solid #000;
      border-bottom: 1.5px solid #000;
      padding: 5px 0;
      text-align: left;
    }
    th.qty { text-align: center; width: 38px; }
    th.amt { text-align: right; width: 74px; }
    td {
      padding: 6px 0;
      vertical-align: top;
      border-bottom: 1px dotted #999;
    }
    tr:last-child td {
      border-bottom: none;
    }
    td.item-name {
      padding-right: 6px;
      word-break: break-word;
    }
    .item-title {
      font-weight: 700;
      font-size: 11.5px;
      line-height: 1.25;
    }
    .item-sub {
      font-size: 9.5px;
      color: #444;
      margin-top: 1px;
      font-family: 'JetBrains Mono', monospace;
    }
    td.item-qty {
      text-align: center;
      padding-top: 6px;
    }
    .qty-pill {
      display: inline-block;
      min-width: 22px;
      padding: 1px 5px;
      border: 1px solid #888;
      border-radius: 4px;
      font-size: 10.5px;
      font-weight: 700;
      font-family: 'JetBrains Mono', monospace;
    }
    td.item-amt {
      text-align: right;
      font-weight: 800;
      font-size: 11.5px;
      white-space: nowrap;
      font-family: 'JetBrains Mono', monospace;
    }
    .summary {
      border-top: 1.5px dashed #000;
      padding-top: 7px;
    }
    .sum-row {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      margin-bottom: 3px;
    }
    .grand-box {
      margin-top: 6px;
      padding: 8px 10px;
      border: 2px solid #000;
      border-radius: 6px;
      background: #f2f2f2;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .grand-label {
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.4px;
      text-transform: uppercase;
    }
    .grand-val {
      font-size: 17px;
      font-weight: 900;
    }
    .footer {
      text-align: center;
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px dashed #666;
    }
    .thanks {
      font-size: 11px;
      font-weight: 800;
    }
    .foot-meta {
      font-size: 9px;
      color: #444;
      margin-top: 3px;
    }
    .fssai {
      font-size: 9.5px;
      font-weight: 800;
      color: #111;
      margin-top: 4px;
      letter-spacing: 0.2px;
    }
    .shop-address {
      font-size: 9px;
      font-weight: 600;
      color: #333;
      margin-top: 3px;
      line-height: 1.3;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">SmartRooti</div>
    <div class="shop-address">Shingh Dorjar Mor, Krishnanagar, West Bengal 741101</div>
    <div class="sub-pill">Official Sales Receipt</div>
    <div class="fssai mono">FSSAI Lic. No.: 22825119000308</div>
  </div>
  <div class="meta-box">
    <div class="meta-top">
      <span class="receipt-id mono">#${shortId}</span>
      <span class="${paymentStatus.statusClass}">${paymentStatus.badgeLabel}</span>
    </div>
    <div class="meta-row"><span class="meta-label">Date &amp; Time</span><span class="mono">${dateStr} · ${timeStr}</span></div>
    <div class="meta-row"><span class="meta-label">Items</span><span class="mono">${items.length} (${totalUnits} units)</span></div>
    ${cashierName ? `<div class="meta-row"><span class="meta-label">Billed By</span><strong>${escapeHtml(cashierName)}</strong></div>` : ""}
    ${bill.customerName ? `<div class="meta-row"><span class="meta-label">Customer</span><strong>${escapeHtml(bill.customerName)}</strong></div>` : ""}
    ${bill.customerPhone ? `<div class="meta-row"><span class="meta-label">Phone</span><span class="mono">${escapeHtml(bill.customerPhone)}</span></div>` : ""}
    ${paymentStatus.isUdhar && bill.udhaarNote ? `<div class="meta-row"><span class="meta-label">Note</span><span>${escapeHtml(bill.udhaarNote)}</span></div>` : ""}
  </div>
  <table>
    <thead>
      <tr>
        <th>Item Details</th>
        <th class="qty">Qty</th>
        <th class="amt">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
  <div class="summary">
    ${discountAmount > 0 ? `<div class="sum-row"><span>Items Subtotal</span><span class="mono">₹${formatPrice(itemsSubtotal)}</span></div>` : ""}
    ${discountAmount > 0 ? `<div class="sum-row"><span>Discount</span><span class="mono">-₹${formatPrice(discountAmount)}</span></div>` : ""}
    <div class="sum-row"><span>Total Quantity</span><span class="mono">${totalUnits} units</span></div>
    ${paymentStatus.isPartialUdhar ? `<div class="sum-row"><span>Bill Total</span><span class="mono">₹${formatPrice(bill.total)}</span></div>` : ""}
    ${paymentStatus.isPartialUdhar ? `<div class="sum-row"><span>Paid Now</span><span class="mono">₹${formatPrice(paymentStatus.paidAmount)}</span></div>` : ""}
    <div class="grand-box">
      <span class="grand-label">${paymentStatus.totalLabel}</span>
      <span class="grand-val mono">₹${formatPrice(paymentStatus.isUdhar ? paymentStatus.udharAmount : bill.total)}</span>
    </div>
  </div>
  <div class="footer">
    <div class="thanks">Thank you for shopping with SmartRooti!</div>
    <div class="foot-meta mono">Receipt #${shortId} · Please keep for your records</div>
  </div>
</body>
</html>`;
}

