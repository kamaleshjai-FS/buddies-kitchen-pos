/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Order validation, transactional order creation with ScriptLock & idempotency,
 * partial-failure recovery, bill history search/pagination, and admin cancellation.
 */

function normalizeOrderVariant_(rawVariant) {
  var v = String(rawVariant || '').trim().toUpperCase();
  if (v === 'ROLL') return 'ROLL';
  if (v === 'MUG') return 'MUG';
  return '';
}

function formatVariantLabel_(normalizedVariant) {
  if (normalizedVariant === 'ROLL') return 'Roll';
  if (normalizedVariant === 'MUG') return 'Mug';
  return '';
}

/**
 * Validates order payload against live Menu sheet and calculates authoritative totals on the server.
 */
function validateOrderInternal_(orderInput) {
  if (!orderInput || typeof orderInput !== 'object') {
    throwAppError_('INVALID_ORDER', 'Order payload is required.', false);
  }
  var rawItems = Array.isArray(orderInput.items) ? orderInput.items : [];
  if (rawItems.length === 0) {
    throwAppError_('EMPTY_ORDER', 'Please add at least one item to the order.', false);
  }
  if (rawItems.length > 100) {
    throwAppError_('ORDER_TOO_LARGE', 'Order exceeds maximum allowed line items (100).', false);
  }

  var paymentMethod = String(orderInput.paymentMethod || '').trim().toUpperCase();
  if (paymentMethod !== TBK_CONSTANTS.PAYMENT_METHOD.CASH && paymentMethod !== TBK_CONSTANTS.PAYMENT_METHOD.UPI) {
    throwAppError_('PAYMENT_METHOD_REQUIRED', 'Please select Cash or UPI payment method.', false);
  }

  var paymentStatus = String(orderInput.paymentStatus || '').trim().toUpperCase();
  if (!paymentStatus) {
    paymentStatus = paymentMethod === TBK_CONSTANTS.PAYMENT_METHOD.CASH
      ? TBK_CONSTANTS.PAYMENT_STATUS.PAID
      : TBK_CONSTANTS.PAYMENT_STATUS.UNPAID;
  }
  if (paymentStatus !== TBK_CONSTANTS.PAYMENT_STATUS.PAID && paymentStatus !== TBK_CONSTANTS.PAYMENT_STATUS.UNPAID) {
    throwAppError_('INVALID_PAYMENT_STATUS', 'Payment status must be PAID or UNPAID.', false);
  }

  var menuData = loadValidatedMenuInternal_();
  var validatedItems = [];
  var priceChanges = [];
  var totalItems = 0;
  var subtotal = 0;

  for (var i = 0; i < rawItems.length; i++) {
    var line = rawItems[i] || {};
    var itemNumber = normalizeItemNumber_(line.itemNumber);
    var qty = parseInt(line.quantity, 10);
    var variantKey = normalizeOrderVariant_(line.variant);
    var instructions = sanitizeText_(line.cookingInstructions, TBK_CONSTANTS.MAX_INSTRUCTION_LEN);

    if (!itemNumber) {
      throwAppError_('INVALID_ITEM', 'Line ' + (i + 1) + ': Item number is required.', false);
    }
    if (isNaN(qty) || qty < 1 || qty > TBK_CONSTANTS.MAX_ITEM_QTY || Number(line.quantity) !== qty) {
      throwAppError_('INVALID_QUANTITY', 'Item #' + itemNumber + ': Quantity must be a whole number between 1 and ' + TBK_CONSTANTS.MAX_ITEM_QTY + '.', false);
    }

    if (menuData.duplicateNumbers.indexOf(itemNumber) !== -1) {
      throwAppError_('DUPLICATE_MENU_ITEM', 'Item #' + itemNumber + ' has duplicate entries in Menu sheet. Contact Admin.', false);
    }

    var menuItem = menuData.itemMap[itemNumber];
    if (!menuItem) {
      throwAppError_('ITEM_NOT_FOUND', 'Item #' + itemNumber + ' is not in the active menu.', false);
    }

    var effectiveUnitPrice = 0;
    var variantLabel = '';

    if (menuItem.hasVariants) {
      if (!variantKey) {
        throwAppError_('VARIANT_REQUIRED', 'Please select Roll or Mug variant for ' + menuItem.foodName + ' (#' + itemNumber + ').', false);
      }
      var variantInfo = menuItem.variants ? menuItem.variants[variantKey] : null;
      variantLabel = formatVariantLabel_(variantKey);
      if (!variantInfo || variantInfo.price === null || variantInfo.price <= 0) {
        throwAppError_('VARIANT_UNAVAILABLE', menuItem.foodName + ' (' + variantLabel + ') is not available.', false);
      }
      if (!variantInfo.available) {
        throwAppError_('ITEM_UNAVAILABLE', menuItem.foodName + ' (' + variantLabel + ') is currently unavailable.', false);
      }
      effectiveUnitPrice = roundCurrency_(variantInfo.price);
    } else {
      if (variantKey) {
        throwAppError_('INVALID_VARIANT', 'Item #' + itemNumber + ' (' + menuItem.foodName + ') does not support Roll/Mug variants.', false);
      }
      if (menuItem.priceMissing || menuItem.unitPrice <= 0) {
        throwAppError_('PRICE_NOT_CONFIGURED', menuItem.foodName + ' (#' + itemNumber + ') cannot be billed until its price is configured.', false);
      }
      if (!menuItem.available) {
        throwAppError_('ITEM_UNAVAILABLE', menuItem.foodName + ' (#' + itemNumber + ') is currently unavailable.', false);
      }
      effectiveUnitPrice = roundCurrency_(menuItem.unitPrice);
    }

    if (line.expectedUnitPrice !== undefined && line.expectedUnitPrice !== null && line.expectedUnitPrice !== '') {
      var expectedPrice = roundCurrency_(line.expectedUnitPrice);
      if (expectedPrice !== effectiveUnitPrice) {
        priceChanges.push({
          itemNumber: itemNumber,
          foodName: variantLabel ? menuItem.foodName + ' (' + variantLabel + ')' : menuItem.foodName,
          variant: variantLabel,
          previousPrice: expectedPrice,
          currentPrice: effectiveUnitPrice
        });
      }
    }

    var lineTotal = roundCurrency_(effectiveUnitPrice * qty);
    totalItems += qty;
    subtotal = roundCurrency_(subtotal + lineTotal);

    validatedItems.push({
      itemNumber: itemNumber,
      foodName: menuItem.foodName,
      variant: variantLabel,
      quantity: qty,
      unitPrice: effectiveUnitPrice,
      lineTotal: lineTotal,
      cookingInstructions: instructions
    });
  }

  var grandTotal = subtotal;

  // Require explicit staff confirmation if menu prices changed since frontend loaded
  if (priceChanges.length > 0 && orderInput.confirmUpdatedPrices !== true) {
    throwAppError_(
      'PRICE_CHANGED',
      'Menu prices changed while billing was in progress. Please review and confirm the updated total.',
      false,
      {
        priceChanges: priceChanges,
        updatedGrandTotal: grandTotal,
        updatedMenu: menuData.items
      }
    );
  }

  var amountReceived = 0;
  var changeAmount = 0;
  if (paymentMethod === TBK_CONSTANTS.PAYMENT_METHOD.CASH) {
    if (orderInput.amountReceived !== undefined && orderInput.amountReceived !== null && orderInput.amountReceived !== '') {
      amountReceived = roundCurrency_(orderInput.amountReceived);
      if (!isFinite(amountReceived) || amountReceived < 0) {
        throwAppError_('INVALID_AMOUNT_RECEIVED', 'Amount received must be a valid non-negative amount.', false);
      }
      if (paymentStatus === TBK_CONSTANTS.PAYMENT_STATUS.PAID && amountReceived > 0 && amountReceived < grandTotal) {
        throwAppError_(
          'INSUFFICIENT_CASH',
          'Cash received (Rs.' + amountReceived + ') is less than total (Rs.' + grandTotal + ').',
          false
        );
      }
      if (amountReceived > grandTotal) {
        changeAmount = roundCurrency_(amountReceived - grandTotal);
      }
    } else if (paymentStatus === TBK_CONSTANTS.PAYMENT_STATUS.PAID) {
      amountReceived = grandTotal;
      changeAmount = 0;
    }
  }

  var customerName = sanitizeText_(orderInput.customerName, TBK_CONSTANTS.MAX_CUSTOMER_NAME_LEN);
  var overallInstructions = sanitizeText_(orderInput.overallInstructions, TBK_CONSTANTS.MAX_OVERALL_NOTE_LEN);
  var orderSource = String(orderInput.orderSource || TBK_CONSTANTS.ORDER_SOURCE.MANUAL).trim().toUpperCase();
  if (orderSource !== TBK_CONSTANTS.ORDER_SOURCE.MANUAL) {
    orderSource = TBK_CONSTANTS.ORDER_SOURCE.MANUAL;
  }

  return {
    customerName: customerName,
    overallInstructions: overallInstructions,
    orderSource: orderSource,
    paymentMethod: paymentMethod,
    paymentStatus: paymentStatus,
    amountReceived: amountReceived,
    changeAmount: changeAmount,
    totalItems: totalItems,
    subtotal: subtotal,
    grandTotal: grandTotal,
    items: validatedItems
  };
}

