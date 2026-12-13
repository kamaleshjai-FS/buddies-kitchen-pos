/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Owner sales dashboard calculations in Asia/Kolkata timezone.
 * Strictly admin-only, independent of manual serial resets, excludes cancelled/incomplete orders.
 */

/**
 * Resolves a preset or custom date filter into inclusive yyyy-MM-dd bounds in Asia/Kolkata.
 */
function resolveSalesDateRange_(dateFilter, timezone) {
  var tz = timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE;
  var f = dateFilter || {};
  var preset = String(f.preset || 'TODAY').trim().toUpperCase();
  var now = new Date();
  var todayStr = formatInTimezone_(now, tz, 'yyyy-MM-dd');

  if (preset === 'TODAY') {
    return { preset: preset, dateFrom: todayStr, dateTo: todayStr };
  }
  if (preset === 'YESTERDAY') {
    var yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    var yestStr = formatInTimezone_(yest, tz, 'yyyy-MM-dd');
    return { preset: preset, dateFrom: yestStr, dateTo: yestStr };
  }
  if (preset === 'LAST_7_DAYS') {
    var start7 = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    return { preset: preset, dateFrom: formatInTimezone_(start7, tz, 'yyyy-MM-dd'), dateTo: todayStr };
  }
  if (preset === 'THIS_MONTH') {
    var monthStart = todayStr.substring(0, 8) + '01';
    return { preset: preset, dateFrom: monthStart, dateTo: todayStr };
  }
  if (preset === 'CUSTOM') {
    var fromStr = sanitizeText_(f.dateFrom || todayStr, 10);
    var toStr = sanitizeText_(f.dateTo || fromStr, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromStr) || !/^\d{4}-\d{2}-\d{2}$/.test(toStr)) {
      throwAppError_('INVALID_DATE_RANGE', 'Dates must use YYYY-MM-DD format.', false);
    }
    if (fromStr > toStr) {
      var tmp = fromStr;
      fromStr = toStr;
      toStr = tmp;
    }
    return { preset: preset, dateFrom: fromStr, dateTo: toStr };
  }

  return { preset: 'TODAY', dateFrom: todayStr, dateTo: todayStr };
}

/**
 * Admin-only: computes sales metrics, cash vs UPI split, refunds, and daily series.
 */
function getSalesSummary(token, dateFilter) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var settings = getSettingsMapInternal_();
  var timezone = settings.business_timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE;
  var range = resolveSalesDateRange_(dateFilter, timezone);

  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);

  var totalValidOrderValue = 0;
  var collectedRevenue = 0;
  var totalValidOrders = 0;
  var cashCollections = 0;
  var upiCollections = 0;
  var unpaidOrderValue = 0;
  var cancelledOrderCount = 0;
  var cancelledOrderValue = 0;
  var refundedAmount = 0;
  var pendingRefundAmount = 0;
  var totalFoodItemsSold = 0;
  var dailyMap = {};

  for (var i = 0; i < ordersTable.rows.length; i++) {
    var row = ordersTable.rows[i];
    var d = row.data;
    var disp = row.display;
    var commitStatus = String(d.Commit_Status || '').trim();
    if (commitStatus !== TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) {
      continue;
    }

    var bizDate = normalizeItemNumber_(disp.Business_Date || d.Business_Date);
    if (!bizDate) {
      var createdIso = toIsoStringSafe_(d.Created_At);
      if (createdIso) {
        bizDate = formatInTimezone_(new Date(createdIso), timezone, 'yyyy-MM-dd');
      }
    }
    if (!bizDate || bizDate < range.dateFrom || bizDate > range.dateTo) {
      continue;
    }

    var orderStatus = String(d.Order_Status || '').trim().toUpperCase();
    var grandTotal = roundCurrency_(d.Grand_Total);
    var paymentMethod = String(d.Payment_Method || '').trim().toUpperCase();
    var paymentStatus = String(d.Payment_Status || '').trim().toUpperCase();
    var refundStatus = String(d.Refund_Status || TBK_CONSTANTS.REFUND_STATUS.NONE).trim().toUpperCase();
    var itemCount = parseInt(d.Total_Items, 10) || 0;

    if (orderStatus === TBK_CONSTANTS.ORDER_STATUS.CANCELLED) {
      cancelledOrderCount++;
      cancelledOrderValue = roundCurrency_(cancelledOrderValue + grandTotal);
      if (refundStatus === TBK_CONSTANTS.REFUND_STATUS.REFUNDED) {
        refundedAmount = roundCurrency_(refundedAmount + grandTotal);
      } else if (refundStatus === TBK_CONSTANTS.REFUND_STATUS.PENDING) {
        pendingRefundAmount = roundCurrency_(pendingRefundAmount + grandTotal);
      }
      continue;
    }

    if (orderStatus !== TBK_CONSTANTS.ORDER_STATUS.COMPLETED) {
      continue;
    }

    totalValidOrders++;
    totalValidOrderValue = roundCurrency_(totalValidOrderValue + grandTotal);
    totalFoodItemsSold += itemCount;

    if (!dailyMap[bizDate]) {
      dailyMap[bizDate] = {
        date: bizDate,
        validOrderValue: 0,
        collectedRevenue: 0,
        orderCount: 0,
        cash: 0,
        upi: 0
      };
    }
    dailyMap[bizDate].orderCount++;
    dailyMap[bizDate].validOrderValue = roundCurrency_(dailyMap[bizDate].validOrderValue + grandTotal);

    if (paymentStatus === TBK_CONSTANTS.PAYMENT_STATUS.PAID) {
      collectedRevenue = roundCurrency_(collectedRevenue + grandTotal);
      dailyMap[bizDate].collectedRevenue = roundCurrency_(dailyMap[bizDate].collectedRevenue + grandTotal);
      if (paymentMethod === TBK_CONSTANTS.PAYMENT_METHOD.CASH) {
        cashCollections = roundCurrency_(cashCollections + grandTotal);
        dailyMap[bizDate].cash = roundCurrency_(dailyMap[bizDate].cash + grandTotal);
      } else if (paymentMethod === TBK_CONSTANTS.PAYMENT_METHOD.UPI) {
        upiCollections = roundCurrency_(upiCollections + grandTotal);
        dailyMap[bizDate].upi = roundCurrency_(dailyMap[bizDate].upi + grandTotal);
      }
    } else {
      unpaidOrderValue = roundCurrency_(unpaidOrderValue + grandTotal);
    }
  }

  var averageOrderValue = totalValidOrders > 0 ? roundCurrency_(totalValidOrderValue / totalValidOrders) : 0;

  var dailySeries = Object.keys(dailyMap)
    .sort()
    .map(function (dateKey) {
      return dailyMap[dateKey];
    });

  return {
    ok: true,
    range: range,
    timezone: timezone,
    summary: {
      totalValidOrderValue: totalValidOrderValue,
      collectedRevenue: collectedRevenue,
      totalValidOrders: totalValidOrders,
      cashCollections: cashCollections,
      upiCollections: upiCollections,
      unpaidOrderValue: unpaidOrderValue,
      cancelledOrderCount: cancelledOrderCount,
      cancelledOrderValue: cancelledOrderValue,
      refundedAmount: refundedAmount,
      pendingRefundAmount: pendingRefundAmount,
      averageOrderValue: averageOrderValue,
      totalFoodItemsSold: totalFoodItemsSold
    },
    dailySeries: dailySeries
  };
}

