/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Independent receipt data retrieval, print event auditing, and reprint management.
 */

var TBK_ALLOWED_RECEIPT_TYPES = {
  BOTH: true,
  CUSTOMER: true,
  KOT: true
};

var TBK_ALLOWED_PRINT_STATUSES = {
  PRINT_REQUESTED: true,
  DIALOG_OPENED: true,
  STAFF_CONFIRMED: true,
  FAILED: true
};

/**
 * Returns complete receipt data from the saved server order (never recalculated from live Menu).
 */
function getReceiptData(token, orderId, isReprint) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var orderRes = getOrderById(token, orderId);
  var settings = getSettingsMapInternal_();

  return {
    ok: true,
    isReprint: Boolean(isReprint),
    order: orderRes.order,
    restaurant: {
      name: settings.restaurant_name || 'THE BUDDIES KITCHEN',
      address: settings.restaurant_address || '',
      contactNumber: settings.contact_number || '',
      paperWidth: settings.receipt_paper_width || '58mm',
      footer: settings.receipt_footer || 'Thank you! Visit again.',
      printAdapterMode: settings.print_adapter_mode || 'BROWSER'
    }
  };
}

/**
 * Logs a print lifecycle event (PRINT_REQUESTED, DIALOG_OPENED, STAFF_CONFIRMED, FAILED)
 * to Print_History and updates Orders.Print_Status without creating a new order.
 */
function recordPrintEvent(token, orderId, receiptType, printAction, printStatus) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var cleanOrderId = normalizeItemNumber_(orderId);
  var rType = String(receiptType || 'BOTH').trim().toUpperCase();
  var action = String(printAction || 'ORIGINAL').trim().toUpperCase();
  var status = String(printStatus || 'PRINT_REQUESTED').trim().toUpperCase();

  if (!cleanOrderId) {
    throwAppError_('INVALID_INPUT', 'Order ID is required.', false);
  }
  if (!TBK_ALLOWED_RECEIPT_TYPES[rType]) {
    throwAppError_('INVALID_INPUT', 'Receipt type must be BOTH, CUSTOMER, or KOT.', false);
  }
  if (action !== 'ORIGINAL' && action !== 'REPRINT') {
    throwAppError_('INVALID_INPUT', 'Print action must be ORIGINAL or REPRINT.', false);
  }
  if (!TBK_ALLOWED_PRINT_STATUSES[status]) {
    throwAppError_('INVALID_INPUT', 'Invalid print status.', false);
  }

  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
  var targetRow = null;
  for (var i = 0; i < ordersTable.rows.length; i++) {
    var rowId = normalizeItemNumber_(ordersTable.rows[i].display.Order_ID || ordersTable.rows[i].data.Order_ID);
    if (rowId === cleanOrderId) {
      targetRow = ordersTable.rows[i];
      break;
    }
  }
  if (!targetRow) {
    throwAppError_('ORDER_NOT_FOUND', 'Order not found.', false);
  }

  var billNumber = normalizeItemNumber_(targetRow.display.Bill_Number || targetRow.data.Bill_Number);
  var sessionId = normalizeItemNumber_(targetRow.display.Session_ID || targetRow.data.Session_ID);
  var now = nowIso_();
  var requestedBy = session.staffName + ' (' + session.staffId + ')';

  var printTable = readSheetRows_(TBK_CONSTANTS.SHEETS.PRINT_HISTORY);
  var eventId = 'PRT-' + generateUuid_().substring(0, 10).toUpperCase();
  var eventRow = buildRowArray_(printTable.headerMap.headers, {
    Print_Event_ID: eventId,
    Order_ID: cleanOrderId,
    Bill_Number: billNumber,
    Session_ID: sessionId,
    Receipt_Type: rType,
    Print_Action: action,
    Requested_By: sanitizeForSheet_(requestedBy, 80),
    Requested_At: now,
    Print_Status: status
  });
  appendRowsBatch_(printTable.sheet, [eventRow], [1, 2, 3, 4]);

  // Update Orders.Print_Status
  var ss = getSpreadsheet_();
  var h = ordersTable.headerMap.indexByName;
  batchUpdateSheetRanges_(ss, [
    {
      sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
      a1Range: colIndexToLetter_(h.Print_Status + 1) + targetRow.rowNumber,
      values: [[status]]
    },
    {
      sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
      a1Range: colIndexToLetter_(h.Updated_At + 1) + targetRow.rowNumber,
      values: [[now]]
    }
  ]);

  return {
    ok: true,
    printEventId: eventId,
    printStatus: status
  };
}

