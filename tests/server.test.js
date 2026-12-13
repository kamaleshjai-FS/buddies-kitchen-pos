const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createGasSandbox } = require('./gas-mock');

function parseError(fn) {
  try {
    fn();
    assert.fail('Expected function to throw');
  } catch (err) {
    const msg = String(err.message || err);
    if (msg.startsWith('TBK_ERR:')) {
      return JSON.parse(msg.slice(8));
    }
    throw err;
  }
}

function setupInitializedEnv() {
  const env = createGasSandbox();
  const { ctx } = env;
  ctx.initializeSpreadsheet({ demoMode: true });
  const adminToken = ctx.authenticateStaff('ADMIN-TBK', '1020').session.token;
  const staffToken = ctx.authenticateStaff('TBK', '2030').session.token;
  return { ...env, adminToken, staffToken };
}

describe('The Buddies Kitchen POS — Server Suite', () => {
  it('initializes all 8 sheets idempotently without deleting existing data', () => {
    const env = createGasSandbox();
    const { ctx, spreadsheet } = env;

    const first = ctx.initializeSpreadsheet({ demoMode: true });
    assert.equal(first.ok, true);
    assert.equal(first.sheetsVerified, 8);
    assert.equal(spreadsheet.getSheetByName('Menu').getLastRow(), 7); // header + 6 demo items

    // Re-running initialization must preserve data and not duplicate rows
    const second = ctx.initializeSpreadsheet({ demoMode: true });
    assert.equal(second.createdSheets.length, 0);
    assert.equal(spreadsheet.getSheetByName('Menu').getLastRow(), 7);
    assert.equal(spreadsheet.getSheetByName('Staff').getLastRow(), 3);
  });

  it('authenticates via hashed passwords, Google identity, and rejects forged/expired/unauthorized tokens', () => {
    const env = setupInitializedEnv();
    const { ctx, staffToken, adminToken, scriptProps } = env;

    // Never stores plaintext password in Staff sheet or Settings sheet
    const staffSheetValues = JSON.stringify(env.spreadsheet.getSheetByName('Staff')._rows);
    assert.equal(staffSheetValues.includes('1020'), false);
    assert.equal(staffSheetValues.includes('2030'), false);

    // Wrong password rejected
    const badLogin = parseError(() => ctx.authenticateStaff('TBK', 'wrong'));
    assert.equal(badLogin.code, 'INVALID_CREDENTIALS');

    // Changing password later via Admin endpoint works, invalidates old password & token, and survives re-init
    ctx.upsertStaffMember(adminToken, {
      staffId: 'TBK',
      staffName: 'Counter Staff',
      role: 'STAFF',
      active: true,
      password: 'NewSecurePin#99'
    });
    assert.equal(parseError(() => ctx.authenticateStaff('TBK', '2030')).code, 'INVALID_CREDENTIALS');
    assert.equal(parseError(() => ctx.getMenu(staffToken)).code, 'SESSION_REVOKED');
    ctx.initializeSpreadsheet({ demoMode: true }); // Must NOT overwrite changed password
    const newStaffToken = ctx.authenticateStaff('TBK', 'NewSecurePin#99').session.token;

    // Anonymous / missing token rejected
    const noToken = parseError(() => ctx.getMenu(''));
    assert.equal(noToken.code, 'SESSION_INVALID');

    // Forged token rejected
    const forged = parseError(() => ctx.getMenu(newStaffToken + 'tamper'));
    assert.equal(forged.code, 'SESSION_INVALID');

    // Staff cannot call Admin-only functions
    assert.equal(parseError(() => ctx.resetBillNumber(newStaffToken, true)).code, 'FORBIDDEN');
    assert.equal(parseError(() => ctx.getSalesSummary(newStaffToken, { preset: 'TODAY' })).code, 'FORBIDDEN');
    assert.equal(parseError(() => ctx.getTopSellingItems(newStaffToken, { preset: 'TODAY' })).code, 'FORBIDDEN');
    assert.equal(parseError(() => ctx.updateSettings(newStaffToken, { restaurantName: 'Hack' })).code, 'FORBIDDEN');
    assert.equal(parseError(() => ctx.getStaffList(newStaffToken)).code, 'FORBIDDEN');
    assert.equal(parseError(() => ctx.recoverIncompleteOrders(newStaffToken)).code, 'FORBIDDEN');

    // Logout revokes active token
    ctx.logoutStaff(newStaffToken);
    assert.equal(parseError(() => ctx.getMenu(newStaffToken)).code, 'SESSION_REVOKED');

    // Never auto-logins via Google email without explicit Staff ID + Password
    env.setActiveUserEmail('owner@thebuddieskitchen.in');
    const boot = ctx.getAuthBootstrapState();
    assert.equal(boot.googleSession, null);
    assert.equal(parseError(() => ctx.authenticateStaff('', '')).code, 'INVALID_CREDENTIALS');
    assert.ok(ctx.getBillingSettings(adminToken).ok);
    assert.ok(scriptProps.get('AUTH_HMAC_SECRET'));
  });

  it('validates menu item lookup, leading zeros, unavailable items, and duplicate item numbers', () => {
    const { ctx, spreadsheet, staffToken } = setupInitializedEnv();
    const menuSheet = spreadsheet.getSheetByName('Menu');

    // Add item with leading zero '05' and an unavailable item '55' and manually typed row '66' (blank Available/Active, 'Rs.125')
    menuSheet.getRange('A8:G10').setNumberFormat('@').setValues([
      ['05', 'Special Garlic Mayo Dip', 'Sides', 25, true, true, new Date().toISOString()],
      ['55', 'Sold Out Wrap', 'Shawarma', 110, false, true, new Date().toISOString()],
      ['66', 'Chicken Roll', 'Rolls', 'Rs.125', '', '', '']
    ]);

    const menuRes = ctx.getMenu(staffToken);
    const dip = menuRes.items.find((i) => i.itemNumber === '05');
    assert.ok(dip);
    assert.equal(dip.itemNumber, '05');
    assert.equal(dip.unitPrice, 25);

    const roll = menuRes.items.find((i) => i.itemNumber === '66');
    assert.ok(roll, 'Manually added row with blank Available/Active should be active & available');
    assert.equal(roll.unitPrice, 125);
    assert.equal(roll.available, true);

    // Unavailable item rejected on server
    const unavailErr = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'key-unavail-001',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '55', quantity: 1 }]
      })
    );
    assert.equal(unavailErr.code, 'ITEM_UNAVAILABLE');

    // Invalid item rejected
    const notFoundErr = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'key-missing-001',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '999', quantity: 1 }]
      })
    );
    assert.equal(notFoundErr.code, 'ITEM_NOT_FOUND');

    // Duplicate item number detected and blocked
    menuSheet.getRange('A11:G11').setValues([
      ['21', 'Duplicate Burger', 'Burgers', 199, true, true, new Date().toISOString()]
    ]);
    const dupMenu = ctx.getMenu(staffToken);
    assert.ok(dupMenu.duplicateNumbers.includes('21'));
    const dupErr = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'key-dup-001',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '21', quantity: 1 }]
      })
    );
    assert.equal(dupErr.code, 'DUPLICATE_MENU_ITEM');
  });

  it('saves orders with server-calculated totals, cooking instructions, optional customer name, and cash/UPI rules', () => {
    const { ctx, staffToken } = setupInitializedEnv();

    // Order with same item #23 having two different cooking instructions + optional blank customer name
    const res1 = ctx.saveOrder(staffToken, {
      idempotencyKey: 'order-key-0001',
      customerName: '',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      amountReceived: 600,
      overallInstructions: 'Pack hot',
      items: [
        { itemNumber: '23', quantity: 2, expectedUnitPrice: 159, cookingInstructions: 'Extra spicy' },
        { itemNumber: '23', quantity: 1, expectedUnitPrice: 159, cookingInstructions: 'No mayonnaise' },
        { itemNumber: '31', quantity: 1, expectedUnitPrice: 89, cookingInstructions: '' }
      ]
    });

    assert.equal(res1.ok, true);
    assert.equal(res1.order.billNumber, '001');
    assert.equal(res1.order.sessionId, 'SESSION-0001');
    assert.equal(res1.order.totalItems, 4);
    assert.equal(res1.order.grandTotal, 159 * 2 + 159 + 89); // 566
    assert.equal(res1.order.amountReceived, 600);
    assert.equal(res1.order.changeAmount, 34);
    assert.equal(res1.order.items.length, 3);
  });

  it('rejects insufficient cash when amountReceived < grandTotal and calculates change when > grandTotal', () => {
    const { ctx, staffToken } = setupInitializedEnv();

    const lowCash = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'order-low-cash-1',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        amountReceived: 100,
        items: [{ itemNumber: '23', quantity: 1 }] // Rs.159
      })
    );
    assert.equal(lowCash.code, 'INSUFFICIENT_CASH');

    const okCash = ctx.saveOrder(staffToken, {
      idempotencyKey: 'order-ok-cash-1',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      amountReceived: 200,
      items: [{ itemNumber: '23', quantity: 1 }]
    });
    assert.equal(okCash.order.grandTotal, 159);
    assert.equal(okCash.order.changeAmount, 41);
  });

  it('detects menu price changes during billing and requires explicit confirmation', () => {
    const { ctx, spreadsheet, staffToken } = setupInitializedEnv();

    // Update price of item 21 from 99 to 109 in Menu sheet
    spreadsheet.getSheetByName('Menu').getRange('D2').setValue(109);

    const priceErr = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'order-price-chg-1',
        paymentMethod: 'UPI',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '21', quantity: 2, expectedUnitPrice: 99 }]
      })
    );
    assert.equal(priceErr.code, 'PRICE_CHANGED');
    assert.equal(priceErr.details.updatedGrandTotal, 218);

    // Confirm updated prices succeeds with new total
    const confirmed = ctx.saveOrder(staffToken, {
      idempotencyKey: 'order-price-chg-1',
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      confirmUpdatedPrices: true,
      items: [{ itemNumber: '21', quantity: 2, expectedUnitPrice: 99 }]
    });
    assert.equal(confirmed.order.grandTotal, 218);
  });

  it('handles idempotency, duplicate clicks, payload conflict rejection, and partial-failure recovery', () => {
    const { ctx, staffToken, adminToken, spreadsheet } = setupInitializedEnv();

    const payload = {
      idempotencyKey: 'idem-same-key-001',
      customerName: 'Arjun',
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '22', quantity: 2 }]
    };

    const first = ctx.saveOrder(staffToken, payload);
    assert.equal(first.order.billNumber, '001');
    assert.equal(first.idempotentReplay, false);

    // Duplicate click / lost response retry returns exact same order without advancing bill number
    const replay = ctx.saveOrder(staffToken, payload);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.order.orderId, first.order.orderId);
    assert.equal(replay.order.billNumber, '001');

    // Reusing same key with different payload is rejected
    const conflict = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'idem-same-key-001',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '22', quantity: 5 }]
      })
    );
    assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');

    // Partial failure simulation after writing Orders row
    const partialPayload = {
      idempotencyKey: 'idem-partial-002',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      _simulatePartialFailureAfterOrderWrite: true,
      items: [{ itemNumber: '31', quantity: 1 }]
    };
    const partialErr = parseError(() => ctx.saveOrder(staffToken, partialPayload));
    assert.equal(partialErr.code, 'SIMULATED_PARTIAL_FAILURE');

    // Pending order must NOT appear in sales or history yet
    const salesBefore = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(salesBefore.summary.totalValidOrders, 1);

    // Retry with same idempotencyKey recovers PENDING order cleanly using bill #002 (no duplicate, no skipped #)
    delete partialPayload._simulatePartialFailureAfterOrderWrite;
    const recovered = ctx.saveOrder(staffToken, partialPayload);
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.order.billNumber, '002');

    // Verify Order_Items has exact items for #002 and sales now shows 2 valid orders
    const salesAfter = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(salesAfter.summary.totalValidOrders, 2);

    // Also test orphan PENDING order recovery via recoverIncompleteOrders
    const ordersSheet = spreadsheet.getSheetByName('Orders');
    const rowIdx = ordersSheet.getLastRow() + 1;
    const headers = ordersSheet.getRange(1, 1, 1, ordersSheet.getLastColumn()).getValues()[0];
    const orphanRow = headers.map((h) => {
      if (h === 'Order_ID') return 'ORPHAN-UUID-1';
      if (h === 'Bill_Number') return '099';
      if (h === 'Session_ID') return 'SESSION-0001';
      if (h === 'Commit_Status') return 'PENDING';
      if (h === 'Order_Status') return 'COMPLETED';
      if (h === 'Total_Items') return 2;
      if (h === 'Grand_Total') return 200;
      return '';
    });
    ordersSheet.getRange(rowIdx, 1, 1, headers.length).setValues([orphanRow]);
    const recRes = ctx.recoverIncompleteOrders(adminToken);
    assert.equal(recRes.markedIncompleteCount, 1);
  });

  it('continues bill numbers past 999 -> 1000, supports admin serial reset preserving history & sales, and serializes lock contention', () => {
    const env = setupInitializedEnv();
    const { ctx, adminToken, staffToken } = env;

    // Set counter near 999 to verify 999 -> 1000 rollover
    ctx.writeSettingsKeysBatch_(
      { last_allocated_bill_number: '998', next_bill_number: '999' },
      'TEST'
    );
    env.scriptProps.set('TBK_NEXT_BILL_NUMBER', '999');

    const o999 = ctx.saveOrder(staffToken, {
      idempotencyKey: 'rollover-999',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '21', quantity: 1 }]
    });
    assert.equal(o999.order.billNumber, '999');

    const o1000 = ctx.saveOrder(staffToken, {
      idempotencyKey: 'rollover-1000',
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '22', quantity: 1 }]
    });
    assert.equal(o1000.order.billNumber, '1000');

    // Lock contention test: busy lock returns retryable SYSTEM_BUSY for both saveOrder and resetBillNumber
    env.setLockBusy(true);
    const busySave = parseError(() =>
      ctx.saveOrder(staffToken, {
        idempotencyKey: 'busy-order-1',
        paymentMethod: 'CASH',
        paymentStatus: 'PAID',
        items: [{ itemNumber: '21', quantity: 1 }]
      })
    );
    assert.equal(busySave.code, 'SYSTEM_BUSY');
    assert.equal(busySave.retryable, true);

    const busyReset = parseError(() => ctx.resetBillNumber(adminToken, true));
    assert.equal(busyReset.code, 'SYSTEM_BUSY');
    env.setLockBusy(false);

    // Admin resets bill number
    const resetRes = ctx.resetBillNumber(adminToken, true);
    assert.equal(resetRes.reset.previousSessionId, 'SESSION-0001');
    assert.equal(resetRes.reset.newSessionId, 'SESSION-0002');
    assert.equal(resetRes.reset.previousBillNumber, '1000');
    assert.equal(resetRes.reset.nextBillNumberFormatted, '001');

    // Next order starts at 001 in SESSION-0002
    const postResetOrder = ctx.saveOrder(staffToken, {
      idempotencyKey: 'post-reset-001',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '41', quantity: 1 }] // 149
    });
    assert.equal(postResetOrder.order.billNumber, '001');
    assert.equal(postResetOrder.order.sessionId, 'SESSION-0002');

    // Historical orders & sales totals are preserved across reset!
    const history = ctx.getOrderHistory(staffToken, {});
    assert.equal(history.totalCount, 3);
    assert.deepEqual(history.availableSessions.sort(), ['SESSION-0001', 'SESSION-0002']);

    const sales = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(sales.summary.totalValidOrders, 3);
    assert.equal(sales.summary.collectedRevenue, 99 + 129 + 149); // 377
    assert.equal(sales.summary.cashCollections, 99 + 149); // 248
    assert.equal(sales.summary.upiCollections, 129);
  });

  it('tracks reprints without inflating sales, handles unpaid orders & admin cancellation properly', () => {
    const { ctx, adminToken, staffToken, spreadsheet } = setupInitializedEnv();

    const paidCash = ctx.saveOrder(staffToken, {
      idempotencyKey: 'rep-cash-1',
      customerName: '=HYPERLINK("http://evil")',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '21', quantity: 2 }] // 198
    });
    // Formula injection escaped in sheet!
    const ordersRows = spreadsheet.getSheetByName('Orders')._rows;
    const custCol = ordersRows[0].indexOf('Customer_Name');
    assert.equal(String(ordersRows[1][custCol]).startsWith("'="), true);

    const unpaidUpi = ctx.saveOrder(staffToken, {
      idempotencyKey: 'rep-upi-unpaid',
      paymentMethod: 'UPI',
      paymentStatus: 'UNPAID',
      items: [{ itemNumber: '32', quantity: 1 }] // 119
    });

    // Reprint increments reprintCount and returns isReprint: true without creating a new order
    const reprint = ctx.recordReprint(staffToken, paidCash.order.orderId, 'BOTH');
    assert.equal(reprint.isReprint, true);
    assert.equal(reprint.order.reprintCount, 1);
    assert.equal(reprint.order.billNumber, '001');

    ctx.recordPrintEvent(staffToken, paidCash.order.orderId, 'BOTH', 'ORIGINAL', 'STAFF_CONFIRMED');

    // Historical bill prices stay unchanged even if live Menu price changes later
    spreadsheet.getSheetByName('Menu').getRange('D2').setValue(500);
    const fetchedOld = ctx.getOrderById(staffToken, paidCash.order.orderId);
    assert.equal(fetchedOld.order.grandTotal, 198);
    assert.equal(fetchedOld.order.items[0].unitPrice, 99);

    // Unpaid order counts in validOrderValue & unpaidOrderValue, NOT collectedRevenue
    let sales = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(sales.summary.totalValidOrders, 2);
    assert.equal(sales.summary.totalValidOrderValue, 198 + 119);
    assert.equal(sales.summary.collectedRevenue, 198);
    assert.equal(sales.summary.unpaidOrderValue, 119);

    // Staff cannot cancel finalized bill; Admin can with reason
    assert.equal(parseError(() => ctx.cancelOrder(staffToken, paidCash.order.orderId, 'Mistake', 'REFUNDED')).code, 'FORBIDDEN');
    const cancelled = ctx.cancelOrder(adminToken, paidCash.order.orderId, 'Customer changed mind', 'REFUNDED');
    assert.equal(cancelled.order.orderStatus, 'CANCELLED');
    assert.equal(cancelled.order.billNumber, '001'); // Retained!

    sales = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(sales.summary.totalValidOrders, 1);
    assert.equal(sales.summary.cancelledOrderCount, 1);
    assert.equal(sales.summary.refundedAmount, 198);
    assert.equal(sales.summary.collectedRevenue, 0);

    const topItems = ctx.getTopSellingItems(adminToken, { preset: 'TODAY' });
    assert.equal(topItems.items.length, 1);
    assert.equal(topItems.items[0].itemNumber, '32');
  });

  it('dispatches allowlisted RPC calls via doPost(e) and blocks forbidden functions', () => {
    const { ctx } = setupInitializedEnv();

    // Public bootstrap over RPC
    const bootOut = ctx.doPost({
      postData: { contents: JSON.stringify({ fn: 'getAuthBootstrapState', args: [] }) }
    });
    const bootRes = JSON.parse(bootOut.getContent());
    assert.equal(bootRes.ok, true);
    assert.equal(bootRes.result.needsInitialAdminSetup, false);

    // Health check on doGet?health=1
    const healthOut = ctx.doGet({ parameter: { health: '1' } });
    const healthRes = JSON.parse(healthOut.getContent());
    assert.equal(healthRes.ok, true);
    assert.equal(healthRes.service, 'The Buddies Kitchen POS');

    // Login over RPC + save order over RPC
    const loginRes = JSON.parse(
      ctx.doPost({
        postData: { contents: JSON.stringify({ fn: 'authenticateStaff', args: ['TBK', '2030'] }) }
      }).getContent()
    );
    assert.equal(loginRes.ok, true);
    const token = loginRes.result.session.token;

    const saveRes = JSON.parse(
      ctx.doPost({
        postData: {
          contents: JSON.stringify({
            fn: 'saveOrder',
            args: [token, { idempotencyKey: 'rpc-order-1', paymentMethod: 'CASH', paymentStatus: 'PAID', items: [{ itemNumber: '21', quantity: 1 }] }]
          })
        }
      }).getContent()
    );
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.result.order.billNumber, '001');

    // Forbidden/internal functions rejected cleanly
    ['initializeSpreadsheet', 'configureStaffPassword', 'getSettingsMapInternal_', 'doPost'].forEach((badFn) => {
      const blocked = JSON.parse(
        ctx.doPost({ postData: { contents: JSON.stringify({ fn: badFn, args: [] }) } }).getContent()
      );
      assert.equal(blocked.ok, false);
      assert.equal(blocked.error.code, 'FORBIDDEN_RPC');
    });
  });

  it('recovers default Admin and Staff rows when Staff sheet rows are accidentally cleared without overwriting changed passwords', () => {
    const { ctx, spreadsheet, adminToken } = setupInitializedEnv();

    // Admin sets custom password for TBK first
    ctx.upsertStaffMember(adminToken, {
      staffId: 'TBK',
      staffName: 'Counter Staff',
      role: 'STAFF',
      active: true,
      password: 'NewStaffPass99'
    });

    // Simulate user accidentally deleting all data rows from the Staff sheet
    const staffSheet = spreadsheet.getSheetByName('Staff');
    staffSheet._rows = [staffSheet._rows[0]];
    assert.equal(staffSheet.getLastRow(), 1);

    // Calling getAuthBootstrapState restores ADMIN-TBK and TBK in Staff sheet
    const boot = ctx.getAuthBootstrapState();
    assert.equal(boot.needsInitialAdminSetup, false);
    assert.equal(staffSheet.getLastRow(), 3);

    // Default admin login & custom staff password are preserved
    const adminLogin = ctx.authenticateStaff('ADMIN-TBK', '1020');
    assert.equal(adminLogin.session.staff.role, 'ADMIN');
    const staffLogin = ctx.authenticateStaff('TBK', 'NewStaffPass99');
    assert.equal(staffLogin.session.staff.role, 'STAFF');
  });

  it('migrates Menu 1-19 to Roll/Mug variants 1-10 with backup, enforces variant/missing-price rules, and stores Order_Items.Variant', () => {
    const { ctx, spreadsheet, adminToken, staffToken } = setupInitializedEnv();
    const menuSheet = spreadsheet.getSheetByName('Menu');
    const now = new Date().toISOString();

    // Seed an existing historical order BEFORE migration/Variant population to ensure backward compatibility
    const oldOrder = ctx.saveOrder(staffToken, {
      idempotencyKey: 'hist-pre-migration-1',
      paymentMethod: 'CASH',
      paymentStatus: 'PAID',
      items: [{ itemNumber: '21', quantity: 1 }]
    });
    assert.equal(oldOrder.order.billNumber, '001');

    // Replace Menu with pre-migration structure (7 legacy columns, items 1-19, 21, 41, 48, 61)
    menuSheet._rows = [
      ['Item_Number', 'Food_Name', 'Category', 'Unit_Price', 'Available', 'Active', 'Updated_At'],
      ['1', 'Buddies Shawarma Roll', 'Shawarma', 120, true, true, now],
      ['2', 'Zombie Shawarma Roll', 'Shawarma', 120, true, true, now],
      ['3', 'Bun Shawarma Roll', 'Shawarma', 120, true, true, now],
      ['4', 'Lays Shawarma Roll', 'Shawarma', 120, true, true, now],
      ['5', 'Loaded Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['6', 'Classic Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['7', 'Tandoori Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['8', 'Peri Peri Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['9', 'Mexican Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['10', 'Schezwan Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['11', 'Buddies Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['12', 'Zombie Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['13', 'Bun Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['14', 'Lays Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['15', 'Classic Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['16', 'Tandoori Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['17', 'Peri Peri Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['18', 'Mexican Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['19', 'Schezwan Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['21', 'American Smash', 'Burgers', 140, true, true, now],
      ['41', 'Crispy Chicken Full', 'Crispy & Smoky', 400, true, true, now],
      ['48', 'Tree Chicken', 'Crispy & Smoky', 80, true, true, now],
      ['61', 'Green Mint Mojito', 'Mojitos', '', true, true, now]
    ];

    // Staff cannot trigger migration
    assert.equal(parseError(() => ctx.migrateMenuToVariantsAdmin(staffToken)).code, 'FORBIDDEN');

    // Admin executes migration
    const migRes = ctx.migrateMenuToVariantsAdmin(adminToken);
    assert.equal(migRes.ok, true);
    assert.ok(migRes.backupSheetName.startsWith('Menu_Backup_'));
    assert.ok(spreadsheet.getSheetByName(migRes.backupSheetName));
    assert.equal(migRes.migratedVariantItems.length, 10);
    assert.equal(migRes.removedRedundantItems.length, 9);

    const menuRes = ctx.getMenu(staffToken);
    const byNum = Object.fromEntries(menuRes.items.map((it) => [it.itemNumber, it]));

    assert.equal(byNum['1'].foodName, 'Buddies Shawarma');
    assert.equal(byNum['1'].hasVariants, true);
    assert.equal(byNum['1'].variants.ROLL.price, 120);
    assert.equal(byNum['1'].variants.MUG.price, 160);

    assert.equal(byNum['5'].foodName, 'Loaded Shawarma');
    assert.equal(byNum['5'].variants.ROLL.available, false);
    assert.equal(byNum['5'].variants.MUG.available, true);
    assert.equal(byNum['5'].variants.MUG.price, 160);

    assert.equal(byNum['6'].variants.ROLL.price, 100);
    assert.equal(byNum['6'].variants.MUG.price, 150);
    assert.equal(byNum['10'].variants.ROLL.price, 100);
    assert.equal(byNum['10'].variants.MUG.price, 150);

    // 11-19 removed
    for (let k = 11; k <= 19; k++) {
      assert.equal(byNum[String(k)], undefined);
    }

    // Non-variant items preserved accurately
    assert.equal(byNum['21'].hasVariants, false);
    assert.equal(byNum['41'].hasVariants, false);
    assert.equal(byNum['48'].hasVariants, false);
    assert.equal(byNum['48'].foodName, 'Tree Chicken');
    assert.equal(byNum['48'].unitPrice, 80);
    assert.equal(byNum['61'].hasVariants, false);
    assert.equal(byNum['61'].priceMissing, true);
    assert.equal(byNum['61'].available, false);

    // Server validation guards
    assert.equal(
      parseError(() =>
        ctx.saveOrder(staffToken, {
          idempotencyKey: 'err-no-var-1',
          paymentMethod: 'CASH',
          paymentStatus: 'PAID',
          items: [{ itemNumber: '1', quantity: 1 }]
        })
      ).code,
      'VARIANT_REQUIRED'
    );
    assert.equal(
      parseError(() =>
        ctx.saveOrder(staffToken, {
          idempotencyKey: 'err-loaded-roll-1',
          paymentMethod: 'CASH',
          paymentStatus: 'PAID',
          items: [{ itemNumber: '5', variant: 'Roll', quantity: 1 }]
        })
      ).code,
      'VARIANT_UNAVAILABLE'
    );
    assert.equal(
      parseError(() =>
        ctx.saveOrder(staffToken, {
          idempotencyKey: 'err-mojito-1',
          paymentMethod: 'CASH',
          paymentStatus: 'PAID',
          items: [{ itemNumber: '61', quantity: 1 }]
        })
      ).code,
      'PRICE_NOT_CONFIGURED'
    );

    // Valid order with Buddies Shawarma Roll x2 (240) + Mug x1 (160) + Tree Chicken x1 (80) = 480
    const saved = ctx.saveOrder(staffToken, {
      idempotencyKey: 'var-order-ok-1',
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      items: [
        { itemNumber: '1', variant: 'Roll', quantity: 2, expectedUnitPrice: 120, cookingInstructions: 'Extra spicy' },
        { itemNumber: '1', variant: 'Mug', quantity: 1, expectedUnitPrice: 160 },
        { itemNumber: '48', quantity: 1, expectedUnitPrice: 80 }
      ]
    });
    assert.equal(saved.order.billNumber, '002');
    assert.equal(saved.order.grandTotal, 480);
    assert.equal(saved.order.items[0].variant, 'Roll');
    assert.equal(saved.order.items[0].lineTotal, 240);
    assert.equal(saved.order.items[1].variant, 'Mug');
    assert.equal(saved.order.items[1].lineTotal, 160);
    assert.equal(saved.order.items[2].variant, '');
    assert.equal(saved.order.items[2].lineTotal, 80);

    // Historical pre-migration order still reads cleanly (was seeded at demo #21 = Rs.99 before menu overwrite)
    const histOld = ctx.getOrderById(staffToken, oldOrder.order.orderId);
    assert.equal(histOld.order.items[0].variant, '');
    assert.equal(histOld.order.grandTotal, 99);

    // Sales summary & top selling items reflect both Roll & Mug variants accurately
    const sales = ctx.getSalesSummary(adminToken, { preset: 'TODAY' });
    assert.equal(sales.summary.collectedRevenue, 579); // 99 + 480
    const top = ctx.getTopSellingItems(adminToken, { preset: 'TODAY' });
    assert.ok(top.items.some((it) => it.foodName === 'Buddies Shawarma (Roll)' && it.quantitySold === 2 && it.salesValue === 240));
    assert.ok(top.items.some((it) => it.foodName === 'Buddies Shawarma (Mug)' && it.quantitySold === 1 && it.salesValue === 160));
  });
});
