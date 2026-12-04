/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Menu loading, lookup indexing, and validation against Google Sheets.
 */

/**
 * Loads active menu items from Google Sheets without exposing server secrets.
 * Validates duplicate item numbers, missing names, and invalid prices.
 */
function loadValidatedMenuInternal_() {
  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.MENU, true);
  var items = [];
  var itemMap = {};
  var seenNumbers = {};
  var duplicateNumbers = {};
  var warnings = [];

  for (var i = 0; i < table.rows.length; i++) {
    var row = table.rows[i];
    var rawNum = row.display.Item_Number !== undefined && row.display.Item_Number !== ''
      ? row.display.Item_Number
      : row.data.Item_Number;
    var itemNumber = normalizeItemNumber_(rawNum);
    var foodName = sanitizeText_(unsanitizeFromSheet_(row.data.Food_Name), 120);
    var category = sanitizeText_(unsanitizeFromSheet_(row.data.Category), 60) || 'General';
    var priceRaw = row.data.Unit_Price;
    var priceNormalized = typeof priceRaw === 'string'
      ? priceRaw.replace(/Rs\.?|₹|,/gi, '').trim()
      : priceRaw;
    var unitPrice = Number(priceNormalized);
    // Treat blank Available/Active cells (when owner types a new row manually) as TRUE;
    // explicit FALSE / NO / 0 disables availability or visibility.
    var availRaw = row.data.Available;
    var activeRaw = row.data.Active;
    var available = availRaw === '' || availRaw === null || availRaw === undefined ? true : parseBoolean_(availRaw);
    var active = activeRaw === '' || activeRaw === null || activeRaw === undefined ? true : parseBoolean_(activeRaw);

    if (!itemNumber) {
      warnings.push('Row ' + row.rowNumber + ': Missing Item_Number.');
      continue;
    }
    if (!foodName) {
      warnings.push('Item #' + itemNumber + ' (row ' + row.rowNumber + '): Missing Food_Name.');
      continue;
    }
    if (priceNormalized === '' || priceNormalized === null || !isFinite(unitPrice) || unitPrice < 0) {
      warnings.push('Item #' + itemNumber + ' (' + foodName + '): Invalid Unit_Price.');
      continue;
    }

    if (active) {
      if (seenNumbers[itemNumber]) {
        duplicateNumbers[itemNumber] = true;
        warnings.push('Duplicate active Item_Number "' + itemNumber + '" detected in Menu sheet.');
      } else {
        seenNumbers[itemNumber] = true;
      }
    }

    if (!active) {
      continue;
    }

    var itemObj = {
      itemNumber: itemNumber,
      foodName: foodName,
      category: category,
      unitPrice: roundCurrency_(unitPrice),
      available: available,
      active: active,
      updatedAt: toIsoStringSafe_(row.data.Updated_At),
      hasDuplicateError: false
    };
    items.push(itemObj);
  }

  // Flag duplicates so neither staff nor server silently bills an ambiguous number
  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    if (duplicateNumbers[it.itemNumber]) {
      it.hasDuplicateError = true;
      it.available = false;
    } else {
      itemMap[it.itemNumber] = it;
    }
  }

  return {
    items: items,
    itemMap: itemMap,
    duplicateNumbers: Object.keys(duplicateNumbers),
    warnings: warnings,
    syncedAt: nowIso_()
  };
}

/**
 * Authenticated endpoint: returns active menu and warnings.
 */
function getMenu(token) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var result = loadValidatedMenuInternal_();
  return {
    ok: true,
    items: result.items,
    warnings: result.warnings,
    duplicateNumbers: result.duplicateNumbers,
    syncedAt: result.syncedAt
  };
}

/**
 * Authenticated endpoint: refreshes menu on demand from Google Sheets.
 */
function refreshMenu(token) {
  return getMenu(token);
}