/**
 * Authenticated endpoint to validate an order without saving it.
 */
function validateOrder(token, orderInput) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var validated = validateOrderInternal_(orderInput);
  return {
    ok: true,
    validated: validated
  };
}

/**
 * Saves an order atomically under centralized ScriptLock with idempotency and partial-failure recovery.
 */
function saveOrder(token, orderInput) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);

  var idempotencyKey = sanitizeText_(orderInput && orderInput.idempotencyKey, 100);
  if (!idempotencyKey || idempotencyKey.length < 8) {
    throwAppError_('IDEMPOTENCY_KEY_REQUIRED', 'Valid idempotency key is required.', false);
  }

  var validated = validateOrderInternal_(orderInput);
  var payloadHash = computeOrderPayloadHash_(validated);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_(
      'SYSTEM_BUSY',
      'Counter is busy saving another order. Your cart is safe — please retry.',
      true
    );
  }

  var props = PropertiesService.getScriptProperties();
  var pendingPropKey = 'PENDING_TX_' + idempotencyKey;

  try {
    var settingsState = readSettingsStateInternal_();
    var settings = settingsState.map;
    var timezone = settings.business_timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE;

    var ordersSheet = getSheetOrThrow_(TBK_CONSTANTS.SHEETS.ORDERS);
    var ordersHeaderMap = getHeaderMap_(ordersSheet);
    var ordersLastRow = ordersSheet.getLastRow();
    var idemColIdx = ordersHeaderMap.indexByName.Idempotency_Key + 1;

    // 1. Fast 1-column scan for existing Idempotency_Key
    var existingRowNum = 0;
    if (ordersLastRow >= 2 && idemColIdx >= 1) {
      var idemValues = ordersSheet.getRange(2, idemColIdx, ordersLastRow - 1, 1).getValues();
      for (var i = 0; i < idemValues.length; i++) {
        if (String(idemValues[i][0] || '').trim() === idempotencyKey) {
          existingRowNum = i + 2;
          break;
        }
      }
    }

    if (existingRowNum > 0) {
      var rowValues = ordersSheet.getRange(existingRowNum, 1, 1, ordersHeaderMap.headers.length).getValues()[0];
      var existingData = {};
      var existingDisp = {};
      for (var h = 0; h < ordersHeaderMap.headers.length; h++) {
        var cName = String(ordersHeaderMap.headers[h] || '').trim();
        if (cName) {
          var cVal = rowValues[h];
          existingData[cName] = cVal;
          existingDisp[cName] = cVal === null || cVal === undefined ? '' : (cVal instanceof Date ? cVal.toISOString() : String(cVal));
        }
      }
      var existingOrderRow = { rowNumber: existingRowNum, data: existingData, display: existingDisp };
      var itemsTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);

      var existingHash = String(existingOrderRow.data.Payload_Hash || '').trim();
      if (existingHash && existingHash !== payloadHash) {
        throwAppError_(
          'IDEMPOTENCY_CONFLICT',
          'This submission key was already used for a different order.',
          false
        );
      }

      var existingCommit = String(existingOrderRow.data.Commit_Status || '').trim();
      var existingOrderId = normalizeItemNumber_(existingOrderRow.display.Order_ID || existingOrderRow.data.Order_ID);

      if (existingCommit === TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) {
        props.deleteProperty(pendingPropKey);
        return {
          ok: true,
          idempotentReplay: true,
          order: buildOrderDtoFromRows_(existingOrderRow, findItemsForOrder_(itemsTable.rows, existingOrderId), settings)
        };
      }

      // Recover PENDING order row that did not finish committing Order_Items
      if (existingCommit === TBK_CONSTANTS.COMMIT_STATUS.PENDING) {
        var recoveredOrder = recoverPendingOrderRowLocked_(
          existingOrderRow,
          itemsTable,
          validated,
          settings
        );
        props.deleteProperty(pendingPropKey);
        logSystemEvent_('ORDER_RECOVERED', existingOrderId, session.staffId, 'SUCCESS', 'Recovered PENDING order');
        return {
          ok: true,
          recovered: true,
          order: recoveredOrder
        };
      }

      throwAppError_(
        'ORDER_INCOMPLETE',
        'Previous save attempt ended in an incomplete state. Please refresh and start a new bill.',
        false
      );
    }

    // 2. Check ScriptProperties for an allocated bill number whose Orders row write failed mid-flight
    var allocation = null;
    var orderId = '';
    var pendingMetaRaw = props.getProperty(pendingPropKey);
    if (pendingMetaRaw) {
      try {
        var pendingMeta = JSON.parse(pendingMetaRaw);
        if (pendingMeta.payloadHash && pendingMeta.payloadHash !== payloadHash) {
          throwAppError_('IDEMPOTENCY_CONFLICT', 'Submission key conflicts with an earlier pending order.', false);
        }
        orderId = pendingMeta.orderId;
        allocation = {
          sessionId: pendingMeta.sessionId,
          billNumber: pendingMeta.billNumber
        };
      } catch (parseErr) {
        if (parseErr && String(parseErr.message || '').indexOf('IDEMPOTENCY_CONFLICT') !== -1) {
          throw parseErr;
        }
      }
    }

    if (!allocation) {
      allocation = allocateBillNumberLocked_(settingsState);
      orderId = generateUuid_();
      props.setProperty(
        pendingPropKey,
        JSON.stringify({
          orderId: orderId,
          sessionId: allocation.sessionId,
          billNumber: allocation.billNumber,
          payloadHash: payloadHash,
          createdAt: nowIso_()
        })
      );
    }

    var nowDate = new Date();
    var nowIso = nowDate.toISOString();
    var businessDate = formatInTimezone_(nowDate, timezone, 'yyyy-MM-dd');

    // 3. Write Orders row as PENDING first
    var orderRecord = {
      Order_ID: orderId,
      Bill_Number: allocation.billNumber,
      Session_ID: allocation.sessionId,
      Business_Date: businessDate,
      Created_At: nowIso,
      Customer_Name: sanitizeForSheet_(validated.customerName, TBK_CONSTANTS.MAX_CUSTOMER_NAME_LEN),
      Staff_ID: session.staffId,
      Staff_Name: sanitizeForSheet_(session.staffName, 80),
      Order_Source: validated.orderSource,
      Total_Items: validated.totalItems,
      Subtotal: validated.subtotal,
      Grand_Total: validated.grandTotal,
      Payment_Method: validated.paymentMethod,
      Payment_Status: validated.paymentStatus,
      Amount_Received: validated.amountReceived,
      Change_Amount: validated.changeAmount,
      Order_Status: TBK_CONSTANTS.ORDER_STATUS.COMPLETED,
      Overall_Instructions: sanitizeForSheet_(validated.overallInstructions, TBK_CONSTANTS.MAX_OVERALL_NOTE_LEN),
      Commit_Status: TBK_CONSTANTS.COMMIT_STATUS.PENDING,
      Print_Status: 'PENDING',
      Reprint_Count: 0,
      Idempotency_Key: idempotencyKey,
      Payload_Hash: payloadHash,
      Cancelled_At: '',
      Cancelled_By: '',
      Cancellation_Reason: '',
      Refund_Status: TBK_CONSTANTS.REFUND_STATUS.NONE,
      Updated_At: nowIso
    };

    var orderRowArray = buildRowArray_(ordersHeaderMap.headers, orderRecord);
    var insertedOrderRowNum = appendRowsBatch_(ordersSheet, [orderRowArray], null, true);

    // Optional test/fault-injection hook for verifying partial-failure recovery safely
    if (orderInput._simulatePartialFailureAfterOrderWrite === true && parseBoolean_(settings.demo_mode)) {
      throwAppError_('SIMULATED_PARTIAL_FAILURE', 'Simulated partial failure after writing Orders row.', true);
    }

    // 4. Write Order_Items rows in one batch
    var itemsSheet = getSheetOrThrow_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);
    ensureSheetHeaders_(itemsSheet, TBK_SHEET_SCHEMAS.Order_Items);
    var itemsHeaders = getHeaderMap_(itemsSheet).headers;
    var itemRowsToAppend = [];
    var dtoItems = [];
    for (var j = 0; j < validated.items.length; j++) {
      var item = validated.items[j];
      var orderItemId = generateUuid_();
      var itemRec = {
        Order_Item_ID: orderItemId,
        Order_ID: orderId,
        Bill_Number: allocation.billNumber,
        Session_ID: allocation.sessionId,
        Item_Number: item.itemNumber,
        Food_Name: sanitizeForSheet_(item.foodName, 120),
        Quantity: item.quantity,
        Unit_Price: item.unitPrice,
        Line_Total: item.lineTotal,
        Cooking_Instructions: sanitizeForSheet_(item.cookingInstructions, TBK_CONSTANTS.MAX_INSTRUCTION_LEN),
        Created_At: nowIso,
        Variant: sanitizeForSheet_(item.variant || '', 20)
      };
      itemRowsToAppend.push(buildRowArray_(itemsHeaders, itemRec));
      dtoItems.push({
        orderItemId: orderItemId,
        itemNumber: item.itemNumber,
        foodName: item.foodName,
        variant: item.variant || '',
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        cookingInstructions: item.cookingInstructions
      });
    }
    appendRowsBatch_(itemsSheet, itemRowsToAppend, null, true);

    // 5. Commit Orders row atomically via batchUpdateSheetRanges_
    var ss = getSpreadsheet_();
    var commitColIdx = ordersHeaderMap.indexByName.Commit_Status + 1;
    var updatedAtColIdx = ordersHeaderMap.indexByName.Updated_At + 1;
    var commitColLetter = colIndexToLetter_(commitColIdx);
    var updatedAtColLetter = colIndexToLetter_(updatedAtColIdx);
    var commitTime = nowIso_();

    batchUpdateSheetRanges_(ss, [
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: commitColLetter + insertedOrderRowNum,
        values: [[TBK_CONSTANTS.COMMIT_STATUS.COMMITTED]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: updatedAtColLetter + insertedOrderRowNum,
        values: [[commitTime]]
      }
    ]);

    props.deleteProperty(pendingPropKey);

    logSystemEvent_(
      'ORDER_CREATED',
      orderId,
      session.staffId,
      'SUCCESS',
      allocation.sessionId + ' #' + allocation.billNumber + ' Total=' + validated.grandTotal
    );

    var finalOrderDto = {
      orderId: orderId,
      shortOrderRef: getShortOrderRef_(orderId),
      billNumber: allocation.billNumber,
      sessionId: allocation.sessionId,
      businessDate: businessDate,
      createdAt: nowIso,
      displayDate: formatInTimezone_(nowDate, timezone, 'dd-MM-yyyy'),
      displayTime: formatInTimezone_(nowDate, timezone, 'hh:mm a'),
      customerName: validated.customerName,
      staffId: session.staffId,
      staffName: session.staffName,
      orderSource: validated.orderSource,
      totalItems: validated.totalItems,
      subtotal: validated.subtotal,
      grandTotal: validated.grandTotal,
      paymentMethod: validated.paymentMethod,
      paymentStatus: validated.paymentStatus,
      amountReceived: validated.amountReceived,
      changeAmount: validated.changeAmount,
      orderStatus: TBK_CONSTANTS.ORDER_STATUS.COMPLETED,
      overallInstructions: validated.overallInstructions,
      commitStatus: TBK_CONSTANTS.COMMIT_STATUS.COMMITTED,
      printStatus: 'PENDING',
      reprintCount: 0,
      idempotencyKey: idempotencyKey,
      cancelledAt: '',
      cancelledBy: '',
      cancellationReason: '',
      refundStatus: TBK_CONSTANTS.REFUND_STATUS.NONE,
      items: dtoItems
    };

    return {
      ok: true,
      idempotentReplay: false,
      order: finalOrderDto
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Completes a PENDING Orders row during idempotent retry under ScriptLock.
 */
function recoverPendingOrderRowLocked_(orderRow, itemsTable, validated, settings) {
  var ss = getSpreadsheet_();
  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
  var orderId = normalizeItemNumber_(orderRow.display.Order_ID || orderRow.data.Order_ID);
  var billNumber = formatBillNumber_(orderRow.display.Bill_Number || orderRow.data.Bill_Number);
  var sessionId = normalizeItemNumber_(orderRow.display.Session_ID || orderRow.data.Session_ID);
  var existingItems = findItemsForOrder_(itemsTable.rows, orderId);

  if (existingItems.length === 0) {
    var nowIso = toIsoStringSafe_(orderRow.data.Created_At) || nowIso_();
    var toAppend = [];
    for (var j = 0; j < validated.items.length; j++) {
      var item = validated.items[j];
      toAppend.push(
        buildRowArray_(itemsTable.headerMap.headers, {
          Order_Item_ID: generateUuid_(),
          Order_ID: orderId,
          Bill_Number: billNumber,
          Session_ID: sessionId,
          Item_Number: item.itemNumber,
          Food_Name: sanitizeForSheet_(item.foodName, 120),
          Quantity: item.quantity,
          Unit_Price: item.unitPrice,
          Line_Total: item.lineTotal,
          Cooking_Instructions: sanitizeForSheet_(item.cookingInstructions, TBK_CONSTANTS.MAX_INSTRUCTION_LEN),
          Created_At: nowIso,
          Variant: sanitizeForSheet_(item.variant || '', 20)
        })
      );
    }
    appendRowsBatch_(itemsTable.sheet, toAppend, [1, 2, 3, 4, 5]);
    existingItems = findItemsForOrder_(readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS).rows, orderId);
  }

  var commitCol = colIndexToLetter_(ordersTable.headerMap.indexByName.Commit_Status + 1);
  var updCol = colIndexToLetter_(ordersTable.headerMap.indexByName.Updated_At + 1);
  var now = nowIso_();
  batchUpdateSheetRanges_(ss, [
    {
      sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
      a1Range: commitCol + orderRow.rowNumber,
      values: [[TBK_CONSTANTS.COMMIT_STATUS.COMMITTED]]
    },
    {
      sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
      a1Range: updCol + orderRow.rowNumber,
      values: [[now]]
    }
  ]);

  orderRow.data.Commit_Status = TBK_CONSTANTS.COMMIT_STATUS.COMMITTED;
  return buildOrderDtoFromRows_(orderRow, existingItems, settings);
}