/**
 * Records an authorized reprint, increments Reprint_Count without altering totals or bill number,
 * logs to Print_History, and returns original order receipt data marked as REPRINT.
 */
function recordReprint(token, orderId, receiptType) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var cleanOrderId = normalizeItemNumber_(orderId);
  var rType = String(receiptType || 'BOTH').trim().toUpperCase();

  if (!cleanOrderId) {
    throwAppError_('INVALID_INPUT', 'Order ID is required.', false);
  }
  if (!TBK_ALLOWED_RECEIPT_TYPES[rType]) {
    throwAppError_('INVALID_INPUT', 'Receipt type must be BOTH, CUSTOMER, or KOT.', false);
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'System is busy. Please retry reprint.', true);
  }

  try {
    var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
    var targetRow = null;
    for (var i = 0; i < ordersTable.rows.length; i++) {
      var rowId = normalizeItemNumber_(ordersTable.rows[i].display.Order_ID || ordersTable.rows[i].data.Order_ID);
      if (rowId === cleanOrderId) {
        targetRow = ordersTable.rows[i];
        break;
      }
    }
    if (!targetRow) {
      throwAppError_('ORDER_NOT_FOUND', 'Order not found.', false);
    }
    if (String(targetRow.data.Commit_Status || '').trim() !== TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) {
      throwAppError_('INVALID_STATE', 'Cannot reprint an incomplete order.', false);
    }

    var currentReprints = parseInt(targetRow.data.Reprint_Count, 10) || 0;
    var nextReprints = currentReprints + 1;
    var ss = getSpreadsheet_();
    var h = ordersTable.headerMap.indexByName;
    var now = nowIso_();

    batchUpdateSheetRanges_(ss, [
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Reprint_Count + 1) + targetRow.rowNumber,
        values: [[nextReprints]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Updated_At + 1) + targetRow.rowNumber,
        values: [[now]]
      }
    ]);

    var billNumber = normalizeItemNumber_(targetRow.display.Bill_Number || targetRow.data.Bill_Number);
    var sessionId = normalizeItemNumber_(targetRow.display.Session_ID || targetRow.data.Session_ID);
    var printTable = readSheetRows_(TBK_CONSTANTS.SHEETS.PRINT_HISTORY);
    var eventId = 'PRT-' + generateUuid_().substring(0, 10).toUpperCase();
    var requestedBy = session.staffName + ' (' + session.staffId + ')';
    var eventRow = buildRowArray_(printTable.headerMap.headers, {
      Print_Event_ID: eventId,
      Order_ID: cleanOrderId,
      Bill_Number: billNumber,
      Session_ID: sessionId,
      Receipt_Type: rType,
      Print_Action: 'REPRINT',
      Requested_By: sanitizeForSheet_(requestedBy, 80),
      Requested_At: now,
      Print_Status: 'PRINT_REQUESTED'
    });
    appendRowsBatch_(printTable.sheet, [eventRow], [1, 2, 3, 4]);

    logSystemEvent_('ORDER_REPRINT', cleanOrderId, session.staffId, 'SUCCESS', 'Type=' + rType + ',Count=' + nextReprints);
  } finally {
    lock.releaseLock();
  }

  return getReceiptData(token, cleanOrderId, true);
}
