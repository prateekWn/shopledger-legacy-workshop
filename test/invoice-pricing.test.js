'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');
const tax = require('../lib/tax');

function orderLine(overrides) {
  return Object.assign({
    id: 1,
    sku: 'SKU-1',
    name: 'Test item',
    hsn: '1006',
    price: 100,
    qty: 1
  }, overrides || {});
}

function orderFromBilledItems(items, coupon) {
  const billed = pricing.computeTotals(items, coupon || '');
  return {
    id: 9001,
    date: '05/12/2026',
    customer: 'In-memory characterization customer',
    status: 'completed',
    coupon: coupon || '',
    items: items,
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  };
}

test('HSN 1006 resolves to 5% GST', function () {
  assert.equal(tax.getRateForItem({ hsn: '1006' }), 0.05);
});

test('HSN 0713 resolves to 5% GST', function () {
  assert.equal(tax.getRateForItem({ hsn: '0713' }), 0.05);
});

test('HSN 0405 resolves to 12% GST', function () {
  assert.equal(tax.getRateForItem({ hsn: '0405' }), 0.12);
});

test('HSN 0902 resolves to 18% GST', function () {
  assert.equal(tax.getRateForItem({ hsn: '0902' }), 0.18);
});

test('unmapped HSN uses the configured default GST rate', function () {
  assert.equal(tax.getRateForItem({ hsn: '9999' }), 0.18);
});

test('explicit decimal gstRate takes precedence over HSN', function () {
  assert.equal(tax.getRateForItem({ hsn: '1006', gstRate: 0.12 }), 0.12);
});

test('explicit percentage gstRate is converted to a decimal rate', function () {
  assert.equal(tax.getRateForItem({ hsn: '1006', gstRate: 12 }), 0.12);
});

test('CGST/SGST split gives a rounding remainder to SGST', function () {
  assert.deepEqual(tax.splitCgstSgst(5.01), { cgst: 2.51, sgst: 2.5 });
});

test('coupon codes are trimmed and uppercased', function () {
  assert.equal(coupons.normalizeCode('  save10  '), 'SAVE10');
});

test('empty coupon validates as no discount', function () {
  assert.deepEqual(coupons.validate('', 0), { valid: true, code: '', discount: 0 });
});

test('SAVE10 is valid at its minimum subtotal', function () {
  const result = coupons.validate('SAVE10', 500);
  assert.equal(result.valid, true);
  assert.equal(result.discount, 50);
});

test('SAVE10 is rejected below its minimum subtotal', function () {
  const result = coupons.validate('SAVE10', 499);
  assert.equal(result.valid, false);
  assert.match(result.error, /minimum order subtotal/);
});

test('expired DIWALI20 coupon is rejected', function () {
  const result = coupons.validate('DIWALI20', 1500);
  assert.deepEqual(result, { valid: false, error: 'Coupon DIWALI20 has expired' });
});

test('unknown coupon is rejected', function () {
  const result = coupons.validate('NOT-A-COUPON', 1000);
  assert.deepEqual(result, { valid: false, error: 'Invalid coupon code: NOT-A-COUPON' });
});

test('SAVE10 discount is capped at ₹150 by ledger pricing', function () {
  assert.equal(coupons.calculateDiscount(3000, 'SAVE10'), 150);
});

test('WELCOME discount is capped at ₹100 by ledger pricing', function () {
  assert.equal(coupons.calculateDiscount(3000, 'WELCOME'), 100);
});

test('FLAT50 applies a ₹50 ledger discount to a qualifying subtotal', function () {
  assert.equal(coupons.calculateDiscount(500, 'FLAT50'), 50);
});

test('pricing subtotal rounds the multiplied line amount to cents', function () {
  assert.equal(pricing.subtotal([{ price: 2.335, qty: 3 }]), 7.01);
});