/**
 * Finds all Order_Items rows belonging to a permanent Order_ID.
 */
function findItemsForOrder_(itemRows, orderId) {
  var result = [];
  for (var i = 0; i < itemRows.length; i++) {
    var d = itemRows[i].data;
    var disp = itemRows[i].display;
    var rowOrderId = normalizeItemNumber_(disp.Order_ID || d.Order_ID);
    if (rowOrderId === orderId) {
      result.push({
        orderItemId: normalizeItemNumber_(disp.Order_Item_ID || d.Order_Item_ID),
        itemNumber: normalizeItemNumber_(disp.Item_Number || d.Item_Number),
        foodName: sanitizeText_(unsanitizeFromSheet_(d.Food_Name), 120),
        variant: sanitizeText_(unsanitizeFromSheet_(d.Variant), 20),
        quantity: parseInt(d.Quantity, 10) || 0,
        unitPrice: roundCurrency_(d.Unit_Price),
        lineTotal: roundCurrency_(d.Line_Total),
        cookingInstructions: sanitizeText_(unsanitizeFromSheet_(d.Cooking_Instructions), TBK_CONSTANTS.MAX_INSTRUCTION_LEN)
      });
    }
  }
  return result;
}

/**
 * Builds a clean, JSON-serializable Order DTO from sheet rows.
 */