/**
 * Admin-only: aggregates bestselling food items for valid (committed, non-cancelled) orders.
 */
function getTopSellingItems(token, dateFilter) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var settings = getSettingsMapInternal_();
  var timezone = settings.business_timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE;
  var range = resolveSalesDateRange_(dateFilter, timezone);

  var ordersTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDERS);
  var itemsTable = readSheetRows_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);

  var validOrderIds = {};
  for (var i = 0; i < ordersTable.rows.length; i++) {
    var row = ordersTable.rows[i];
    var d = row.data;
    var disp = row.display;
    if (String(d.Commit_Status || '').trim() !== TBK_CONSTANTS.COMMIT_STATUS.COMMITTED) continue;
    if (String(d.Order_Status || '').trim().toUpperCase() !== TBK_CONSTANTS.ORDER_STATUS.COMPLETED) continue;

    var bizDate = normalizeItemNumber_(disp.Business_Date || d.Business_Date);
    if (!bizDate) {
      var createdIso = toIsoStringSafe_(d.Created_At);
      if (createdIso) {
        bizDate = formatInTimezone_(new Date(createdIso), timezone, 'yyyy-MM-dd');
      }
    }
    if (!bizDate || bizDate < range.dateFrom || bizDate > range.dateTo) continue;

    var orderId = normalizeItemNumber_(disp.Order_ID || d.Order_ID);
    validOrderIds[orderId] = true;
  }

  var agg = {};
  for (var j = 0; j < itemsTable.rows.length; j++) {
    var it = itemsTable.rows[j];
    var itemOrderId = normalizeItemNumber_(it.display.Order_ID || it.data.Order_ID);
    if (!validOrderIds[itemOrderId]) continue;

    var itemNum = normalizeItemNumber_(it.display.Item_Number || it.data.Item_Number);
    var baseFoodName = sanitizeText_(unsanitizeFromSheet_(it.data.Food_Name), 120);
    var variantLabel = sanitizeText_(unsanitizeFromSheet_(it.data.Variant), 20);
    var foodName = variantLabel ? baseFoodName + ' (' + variantLabel + ')' : baseFoodName;
    var qty = parseInt(it.data.Quantity, 10) || 0;
    var lineTotal = roundCurrency_(it.data.Line_Total);
    var key = itemNum + '::' + foodName;

    if (!agg[key]) {
      agg[key] = {
        itemNumber: itemNum,
        foodName: foodName,
        quantitySold: 0,
        salesValue: 0
      };
    }
    agg[key].quantitySold += qty;
    agg[key].salesValue = roundCurrency_(agg[key].salesValue + lineTotal);
  }

  var items = Object.keys(agg).map(function (k) {
    return agg[k];
  });
  items.sort(function (a, b) {
    if (b.quantitySold !== a.quantitySold) return b.quantitySold - a.quantitySold;
    return b.salesValue - a.salesValue;
  });

  return {
    ok: true,
    range: range,
    items: items
  };
}
