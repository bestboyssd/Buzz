import { formatPrice } from '../../lib/utils';

export function triggerIsolatedZReportPrint(zReportData: any): boolean {
  try {
    const existingFrame = document.getElementById('smartpos-zreport-print-iframe') as HTMLIFrameElement | null;
    if (existingFrame && existingFrame.parentNode) {
      existingFrame.parentNode.removeChild(existingFrame);
    }

    const iframe = document.createElement('iframe');
    iframe.id = 'smartpos-zreport-print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0.01';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const escapeHtml = (str: any) =>
      String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const fmtSigned = (val: number) => {
      const n = Number(val) || 0;
      if (n < 0) return `-₹${formatPrice(Math.abs(n))}`;
      if (n > 0) return `+₹${formatPrice(n)}`;
      return `₹${formatPrice(0)}`;
    };

    const itemsSubtotal =
      Number(zReportData.itemsSubtotalSum) > 0
        ? Number(zReportData.itemsSubtotalSum)
        : (Number(zReportData.grossSales) || 0) + (Number(zReportData.totalDiscount) || 0);

    const itemsRows = (Array.isArray(zReportData.soldItems) ? zReportData.soldItems : [])
      .map(
        (it: any) => `
        <tr>
          <td class="name">
            <div>${escapeHtml(it.name)}</div>
            <div class="sub">Sell ₹${formatPrice(it.unitSellPrice || 0)} · ${
              Number(it.unitBuyCost) > 0
                ? `Buy ₹${formatPrice(it.unitBuyCost)}`
                : 'No buy price'
            }</div>
          </td>
          <td class="qty">${Number(it.qty) || 0}×</td>
          <td class="amt">
            <div>₹${formatPrice(it.revenue || 0)}</div>
            <div class="sub">${
              Number(it.unitBuyCost) > 0 ? fmtSigned(it.profit || 0) : '—'
            }</div>
          </td>
        </tr>`
      )
      .join('');

    const cashierRows = (Array.isArray(zReportData.cashiers) ? zReportData.cashiers : [])
      .map(
        (c: any) => `
        <tr>
          <td class="name">
            <div>${escapeHtml(c.name)}</div>
            <div class="sub">${Number(c.bills) || 0} bill${(Number(c.bills) || 0) === 1 ? '' : 's'}</div>
          </td>
          <td class="amt">
            <div>₹${formatPrice(c.sales || 0)}</div>
            <div class="sub">Profit ${fmtSigned(c.profit || 0)}</div>
          </td>
        </tr>`
      )
      .join('');

    const expenseRows = (Array.isArray(zReportData.dayOutlayItems) ? zReportData.dayOutlayItems : [])
      .map(
        (exp: any) => `
        <tr>
          <td class="name">
            <div>${escapeHtml(exp.title)}</div>
            <div class="sub">${escapeHtml(exp.category)}${exp.time ? ` · ${escapeHtml(exp.time)}` : ''}</div>
          </td>
          <td class="amt">-₹${formatPrice(exp.amount || 0)}</td>
        </tr>`
      )
      .join('');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>SmartRooti Z-Report - ${escapeHtml(zReportData.dateLabel)}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 2.5mm;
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
      padding: 8px 6px 18px;
      font-size: 11px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      text-align: center;
      padding-bottom: 10px;
      border-bottom: 2px solid #000;
      margin-bottom: 9px;
    }
    .brand {
      font-size: 21px;
      font-weight: 900;
      letter-spacing: -0.02em;
      line-height: 1.1;
      color: #000;
    }
    .doc-badge {
      display: inline-block;
      margin-top: 5px;
      padding: 2px 8px;
      border: 1.25px solid #000;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
    }
    .date-line {
      font-size: 12px;
      font-weight: 800;
      margin-top: 6px;
    }
    .hours-line {
      font-size: 10px;
      color: #222;
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      margin-bottom: 8px;
    }
    .kpi-box {
      border: 1.5px solid #000;
      border-radius: 6px;
      padding: 7px 8px;
    }
    .kpi-box.filled {
      background: #000;
      color: #fff;
    }
    .kpi-label {
      font-size: 8.5px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      opacity: 0.85;
    }
    .kpi-value {
      font-size: 15px;
      font-weight: 900;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
      line-height: 1.15;
    }
    .stats-strip {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      border: 1px solid #000;
      border-radius: 6px;
      margin-bottom: 10px;
      overflow: hidden;
    }
    .stat-cell {
      padding: 5px 3px;
      text-align: center;
      border-right: 1px dashed #666;
    }
    .stat-cell:last-child {
      border-right: none;
    }
    .stat-k {
      font-size: 8px;
      font-weight: 700;
      text-transform: uppercase;
      color: #333;
      letter-spacing: 0.04em;
    }
    .stat-v {
      font-size: 11px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      margin-top: 1px;
    }
    .section {
      padding-bottom: 8px;
      border-bottom: 1px dashed #000;
      margin-bottom: 8px;
    }
    .section-title {
      font-size: 9.5px;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      margin-bottom: 5px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 11px;
      margin-bottom: 3.5px;
      gap: 6px;
    }
    .row .lbl {
      color: #222;
    }
    .row .val {
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .row-strong {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 12px;
      font-weight: 900;
      border-top: 1px solid #000;
      padding-top: 5px;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .pending-box {
      border: 1px dashed #000;
      border-radius: 6px;
      padding: 6px 8px;
      margin-bottom: 8px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      font-size: 9px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      border-top: 1px solid #000;
      border-bottom: 1px solid #000;
      padding: 4px 0;
      text-align: left;
    }
    th.qty { text-align: center; width: 32px; }
    th.amt { text-align: right; width: 76px; }
    td {
      padding: 4.5px 0;
      vertical-align: top;
      border-bottom: 1px dotted #999;
      font-size: 11px;
    }
    tr:last-child td {
      border-bottom: none;
    }
    td.name {
      font-weight: 700;
      padding-right: 6px;
      word-break: break-word;
    }
    td.qty {
      text-align: center;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    td.amt {
      text-align: right;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .sub {
      font-size: 9.5px;
      font-weight: 500;
      color: #444;
      margin-top: 1px;
    }
    .sig-row {
      margin-top: 14px;
      padding-top: 16px;
      border-top: 1px solid #000;
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      font-weight: 700;
      color: #222;
    }
    .footer {
      text-align: center;
      font-size: 9.5px;
      margin-top: 10px;
      padding-top: 7px;
      border-top: 1px dashed #000;
      color: #222;
    }
    .footer .f-brand {
      font-weight: 900;
      font-size: 10.5px;
      letter-spacing: 0.05em;
      margin-bottom: 2px;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">SmartRooti</div>
    <div class="doc-badge">Daily Z-Report · Shift Closing</div>
    <div class="date-line">${escapeHtml(zReportData.dateLabel)}</div>
    <div class="hours-line">${
      zReportData.completedBillsCount > 0
        ? `Shift Hours: ${escapeHtml(zReportData.firstBillTime)} – ${escapeHtml(zReportData.lastBillTime)}`
        : 'No completed bills recorded'
    }</div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-box filled">
      <div class="kpi-label">${(zReportData.netShiftProfit || 0) >= 0 ? 'Final Profit' : 'Net Loss'}</div>
      <div class="kpi-value">${fmtSigned(zReportData.netShiftProfit || 0)}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">Cash In Drawer</div>
      <div class="kpi-value">₹${formatPrice(zReportData.expectedCashInDrawer || 0)}</div>
    </div>
  </div>

  <div class="stats-strip">
    <div class="stat-cell">
      <div class="stat-k">Bills</div>
      <div class="stat-v">${zReportData.completedBillsCount || 0}</div>
    </div>
    <div class="stat-cell">
      <div class="stat-k">Units</div>
      <div class="stat-v">${zReportData.totalUnitsSold || 0}</div>
    </div>
    <div class="stat-cell">
      <div class="stat-k">Avg Bill</div>
      <div class="stat-v">₹${formatPrice(zReportData.avgBillValue || 0)}</div>
    </div>
    <div class="stat-cell">
      <div class="stat-k">Margin</div>
      <div class="stat-v">${Number(zReportData.grossMarginPctDay) || 0}%</div>
    </div>
  </div>

  <div class="section">
    <div class="section-title"><span>Financial Ledger</span></div>
    ${
      Number(zReportData.totalDiscount) > 0
        ? `<div class="row"><span class="lbl">Gross Item Sales</span><span class="val">₹${formatPrice(itemsSubtotal)}</span></div>
           <div class="row"><span class="lbl">Discounts Given</span><span class="val">-₹${formatPrice(zReportData.totalDiscount)}</span></div>`
        : ''
    }
    <div class="row"><span class="lbl">Net Collected Sales (${zReportData.completedBillsCount || 0} bills)</span><span class="val">₹${formatPrice(zReportData.grossSales || 0)}</span></div>
    <div class="row"><span class="lbl">Item Buy Cost (COGS)</span><span class="val">-₹${formatPrice(zReportData.shiftCogs || 0)}</span></div>
    <div class="row"><span class="lbl">Gross Product Profit</span><span class="val">${fmtSigned(zReportData.grossProductProfitDay || 0)}</span></div>
    <div class="row"><span class="lbl">Shop Expenses (${(zReportData.dayOutlayItems || []).length})</span><span class="val">-₹${formatPrice(zReportData.dayOtherCosts || 0)}</span></div>
    <div class="row-strong">
      <span>${(zReportData.netShiftProfit || 0) >= 0 ? 'NET SHIFT PROFIT' : 'NET SHIFT LOSS'}</span>
      <span>${fmtSigned(zReportData.netShiftProfit || 0)}</span>
    </div>
  </div>

  ${
    zReportData.udharBillsCount > 0 || zReportData.heldBillsCount > 0
      ? `<div class="pending-box">
          <div class="section-title"><span>Pending / Non-Drawer</span></div>
          ${zReportData.udharBillsCount > 0 ? `<div class="row"><span class="lbl">Unpaid Udhar (${zReportData.udharBillsCount})</span><span class="val">₹${formatPrice(zReportData.udharBillsTotal || 0)}</span></div>` : ''}
          ${zReportData.heldBillsCount > 0 ? `<div class="row"><span class="lbl">Bills On Hold (${zReportData.heldBillsCount})</span><span class="val">₹${formatPrice(zReportData.heldBillsTotal || 0)}</span></div>` : ''}
        </div>`
      : ''
  }

  ${
    cashierRows
      ? `<div class="section">
          <div class="section-title"><span>Staff Performance</span><span>${(zReportData.cashiers || []).length} staff</span></div>
          <table>
            <tbody>${cashierRows}</tbody>
          </table>
        </div>`
      : ''
  }

  ${
    itemsRows
      ? `<div class="section">
          <div class="section-title"><span>Items Sold</span><span>${(zReportData.soldItems || []).length} SKUs</span></div>
          <table>
            <thead>
              <tr><th>Item</th><th class="qty">Qty</th><th class="amt">Sales / Net</th></tr>
            </thead>
            <tbody>${itemsRows}</tbody>
          </table>
        </div>`
      : ''
  }

  ${
    expenseRows
      ? `<div class="section">
          <div class="section-title"><span>Shop Expenses</span><span>-₹${formatPrice(zReportData.dayOtherCosts || 0)}</span></div>
          <table>
            <tbody>${expenseRows}</tbody>
          </table>
        </div>`
      : ''
  }

  <div class="sig-row">
    <span>Cashier Sign: ________</span>
    <span>Verified By: ________</span>
  </div>

  <div class="footer">
    <div class="f-brand">SmartRooti POS</div>
    <div>Printed ${escapeHtml(new Date().toLocaleString())}</div>
  </div>
</body>
</html>`;

    const androidBridge = typeof window !== 'undefined' ? (window as any).AndroidExporter : null;
    if (androidBridge && typeof androidBridge.printHtml === 'function') {
      try {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
        return Boolean(
          androidBridge.printHtml(
            `Z_Report_${String(zReportData.dateLabel || 'Today').replace(/\s+/g, '_')}`,
            html
          )
        );
      } catch (e) {
        console.warn('Android native print bridge fallback:', e);
      }
    }

    const docRef = iframe.contentWindow?.document || iframe.contentDocument;
    if (!docRef || !iframe.contentWindow) {
      window.print();
      return true;
    }

    docRef.open();
    docRef.write(html);
    docRef.close();

    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch {
      try {
        window.print();
      } catch {}
    }
    return true;
  } catch (err) {
    console.warn('Z-Report iframe print fallback:', err);
    try {
      window.print();
      return true;
    } catch {
      return false;
    }
  }
}