function buildOrderDtoFromRows_(orderRow, itemsList, settings) {
  var d = orderRow.data;
  var disp = orderRow.display;
  var timezone = (settings && settings.business_timezone) || TBK_CONSTANTS.DEFAULT_TIMEZONE;
  var createdIso = toIsoStringSafe_(d.Created_At);
  var createdDate = createdIso ? new Date(createdIso) : new Date();
  var orderId = normalizeItemNumber_(disp.Order_ID || d.Order_ID);
  var billNumberRaw = normalizeItemNumber_(disp.Bill_Number || d.Bill_Number);
  var billNumber = /^\d+$/.test(billNumberRaw) ? formatBillNumber_(billNumberRaw) : billNumberRaw;

  return {
    orderId: orderId,
    shortOrderRef: getShortOrderRef_(orderId),
    billNumber: billNumber,
    sessionId: normalizeItemNumber_(disp.Session_ID || d.Session_ID),
    businessDate: normalizeItemNumber_(disp.Business_Date || d.Business_Date),
    createdAt: createdIso,
    displayDate: formatInTimezone_(createdDate, timezone, 'dd-MM-yyyy'),
    displayTime: formatInTimezone_(createdDate, timezone, 'hh:mm a'),
    customerName: sanitizeText_(unsanitizeFromSheet_(d.Customer_Name), TBK_CONSTANTS.MAX_CUSTOMER_NAME_LEN),
    staffId: normalizeItemNumber_(disp.Staff_ID || d.Staff_ID),
    staffName: sanitizeText_(unsanitizeFromSheet_(d.Staff_Name), 80),
    orderSource: String(d.Order_Source || TBK_CONSTANTS.ORDER_SOURCE.MANUAL),
    totalItems: parseInt(d.Total_Items, 10) || 0,
    subtotal: roundCurrency_(d.Subtotal),
    grandTotal: roundCurrency_(d.Grand_Total),
    paymentMethod: String(d.Payment_Method || ''),
    paymentStatus: String(d.Payment_Status || ''),
    amountReceived: roundCurrency_(d.Amount_Received),
    changeAmount: roundCurrency_(d.Change_Amount),
    orderStatus: String(d.Order_Status || ''),
    overallInstructions: sanitizeText_(unsanitizeFromSheet_(d.Overall_Instructions), TBK_CONSTANTS.MAX_OVERALL_NOTE_LEN),
    commitStatus: String(d.Commit_Status || ''),
    printStatus: String(d.Print_Status || ''),
    reprintCount: parseInt(d.Reprint_Count, 10) || 0,
    idempotencyKey: String(d.Idempotency_Key || ''),
    cancelledAt: toIsoStringSafe_(d.Cancelled_At),
    cancelledBy: sanitizeText_(unsanitizeFromSheet_(d.Cancelled_By), 80),
    cancellationReason: sanitizeText_(unsanitizeFromSheet_(d.Cancellation_Reason), TBK_CONSTANTS.MAX_CANCEL_REASON_LEN),
    refundStatus: String(d.Refund_Status || TBK_CONSTANTS.REFUND_STATUS.NONE),
    items: itemsList || []
  };
}