test('pricing apportions a coupon before applying each HSN GST rate', function () {
  const items = [
    orderLine({ id: 1, hsn: '1006', price: 400, qty: 1 }),
    orderLine({ id: 2, hsn: '0902', price: 100, qty: 1 })
  ];
  const billed = pricing.computeTotals(items, 'WELCOME');

  assert.deepEqual(
    { subtotal: billed.subtotal, discount: billed.discount, tax: billed.tax, cgst: billed.cgst, sgst: billed.sgst, total: billed.total },
    { subtotal: 500, discount: 25, tax: 36.1, cgst: 18.05, sgst: 18.05, total: 511.1 }
  );
  assert.deepEqual(
    billed.lines.map(function (line) { return { discount: line.discount, taxable: line.taxable, gstPercent: line.gstPercent, tax: line.tax }; }),
    [
      { discount: 20, taxable: 380, gstPercent: 5, tax: 19 },
      { discount: 5, taxable: 95, gstPercent: 18, tax: 17.1 }
    ]
  );
});

test('invoice totals and GST breakdown match the billed order', function () {
  const items = [orderLine({ hsn: '1006', price: 640, qty: 3 })];
  const billed = pricing.computeTotals(items, 'SAVE10');
  const printed = invoice.computeInvoiceFigures({ items: items, coupon: 'SAVE10' });

  assert.deepEqual(
    { subtotal: billed.subtotal, discount: billed.discount, tax: billed.tax, cgst: billed.cgst, sgst: billed.sgst, total: billed.total },
    { subtotal: 1920, discount: 150, tax: 88.5, cgst: 44.25, sgst: 44.25, total: 1858.5 }
  );
  assert.deepEqual(
    { subtotal: printed.subtotal, discount: printed.discount, tax: printed.tax, cgst: printed.cgst, sgst: printed.sgst, total: printed.total, rate: printed.rows[0].gstPercent, lineTax: printed.rows[0].lineTax },
    { subtotal: 1920, discount: 150, tax: 88.5, cgst: 44.25, sgst: 44.25, total: 1858.5, rate: 5, lineTax: 88.5 }
  );
});
test('invoice follows billed coupon caps and calculates GST after discount', function () {
  const items = [orderLine({ hsn: '0902', price: 3000 })];
  const billed = pricing.computeTotals(items, 'SAVE10');
  const printed = invoice.computeInvoiceFigures({ items: items, coupon: 'SAVE10' });

  assert.deepEqual(
    { subtotal: billed.subtotal, discount: billed.discount, tax: billed.tax, cgst: billed.cgst, sgst: billed.sgst, total: billed.total },
    { subtotal: 3000, discount: 150, tax: 513, cgst: 256.5, sgst: 256.5, total: 3363 }
  );
  assert.deepEqual(
    { subtotal: printed.subtotal, discount: printed.discount, tax: printed.tax, cgst: printed.cgst, sgst: printed.sgst, total: printed.total, rate: printed.rows[0].gstPercent, lineTax: printed.rows[0].lineTax },
    { subtotal: 3000, discount: 150, tax: 513, cgst: 256.5, sgst: 256.5, total: 3363, rate: 18, lineTax: 513 }
  );
});

test('GST reconciliation matches the invoice to the stored billed totals', function () {
  const items = [orderLine({ hsn: '0902', price: 3000 })];
  const order = orderFromBilledItems(items, 'SAVE10');
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.totalChecked, 1);
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.deepEqual(
    { ledgerTax: result.rows[0].ledgerTax, invoiceTax: result.rows[0].invoiceTax, ledgerTotal: result.rows[0].ledgerTotal, invoiceTotal: result.rows[0].invoiceTotal, delta: result.rows[0].delta, matched: result.rows[0].matched },
    { ledgerTax: 513, invoiceTax: 513, ledgerTotal: 3363, invoiceTotal: 3363, delta: 0, matched: true }
  );
});
test('GST reconciliation excludes cancelled orders', function () {
  const cancelled = orderFromBilledItems([orderLine({ hsn: '1006', price: 100 })], '');
  cancelled.status = 'cancelled';
  const result = reports.getGstReconciliation({ orders: [cancelled] });

  assert.deepEqual(result, { totalChecked: 0, mismatchCount: 0, totalDelta: 0, rows: [] });
});
