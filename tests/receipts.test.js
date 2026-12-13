const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadPrinterService() {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'PrinterService.html'), 'utf8');
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'PrinterService.html must contain script');

  const windowObj = {
    location: { href: '' },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    matchMedia: () => ({ matches: false }),
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    localStorage: {
      _map: {},
      getItem(k) { return Object.prototype.hasOwnProperty.call(this._map, k) ? this._map[k] : null; },
      setItem(k, v) { this._map[k] = String(v); }
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const sandbox = vm.createContext({
    window: windowObj,
    navigator: windowObj.navigator,
    document: {
      documentElement: { style: { setProperty() {} } },
      addEventListener() {},
      removeEventListener() {}
    },
    btoa: windowObj.btoa,
    console,
    Uint8Array,
    Error,
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Boolean,
    Object,
    parseInt
  });

  vm.runInContext(scriptMatch[1], sandbox, { filename: 'PrinterService.html' });
  return windowObj.TBKPrinterService;
}

/**
 * Decodes ESC/POS bytes into individual lines & tracks exact visual cell count per line
 * (including 2x wide double-width GS ! characters) to guarantee zero 58mm/80mm overflow.
 */
function inspectEscPosLines(bytes) {
  const lines = [];
  let currentText = '';
  let currentVisualCols = 0;
  let widthMult = 1;
  let heightMult = 1;
  let bold = false;
  let align = 0;
  let maxVisualCols = 0;
  const stylesObserved = [];

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x1b && i + 1 < bytes.length) {
      const cmd = bytes[i + 1];
      if (cmd === 0x40) { // ESC @
        widthMult = 1; heightMult = 1; bold = false; align = 0;
        i += 1; continue;
      }
      if ((cmd === 0x61 || cmd === 0x45 || cmd === 0x64) && i + 2 < bytes.length) {
        if (cmd === 0x61) align = bytes[i + 2];
        if (cmd === 0x45) bold = Boolean(bytes[i + 2]);
        i += 2; continue;
      }
    }
    if (b === 0x1d && i + 2 < bytes.length && bytes[i + 1] === 0x21) {
      const n = bytes[i + 2];
      widthMult = ((n >> 4) & 0x07) + 1;
      heightMult = (n & 0x07) + 1;
      stylesObserved.push({ widthMult, heightMult, bold, align });
      i += 2; continue;
    }
    if (b === 0x0a) {
      lines.push({ text: currentText, visualCols: currentVisualCols, lineBoldStart: bold });
      if (currentVisualCols > maxVisualCols) maxVisualCols = currentVisualCols;
      currentText = '';
      currentVisualCols = 0;
      continue;
    }
    if (b >= 32 && b <= 126) {
      if (currentText.length === 0) lines._firstCharBold = bold;
      currentText += String.fromCharCode(b);
      currentVisualCols += widthMult;
    }
  }
  return {
    lines,
    maxVisualCols,
    stylesObserved,
    finalStateReset: widthMult === 1 && heightMult === 1 && bold === false && align === 0
  };
}