/**
 * Retrieves a single committed order by permanent Order_ID.
 */
function getOrderById(token, orderId) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var cleanId = normalizeItemNumber_(orderId);
  if (!cleanId) {
    throwAppError_('INVALID_INPUT', 'Order ID is required.', false);
  }
  var settings = getSettingsMapInternal_();
  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
  var targetRow = null;
  for (var i = 0; i < ordersTable.rows.length; i++) {
    var rowId = normalizeItemNumber_(ordersTable.rows[i].display.Order_ID || ordersTable.rows[i].data.Order_ID);
    if (rowId === cleanId) {
      targetRow = ordersTable.rows[i];
      break;
    }
  }
  if (!targetRow) {
    throwAppError_('ORDER_NOT_FOUND', 'Order not found.', false);
  }
  var itemsTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);
  var items = findItemsForOrder_(itemsTable.rows, cleanId);
  return {
    ok: true,
    order: buildOrderDtoFromRows_(targetRow, items, settings)
  };
}

/**
 * Returns paginated and filtered bill history.
 */
function getOrderHistory(token, filters) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var f = filters || {};
  var search = sanitizeText_(f.search || '', 80).toLowerCase();
  var dateFrom = sanitizeText_(f.dateFrom || '', 20);
  var dateTo = sanitizeText_(f.dateTo || '', 20);
  var sessionIdFilter = sanitizeText_(f.sessionId || '', 40);
  var paymentMethodFilter = sanitizeText_(f.paymentMethod || '', 20).toUpperCase();
  var orderStatusFilter = sanitizeText_(f.orderStatus || '', 20).toUpperCase();
  var page = Math.max(parseInt(f.page || '1', 10) || 1, 1);
  var pageSize = Math.min(Math.max(parseInt(f.pageSize || '20', 10) || 20, 1), 100);

  var settings = getSettingsMapInternal_();
  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
  var itemsTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);

  // Index items by Order_ID once for O(1) lookup
  var itemsByOrder = {};
  for (var k = 0; k < itemsTable.rows.length; k++) {
    var itRow = itemsTable.rows[k];
    var oid = normalizeItemNumber_(itRow.display.Order_ID || itRow.data.Order_ID);
    if (!itemsByOrder[oid]) itemsByOrder[oid] = [];
    itemsByOrder[oid].push({
      orderItemId: normalizeItemNumber_(itRow.display.Order_Item_ID || itRow.data.Order_Item_ID),
      itemNumber: normalizeItemNumber_(itRow.display.Item_Number || itRow.data.Item_Number),
      foodName: sanitizeText_(unsanitizeFromSheet_(itRow.data.Food_Name), 120),
      quantity: parseInt(itRow.data.Quantity, 10) || 0,
      unitPrice: roundCurrency_(itRow.data.Unit_Price),
      lineTotal: roundCurrency_(itRow.data.Line_Total),
      cookingInstructions: sanitizeText_(unsanitizeFromSheet_(itRow.data.Cooking_Instructions), TBK_CONSTANTS.MAX_INSTRUCTION_LEN)
    });
  }

  var sessionsMap = {};
  var matched = [];

  for (var i = ordersTable.rows.length - 1; i >= 0; i--) {
    var row = ordersTable.rows[i];
    var commitStatus = String(row.data.Commit_Status || '').trim();
    if (commitStatus !== TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) {
      continue;
    }

    var dto = buildOrderDtoFromRows_(row, itemsByOrder[normalizeItemNumber_(row.display.Order_ID || row.data.Order_ID)] || [], settings);
    if (dto.sessionId) sessionsMap[dto.sessionId] = true;

    if (sessionIdFilter && dto.sessionId !== sessionIdFilter) continue;
    if (paymentMethodFilter && dto.paymentMethod !== paymentMethodFilter) continue;
    if (orderStatusFilter && dto.orderStatus !== orderStatusFilter) continue;
    if (dateFrom && dto.businessDate < dateFrom) continue;
    if (dateTo && dto.businessDate > dateTo) continue;

    if (search) {
      var haystack = (
        dto.billNumber + ' ' +
        dto.orderId + ' ' +
        dto.shortOrderRef + ' ' +
        dto.customerName + ' ' +
        dto.sessionId
      ).toLowerCase();
      if (haystack.indexOf(search) === -1) continue;
    }

    matched.push(dto);
  }

  var totalCount = matched.length;
  var totalPages = Math.max(Math.ceil(totalCount / pageSize), 1);
  if (page > totalPages) page = totalPages;
  var startIdx = (page - 1) * pageSize;
  var paged = matched.slice(startIdx, startIdx + pageSize);

  return {
    ok: true,
    orders: paged,
    totalCount: totalCount,
    page: page,
    pageSize: pageSize,
    totalPages: totalPages,
    availableSessions: Object.keys(sessionsMap).sort().reverse()
  };
}

