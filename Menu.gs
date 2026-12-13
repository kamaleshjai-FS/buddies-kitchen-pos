/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Menu loading, lookup indexing, and validation against Google Sheets.
 */

function parseOptionalPositivePrice_(rawVal) {
  if (rawVal === '' || rawVal === null || rawVal === undefined) return null;
  var cleaned = typeof rawVal === 'string'
    ? rawVal.replace(/Rs\.?|₹|,/gi, '').trim()
    : rawVal;
  if (cleaned === '') return null;
  var num = Number(cleaned);
  if (!isFinite(num) || num <= 0) return null;
  return roundCurrency_(num);
}

/**
 * Loads active menu items from Google Sheets without exposing server secrets.
 * Validates duplicate item numbers, missing names, missing/invalid prices, and Roll/Mug variants.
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
    var numInt = /^\d+$/.test(itemNumber) && !/^0/.test(itemNumber) ? parseInt(itemNumber, 10) : NaN;
    var hasVariants = parseBoolean_(row.data.Has_Variants) && !isNaN(numInt) && numInt >= 1 && numInt <= 10;

    // Treat blank Available/Active cells (when owner types a new row manually) as TRUE;
    // explicit FALSE / NO / 0 disables availability or visibility.
    var availRaw = row.data.Available;
    var activeRaw = row.data.Active;
    var baseAvailable = availRaw === '' || availRaw === null || availRaw === undefined ? true : parseBoolean_(availRaw);
    var active = activeRaw === '' || activeRaw === null || activeRaw === undefined ? true : parseBoolean_(activeRaw);

    if (!itemNumber) {
      // Ignore blank template/checkbox rows (e.g. pre-formatted E38:F500 booleans) cleanly
      if (foodName || (row.data.Unit_Price !== '' && row.data.Unit_Price !== null && row.data.Unit_Price !== undefined)) {
        warnings.push('Row ' + row.rowNumber + ': Missing Item_Number.');
      }
      continue;
    }
    if (!foodName) {
      warnings.push('Item #' + itemNumber + ' (row ' + row.rowNumber + '): Missing Food_Name.');
      continue;
    }

    if (!active) {
      continue;
    }

    if (seenNumbers[itemNumber]) {
      duplicateNumbers[itemNumber] = true;
      warnings.push('Duplicate active Item_Number "' + itemNumber + '" detected in Menu sheet.');
    } else {
      seenNumbers[itemNumber] = true;
    }

    if (hasVariants) {
      var rollPrice = parseOptionalPositivePrice_(row.data.Roll_Price);
      var mugPrice = parseOptionalPositivePrice_(row.data.Mug_Price);
      var rollAvailable = Boolean(baseAvailable && rollPrice !== null && rollPrice > 0);
      var mugAvailable = Boolean(baseAvailable && mugPrice !== null && mugPrice > 0);
      var anyVariantAvailable = rollAvailable || mugAvailable;
      var fallbackPrice = rollPrice !== null ? rollPrice : (mugPrice !== null ? mugPrice : 0);

      if (rollPrice === null && mugPrice === null) {
        warnings.push('Item #' + itemNumber + ' (' + foodName + '): Missing Roll_Price and Mug_Price.');
      }

      items.push({
        itemNumber: itemNumber,
        foodName: foodName,
        category: category,
        hasVariants: true,
        rollPrice: rollPrice,
        mugPrice: mugPrice,
        variants: {
          ROLL: { key: 'ROLL', label: 'Roll', price: rollPrice, available: rollAvailable },
          MUG:  { key: 'MUG',  label: 'Mug',  price: mugPrice,  available: mugAvailable }
        },
        unitPrice: fallbackPrice,
        priceMissing: rollPrice === null && mugPrice === null,
        available: anyVariantAvailable,
        active: active,
        updatedAt: toIsoStringSafe_(row.data.Updated_At),
        hasDuplicateError: false
      });
    } else {
      var unitPrice = parseOptionalPositivePrice_(row.data.Unit_Price);
      var priceMissing = unitPrice === null;
      if (priceMissing) {
        warnings.push('Item #' + itemNumber + ' (' + foodName + '): Price not configured.');
      }

      items.push({
        itemNumber: itemNumber,
        foodName: foodName,
        category: category,
        hasVariants: false,
        rollPrice: null,
        mugPrice: null,
        variants: null,
        unitPrice: priceMissing ? 0 : unitPrice,
        priceMissing: priceMissing,
        available: baseAvailable && !priceMissing,
        active: active,
        updatedAt: toIsoStringSafe_(row.data.Updated_At),
        hasDuplicateError: false
      });
    }
  }

  // Flag duplicates so neither staff nor server silently bills an ambiguous number
  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    if (duplicateNumbers[it.itemNumber]) {
      it.hasDuplicateError = true;
      it.available = false;
      if (it.variants) {
        it.variants.ROLL.available = false;
        it.variants.MUG.available = false;
      }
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