describe('Customer & Kitchen Thermal Receipt Layout Optimization', () => {
  const ps = loadPrinterService();
  const baseRestaurant = {
    name: 'THE BUDDIES KITCHEN',
    address: '',
    contactNumber: '',
    paperWidth: '58mm',
    footer: 'THANK YOU! VISIT AGAIN.'
  };

  it('formats single-item and multi-item Customer & Kitchen receipts cleanly at 58mm (32 cols)', () => {
    const single = {
      isReprint: false,
      order: {
        billNumber: '001',
        displayDate: '13-12-2026',
        displayTime: '12:41 AM',
        staffName: 'Counter Staff',
        paymentMethod: 'UPI',
        paymentStatus: 'UNPAID',
        grandTotal: 120,
        items: [{ itemNumber: '51', foodName: 'Shawaya QTR', quantity: 1, lineTotal: 120 }]
      },
      restaurant: baseRestaurant
    };

    const custText = ps.formatCustomerReceiptText(single, '58mm');
    const kotText = ps.formatKitchenReceiptText(single, '58mm');
    const escBytes = ps.buildEscPosJobBytes(single, 'BOTH', { method: 'ANDROID_APP', paperWidth: '58mm', copies: 1 });
    const audit = inspectEscPosLines(escBytes);

    assert.ok(audit.maxVisualCols <= 32, `Expected max 32 visual cols with 2x width, got ${audit.maxVisualCols}`);
    assert.equal(audit.finalStateReset, true, 'ESC/POS font/bold/align state must reset at section end');
    assert.ok(audit.stylesObserved.some((s) => s.widthMult === 2 && s.heightMult === 2), 'Large 2x2 order number/qty must be emitted');

    const kotFoodLine = audit.lines.find((l) => l.text.includes('SHAWAYA QTR'));
    assert.ok(kotFoodLine, 'Kitchen ticket ESC/POS output must contain food item');
    assert.equal(
      (() => {
        // Track exact bold flag for each character of KOT food name line
        let isBold = false;
        let cur = '';
        let foodNameBold = null;
        for (let i = 0; i < escBytes.length; i++) {
          const b = escBytes[i];
          if (b === 0x1b && escBytes[i + 1] === 0x45) { isBold = Boolean(escBytes[i + 2]); i += 2; continue; }
          if (b === 0x1b && (escBytes[i + 1] === 0x40)) { isBold = false; i += 1; continue; }
          if (b === 0x1b && i + 2 < escBytes.length && (escBytes[i + 1] === 0x61 || escBytes[i + 1] === 0x64)) { i += 2; continue; }
          if (b === 0x1d && i + 2 < escBytes.length && escBytes[i + 1] === 0x21) { i += 2; continue; }
          if (b === 0x0a) {
            if (cur.startsWith('SHAWAYA QTR')) break;
            cur = ''; continue;
          }
          if (b >= 32 && b <= 126) {
            if (cur.length === 0) foodNameBold = isBold;
            cur += String.fromCharCode(b);
          }
        }
        return foodNameBold;
      })(),
      false,
      'Kitchen food item name must NOT be bold (prevents 58mm thermal ink bleeding)'
    );

    assert.ok(custText.includes('ITEM                 QTY  AMOUNT'));
    assert.ok(custText.includes('Shawaya QTR            1  120.00'));
    assert.ok(custText.includes('TOTAL:                 Rs.120.00'));
    assert.ok(custText.includes('Payment: UPI'));
    assert.ok(custText.includes('Status : UNPAID'));
    assert.equal(custText.includes('\t'), false, 'Never use tabs for receipt alignment');

    assert.ok(kotText.includes('================================'));
    assert.ok(kotText.includes('ITEM #51'));
    assert.ok(kotText.includes('SHAWAYA QTR                    1'));
    assert.ok(kotText.includes('TOTAL QTY                      1'));
    assert.ok(kotText.includes('KITCHEN COPY'));
    assert.equal(kotText.includes('NOTE:'), false, 'Do not print empty cooking instruction blocks');
    assert.equal(kotText.includes('Rs.'), false, 'KOT must exclude all currency/prices');
    assert.equal(kotText.includes('UNPAID'), false, 'KOT must exclude payment status');
  });

  it('handles long food names without truncation, qty > 9, and amounts > Rs.999 dynamically', () => {
    const complexOrder = {
      isReprint: false,
      order: {
        billNumber: '1004',
        displayDate: '13-12-2026',
        displayTime: '08:15 PM',
        staffName: 'Cashier 1',
        customerName: 'Karthik',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        amountReceived: 3000,
        changeAmount: 420,
        grandTotal: 2580,
        overallInstructions: 'Pack separately',
        items: [
          {
            itemNumber: '23',
            foodName: 'Double Loaded Special Peri Peri Fried Chicken Cheese Burger Combo',
            quantity: 12,
            lineTotal: 2280,
            cookingInstructions: 'Less spicy, No mayonnaise'
          },
          {
            itemNumber: '31',
            foodName: 'Classic Shawarma',
            quantity: 3,
            lineTotal: 300,
            cookingInstructions: ''
          }
        ]
      },
      restaurant: baseRestaurant
    };

    const cust58 = ps.formatCustomerReceiptText(complexOrder, '58mm');
    const kot58 = ps.formatKitchenReceiptText(complexOrder, '58mm');
    const cust80 = ps.formatCustomerReceiptText(complexOrder, '80mm');
    const escBytes = ps.buildEscPosJobBytes(complexOrder, 'BOTH', { method: 'ANDROID_APP', paperWidth: '58mm', copies: 1 });
    const audit = inspectEscPosLines(escBytes);

    assert.ok(audit.maxVisualCols <= 32, `58mm ESC/POS 2x-aware visual width overflowed: ${audit.maxVisualCols}`);
    assert.ok(cust58.includes('2280.00'));
    assert.ok(cust58.includes('TOTAL:                Rs.2580.00'));
    assert.ok(cust58.includes('Cash Recd:'));
    assert.ok(cust58.includes('Change:'));
    assert.ok(cust58.includes('Status : PAID'));

    // Never truncate food name words in Customer Bill or KOT
    for (const word of ['Double', 'Loaded', 'Special', 'Peri', 'Fried', 'Chicken', 'Cheese', 'Burger', 'Combo']) {
      assert.ok(cust58.includes(word), `Customer bill must not truncate word "${word}"`);
      assert.ok(kot58.includes(word.toUpperCase()), `KOT must not truncate word "${word}"`);
    }

    assert.ok(kot58.includes('NOTE: LESS SPICY'));
    assert.ok(kot58.includes('NOTE: NO MAYONNAISE'));
    assert.ok(kot58.includes('ORDER NOTE: PACK SEPARATELY'));
    assert.ok(kot58.includes('TOTAL QTY                     15'));
    assert.equal(kot58.includes('3000'), false);
    assert.equal(kot58.includes('Karthik'), false, 'KOT must exclude customer billing info');

    assert.ok(Math.max(...cust80.split('\n').map((l) => l.length)) <= 48);
  });

  it('reprints customer and kitchen receipts with same bill number and compact tear separation', () => {
    const reprintOrder = {
      isReprint: true,
      order: {
        billNumber: '007',
        displayDate: '13-12-2026',
        displayTime: '09:00 PM',
        paymentMethod: 'UPI',
        paymentStatus: 'PAID',
        grandTotal: 180,
        items: [{ itemNumber: '51', foodName: 'Shawaya QTR', quantity: 1, lineTotal: 180 }]
      },
      restaurant: baseRestaurant
    };

    const custReprintHtml = ps.buildCustomerReceiptHtml(reprintOrder, '58mm');
    const kotReprintHtml = ps.buildKotReceiptHtml(reprintOrder, '58mm');
    const bytes = ps.buildEscPosJobBytes(reprintOrder, 'BOTH', { method: 'ANDROID_APP', paperWidth: '58mm', copies: 1 });
    const decoded = inspectEscPosLines(bytes).lines.map((l) => l.text).join('\n');

    assert.ok(custReprintHtml.includes('*** REPRINT / DUPLICATE ***'));
    assert.ok(kotReprintHtml.includes('*** REPRINT / DUPLICATE ***'));
    assert.ok(custReprintHtml.includes('007'));
    assert.ok(kotReprintHtml.includes('007'));
    assert.ok(decoded.includes('- - - TEAR HERE - - -'));
  });

  it('prints Roll and Mug variant labels cleanly on Customer & Kitchen bills and omits them on non-Shawarma items', () => {
    const variantOrder = {
      isReprint: false,
      order: {
        billNumber: '025',
        displayDate: '13-12-2026',
        displayTime: '12:41 PM',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        grandTotal: 480,
        items: [
          { itemNumber: '1', foodName: 'Buddies Shawarma', variant: 'Roll', quantity: 2, unitPrice: 120, lineTotal: 240, cookingInstructions: 'Less spicy' },
          { itemNumber: '10', foodName: 'Schezwan Shawarma', variant: 'Mug', quantity: 1, unitPrice: 150, lineTotal: 150 },
          { itemNumber: '48', foodName: 'Tree Chicken', variant: '', quantity: 1, unitPrice: 80, lineTotal: 80 },
          { itemNumber: '51', foodName: 'Shawaya QTR', variant: 'Roll', quantity: 1, unitPrice: 120, lineTotal: 120 }
        ]
      },
      restaurant: baseRestaurant
    };

    const custText = ps.formatCustomerReceiptText(variantOrder, '58mm');
    const kotText = ps.formatKitchenReceiptText(variantOrder, '58mm');
    const kotHtml = ps.buildKotReceiptHtml(variantOrder, '58mm');
    const escBytes = ps.buildEscPosJobBytes(variantOrder, 'BOTH', { method: 'ANDROID_APP', paperWidth: '58mm', copies: 1 });
    const audit = inspectEscPosLines(escBytes);

    assert.ok(audit.maxVisualCols <= 32, `Variant receipt exceeded 32 cols: ${audit.maxVisualCols}`);
    assert.ok(custText.includes('Buddies Shawarma'));
    assert.ok(custText.includes('(Roll)'));
    assert.ok(custText.includes('(Mug)'));
    assert.ok(custText.includes('240.00'));
    assert.ok(custText.includes('150.00'));
    assert.ok(custText.includes('Tree Chicken'));
    assert.equal(custText.includes('Tree Chicken ()'), false);

    assert.ok(kotText.includes('BUDDIES SHAWARMA'));
    assert.ok(kotText.includes('\nROLL\n'));
    assert.ok(kotText.includes('\nMUG\n'));
    assert.ok(kotText.includes('NOTE: LESS SPICY'));
    assert.ok(kotText.includes('TREE CHICKEN'));
    assert.ok(kotText.includes('SHAWAYA QTR'));
    // Kitchen Copy must strictly ONLY mention ROLL/MUG for item numbers 1-10 (never under SHAWAYA QTR #51!)
    const afterShawaya = kotText.split('SHAWAYA QTR')[1] || '';
    assert.equal(afterShawaya.includes('\nROLL\n'), false);
    assert.equal(afterShawaya.includes('\nMUG\n'), false);
    assert.equal((kotHtml.match(/tbk-kot-variant-label/g) || []).length, 2);
    assert.ok(kotText.includes('TOTAL QTY                      5'));
  });
});