/**
 * Admin-only: cancels a finalized order with reason and refund status.
 * Preserves the row and original bill number; excludes from valid sales totals.
 */
function cancelOrder(token, orderId, reason, refundStatus) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var cleanId = normalizeItemNumber_(orderId);
  var cleanReason = sanitizeText_(reason, TBK_CONSTANTS.MAX_CANCEL_REASON_LEN);
  var cleanRefund = String(refundStatus || TBK_CONSTANTS.REFUND_STATUS.NONE).trim().toUpperCase();

  if (!cleanId) {
    throwAppError_('INVALID_INPUT', 'Order ID is required.', false);
  }
  if (!cleanReason || cleanReason.length < 3) {
    throwAppError_('REASON_REQUIRED', 'Please enter a valid cancellation reason (at least 3 characters).', false);
  }
  if (
    cleanRefund !== TBK_CONSTANTS.REFUND_STATUS.NONE &&
    cleanRefund !== TBK_CONSTANTS.REFUND_STATUS.PENDING &&
    cleanRefund !== TBK_CONSTANTS.REFUND_STATUS.REFUNDED
  ) {
    throwAppError_('INVALID_REFUND_STATUS', 'Refund status must be NONE, PENDING, or REFUNDED.', false);
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'System is busy. Please retry cancellation.', true);
  }

  try {
    var settings = getSettingsMapInternal_();
    var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
    var targetRow = null;
    for (var i = 0; i < ordersTable.rows.length; i++) {
      var rowId = normalizeItemNumber_(ordersTable.rows[i].display.Order_ID || ordersTable.rows[i].data.Order_ID);
      if (rowId === cleanId) {
        targetRow = ordersTable.rows[i];
        break;
      }
    }
    if (!targetRow) {
      throwAppError_('ORDER_NOT_FOUND', 'Order not found.', false);
    }
    if (String(targetRow.data.Commit_Status || '').trim() !== TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) {
      throwAppError_('INVALID_STATE', 'Only committed orders can be cancelled.', false);
    }
    if (String(targetRow.data.Order_Status || '').trim() === TBK_CONSTANTS.ORDER_STATUS.CANCELLED) {
      throwAppError_('ALREADY_CANCELLED', 'This bill is already cancelled.', false);
    }

    var ss = getSpreadsheet_();
    var now = nowIso_();
    var cancelledByLabel = session.staffName + ' (' + session.staffId + ')';
    var h = ordersTable.headerMap.indexByName;
    var rowNum = targetRow.rowNumber;

    batchUpdateSheetRanges_(ss, [
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Order_Status + 1) + rowNum,
        values: [[TBK_CONSTANTS.ORDER_STATUS.CANCELLED]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Cancelled_At + 1) + rowNum,
        values: [[now]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Cancelled_By + 1) + rowNum,
        values: [[sanitizeForSheet_(cancelledByLabel, 80)]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Cancellation_Reason + 1) + rowNum,
        values: [[sanitizeForSheet_(cleanReason, TBK_CONSTANTS.MAX_CANCEL_REASON_LEN)]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Refund_Status + 1) + rowNum,
        values: [[cleanRefund]]
      },
      {
        sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
        a1Range: colIndexToLetter_(h.Updated_At + 1) + rowNum,
        values: [[now]]
      }
    ]);

    logSystemEvent_('ORDER_CANCELLED', cleanId, session.staffId, 'SUCCESS', 'Reason=' + cleanReason + ',Refund=' + cleanRefund);

    return getOrderById(token, cleanId);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Admin-only (or server maintenance): recovers or marks incomplete PENDING orders
 * without ever duplicating orders or reusing allocated bill numbers.
 */
function recoverIncompleteOrders(token) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'Counter is busy. Please retry.', true);
  }

  try {
    var ss = getSpreadsheet_();
    var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
    var itemsTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);
    var h = ordersTable.headerMap.indexByName;
    var recoveredCount = 0;
    var markedIncompleteCount = 0;
    var now = nowIso_();

    for (var i = 0; i < ordersTable.rows.length; i++) {
      var row = ordersTable.rows[i];
      if (String(row.data.Commit_Status || '').trim() !== TBK_CONSTANTS.COMMIT_STATUS.PENDING) {
        continue;
      }
      var orderId = normalizeItemNumber_(row.display.Order_ID || row.data.Order_ID);
      var linkedItems = findItemsForOrder_(itemsTable.rows, orderId);
      var sumItems = 0;
      var sumTotal = 0;
      for (var j = 0; j < linkedItems.length; j++) {
        sumItems += linkedItems[j].quantity;
        sumTotal = roundCurrency_(sumTotal + linkedItems[j].lineTotal);
      }

      var expectedItems = parseInt(row.data.Total_Items, 10) || 0;
      var expectedTotal = roundCurrency_(row.data.Grand_Total);

      if (linkedItems.length > 0 && sumItems === expectedItems && sumTotal === expectedTotal) {
        batchUpdateSheetRanges_(ss, [
          {
            sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
            a1Range: colIndexToLetter_(h.Commit_Status + 1) + row.rowNumber,
            values: [[TBK_CONSTANTS.COMMIT_STATUS.COMMITTED]]
          },
          {
            sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
            a1Range: colIndexToLetter_(h.Updated_At + 1) + row.rowNumber,
            values: [[now]]
          }
        ]);
        recoveredCount++;
      } else {
        batchUpdateSheetRanges_(ss, [
          {
            sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
            a1Range: colIndexToLetter_(h.Commit_Status + 1) + row.rowNumber,
            values: [[TBK_CONSTANTS.COMMIT_STATUS.FAILED_PARTIAL]]
          },
          {
            sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
            a1Range: colIndexToLetter_(h.Order_Status + 1) + row.rowNumber,
            values: [[TBK_CONSTANTS.ORDER_STATUS.INCOMPLETE]]
          },
          {
            sheetName: TBK_CONSTANTS.SHEETS.ORDERS,
            a1Range: colIndexToLetter_(h.Updated_At + 1) + row.rowNumber,
            values: [[now]]
          }
        ]);
        markedIncompleteCount++;
      }
    }

    logSystemEvent_(
      'RECOVER_INCOMPLETE_ORDERS',
      ss.getId(),
      session.staffId,
      'SUCCESS',
      'Recovered=' + recoveredCount + ',Incomplete=' + markedIncompleteCount
    );

    return {
      ok: true,
      recoveredCount: recoveredCount,
      markedIncompleteCount: markedIncompleteCount
    };
  } finally {
    lock.releaseLock();
  }
}
