/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Spreadsheet schema initialization, safe re-initialization, and demo data seeding.
 */

var TBK_SHEET_SCHEMAS = {
  Menu: [
    'Item_Number',
    'Food_Name',
    'Category',
    'Unit_Price',
    'Available',
    'Active',
    'Updated_At',
    'Has_Variants',
    'Roll_Price',
    'Mug_Price'
  ],
  Orders: [
    'Order_ID',
    'Bill_Number',
    'Session_ID',
    'Business_Date',
    'Created_At',
    'Customer_Name',
    'Staff_ID',
    'Staff_Name',
    'Order_Source',
    'Total_Items',
    'Subtotal',
    'Grand_Total',
    'Payment_Method',
    'Payment_Status',
    'Amount_Received',
    'Change_Amount',
    'Order_Status',
    'Overall_Instructions',
    'Commit_Status',
    'Print_Status',
    'Reprint_Count',
    'Idempotency_Key',
    'Payload_Hash',
    'Cancelled_At',
    'Cancelled_By',
    'Cancellation_Reason',
    'Refund_Status',
    'Updated_At'
  ],
  Order_Items: [
    'Order_Item_ID',
    'Order_ID',
    'Bill_Number',
    'Session_ID',
    'Item_Number',
    'Food_Name',
    'Quantity',
    'Unit_Price',
    'Line_Total',
    'Cooking_Instructions',
    'Created_At',
    'Variant'
  ],
  Settings: [
    'Setting_Key',
    'Setting_Value',
    'Updated_At',
    'Updated_By'
  ],
  Reset_History: [
    'Reset_ID',
    'Previous_Session_ID',
    'New_Session_ID',
    'Previous_Bill_Number',
    'New_Next_Bill_Number',
    'Reset_By',
    'Reset_At'
  ],
  Staff: [
    'Staff_ID',
    'Staff_Name',
    'Authorized_Identity',
    'Role',
    'Active',
    'Created_At',
    'Updated_At'
  ],
  Print_History: [
    'Print_Event_ID',
    'Order_ID',
    'Bill_Number',
    'Session_ID',
    'Receipt_Type',
    'Print_Action',
    'Requested_By',
    'Requested_At',
    'Print_Status'
  ],
  System_Logs: [
    'Log_ID',
    'Event_Type',
    'Reference_ID',
    'Staff_ID',
    'Status',
    'Error_Message',
    'Created_At'
  ]
};

var TBK_DEFAULT_SETTINGS = [
  { key: 'restaurant_name', value: 'THE BUDDIES KITCHEN' },
  { key: 'restaurant_address', value: '' },
  { key: 'contact_number', value: '' },
  { key: 'current_session_id', value: 'SESSION-0001' },
  { key: 'last_allocated_bill_number', value: '0' },
  { key: 'next_bill_number', value: '1' },
  { key: 'business_timezone', value: 'Asia/Kolkata' },
  { key: 'receipt_paper_width', value: '58mm' },
  { key: 'receipt_footer', value: 'Thank you! Visit again.' },
  { key: 'menu_refresh_interval_sec', value: '120' },
  { key: 'print_adapter_mode', value: 'BROWSER' },
  { key: 'last_reset_at', value: '' },
  { key: 'last_reset_by', value: '' },
  { key: 'demo_mode', value: 'FALSE' }
];

var TBK_DEMO_MENU_ITEMS = [
  { itemNumber: '21', foodName: 'Classic Chicken Burger', category: 'Burgers', unitPrice: 99, available: true, active: true },
  { itemNumber: '22', foodName: 'Crispy Chicken Burger', category: 'Burgers', unitPrice: 129, available: true, active: true },
  { itemNumber: '23', foodName: 'Double Chicken Burger', category: 'Burgers', unitPrice: 159, available: true, active: true },
  { itemNumber: '31', foodName: 'Classic Chicken Shawarma', category: 'Shawarma', unitPrice: 89, available: true, active: true },
  { itemNumber: '32', foodName: 'Loaded Chicken Shawarma', category: 'Shawarma', unitPrice: 119, available: true, active: true },
  { itemNumber: '41', foodName: 'Crispy Fried Chicken', category: 'Fried Chicken', unitPrice: 149, available: true, active: true }
];

var TBK_SHAWARMA_VARIANT_MENU = {
  '1':  { foodName: 'Buddies Shawarma',   rollPrice: 120, mugPrice: 160 },
  '2':  { foodName: 'Zombie Shawarma',    rollPrice: 120, mugPrice: 160 },
  '3':  { foodName: 'Bun Shawarma',       rollPrice: 120, mugPrice: 160 },
  '4':  { foodName: 'Lays Shawarma',      rollPrice: 120, mugPrice: 160 },
  '5':  { foodName: 'Loaded Shawarma',    rollPrice: null, mugPrice: 160 },
  '6':  { foodName: 'Classic Shawarma',   rollPrice: 100, mugPrice: 150 },
  '7':  { foodName: 'Tandoori Shawarma',  rollPrice: 100, mugPrice: 150 },
  '8':  { foodName: 'Peri Peri Shawarma', rollPrice: 100, mugPrice: 150 },
  '9':  { foodName: 'Mexican Shawarma',   rollPrice: 100, mugPrice: 150 },
  '10': { foodName: 'Schezwan Shawarma',  rollPrice: 100, mugPrice: 150 }
};

/**
 * Safely initializes all 8 Google Sheets, headers, defaults, and script secrets.
 * Safe to run multiple times without deleting existing restaurant data.
 */
function initializeSpreadsheet(options) {
  var opts = options || {};
  var ss = getSpreadsheet_();
  var now = nowIso_();
  var createdSheets = [];

  var sheetNames = Object.keys(TBK_SHEET_SCHEMAS);
  for (var i = 0; i < sheetNames.length; i++) {
    var name = sheetNames[i];
    var expectedHeaders = TBK_SHEET_SCHEMAS[name];
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      createdSheets.push(name);
    }
    ensureSheetHeaders_(sheet, expectedHeaders);
  }

  // Ensure server-side signing secret exists in PropertiesService (never in Sheets)
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('AUTH_HMAC_SECRET')) {
    props.setProperty('AUTH_HMAC_SECRET', generateUuid_() + '-' + generateUuid_());
  }

  // Seed missing Settings keys without overwriting existing values
  seedDefaultSettings_(now, opts.demoMode === true);

  // Seed demo menu only when Menu sheet is empty
  if (opts.seedDemoMenu !== false) {
    seedDemoMenuIfEmpty_(now);
  }

  // Seed default Staff rows only when Staff sheet is empty
  seedDefaultStaffIfEmpty_(now, opts.adminEmail || '');

  // Seed pre-hashed initial credentials in ScriptProperties only once (never overwrites user-changed passwords)
  if (opts.seedInitialCredentials !== false) {
    seedInitialCredentialHashesOnce_(now);
  }

  // Mirror counter properties if absent
  syncCounterPropertiesFromSettings_();

  // Apply sheet editing protections if requested and running as owner
  if (opts.protectSheets === true) {
    applySheetProtections_(ss);
  }

  logSystemEvent_('INITIALIZE_SPREADSHEET', ss.getId(), opts.actorId || 'SYSTEM', 'SUCCESS', '');

  return {
    ok: true,
    spreadsheetId: ss.getId(),
    createdSheets: createdSheets,
    sheetsVerified: sheetNames.length
  };
}

/**
 * Ensures row 1 headers exist and formats key text columns. Preserves existing rows.
 */
function ensureSheetHeaders_(sheet, expectedHeaders) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();

  if (lastRow === 0 || lastCol === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    sheet.setFrozenRows(1);
    styleHeaderRow_(sheet, expectedHeaders.length);
  } else {
    var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var existingSet = {};
    for (var i = 0; i < existing.length; i++) {
      existingSet[String(existing[i] || '').trim()] = true;
    }
    var missing = [];
    for (var j = 0; j < expectedHeaders.length; j++) {
      if (!existingSet[expectedHeaders[j]]) {
        missing.push(expectedHeaders[j]);
      }
    }
    if (missing.length > 0) {
      var startCol = lastCol + 1;
      sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
      styleHeaderRow_(sheet, lastCol + missing.length);
    }
  }

  // Format text-sensitive columns so leading zeros (e.g., 001, 05) are never stripped
  if (sheet.getName() === TBK_CONSTANTS.SHEETS.MENU) {
    sheet.getRange('A:A').setNumberFormat('@');
    try {
      if (typeof SpreadsheetApp.newDataValidation === 'function') {
        var checkboxRule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
        sheet.getRange('E2:F500').setDataValidation(checkboxRule);
      }
    } catch (e) {}
  } else if (sheet.getName() === TBK_CONSTANTS.SHEETS.ORDERS) {
    sheet.getRange('A:D').setNumberFormat('@');
  } else if (sheet.getName() === TBK_CONSTANTS.SHEETS.ORDER_ITEMS) {
    sheet.getRange('A:E').setNumberFormat('@');
  } else if (sheet.getName() === TBK_CONSTANTS.SHEETS.SETTINGS) {
    sheet.getRange('A:B').setNumberFormat('@');
  }
}

function styleHeaderRow_(sheet, colCount) {
  try {
    var range = sheet.getRange(1, 1, 1, colCount);
    range.setBackground('#242321');
    range.setFontColor('#F3EADF');
    range.setFontWeight('bold');
  } catch (e) {
    // Non-fatal styling
  }
}

function seedDefaultSettings_(now, isDemoMode) {
  var data = readSheetRows_(TBK_CONSTANTS.SHEETS.SETTINGS);
  var existingKeys = {};
  for (var i = 0; i < data.rows.length; i++) {
    existingKeys[String(data.rows[i].data.Setting_Key || '').trim()] = true;
  }

  var toAppend = [];
  for (var j = 0; j < TBK_DEFAULT_SETTINGS.length; j++) {
    var item = TBK_DEFAULT_SETTINGS[j];
    if (!existingKeys[item.key]) {
      var val = item.key === 'demo_mode' ? (isDemoMode ? 'TRUE' : 'FALSE') : item.value;
      toAppend.push(
        buildRowArray_(data.headerMap.headers, {
          Setting_Key: item.key,
          Setting_Value: val,
          Updated_At: now,
          Updated_By: 'SYSTEM'
        })
      );
    }
  }
  if (toAppend.length > 0) {
    appendRowsBatch_(data.sheet, toAppend, [1, 2]);
  }
}

function seedDemoMenuIfEmpty_(now) {
  var data = readSheetRows_(TBK_CONSTANTS.SHEETS.MENU);
  if (data.rows.length > 0) return;

  var rows = [];
  for (var i = 0; i < TBK_DEMO_MENU_ITEMS.length; i++) {
    var item = TBK_DEMO_MENU_ITEMS[i];
    rows.push(
      buildRowArray_(data.headerMap.headers, {
        Item_Number: item.itemNumber,
        Food_Name: item.foodName,
        Category: item.category,
        Unit_Price: item.unitPrice,
        Available: true,
        Active: true,
        Updated_At: now,
        Has_Variants: false,
        Roll_Price: '',
        Mug_Price: ''
      })
    );
  }
  appendRowsBatch_(data.sheet, rows, [1]);
}

function hasValidStaffRow_(table) {
  if (!table || !table.rows) return false;
  for (var i = 0; i < table.rows.length; i++) {
    var d = table.rows[i].data || {};
    if (normalizeItemNumber_(d.Staff_ID)) {
      return true;
    }
  }
  return false;
}

/**
 * Restores default Staff sheet rows (ADMIN-TBK & TBK) only if the Staff sheet
 * is missing headers or contains zero Staff_ID rows (e.g. accidental sheet clear).
 * Never alters existing Staff rows or custom password hashes.
 */
function ensureDefaultStaffIfEmptyLocked_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(TBK_CONSTANTS.SHEETS.STAFF);
  var table = sheet ? readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF) : null;
  if (table && hasValidStaffRow_(table)) {
    return false;
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    return false;
  }
  try {
    sheet = ss.getSheetByName(TBK_CONSTANTS.SHEETS.STAFF);
    if (!sheet) {
      sheet = ss.insertSheet(TBK_CONSTANTS.SHEETS.STAFF);
    }
    ensureSheetHeaders_(sheet, TBK_SHEET_SCHEMAS.Staff);
    table = readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF);
    if (hasValidStaffRow_(table)) {
      return false;
    }
    var now = nowIso_();
    seedDefaultStaffIfEmpty_(now, '');
    if (!hasAnyConfiguredCredentials_()) {
      seedInitialCredentialHashesOnce_(now);
    }
    logSystemEvent_('RECOVER_STAFF_SHEET', TBK_CONSTANTS.SHEETS.STAFF, 'SYSTEM', 'SUCCESS', 'Restored default Staff rows on empty Staff sheet');
    return true;
  } finally {
    lock.releaseLock();
  }
}

function seedDefaultStaffIfEmpty_(now, adminEmail) {
  var data = readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF);
  if (hasValidStaffRow_(data)) return;

  var ownerEmail = adminEmail;
  if (!ownerEmail) {
    try {
      ownerEmail = Session.getEffectiveUser().getEmail() || '';
    } catch (e) {
      ownerEmail = '';
    }
  }

  var rows = [
    buildRowArray_(data.headerMap.headers, {
      Staff_ID: 'ADMIN-TBK',
      Staff_Name: 'Restaurant Admin',
      Authorized_Identity: sanitizeForSheet_(ownerEmail, 120),
      Role: TBK_CONSTANTS.ROLES.ADMIN,
      Active: true,
      Created_At: now,
      Updated_At: now
    }),
    buildRowArray_(data.headerMap.headers, {
      Staff_ID: 'TBK',
      Staff_Name: 'Counter Staff',
      Authorized_Identity: '',
      Role: TBK_CONSTANTS.ROLES.STAFF,
      Active: true,
      Created_At: now,
      Updated_At: now
    })
  ];
  appendRowsBatch_(data.sheet, rows, [1]);
}

/**
 * Seeds salted iterated HMAC-SHA256 credential hashes into PropertiesService once
 * for initial setup without storing plaintext passwords in code or spreadsheets.
 */
function seedInitialCredentialHashesOnce_(now) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('TBK_CRED_SEEDED_V1') === 'TRUE') {
    return;
  }

  var initialRecords = {
    'STAFF_CRED_ADMIN-TBK': {
      salt: '46af2e75-8db5-4ebc-a3ae-7f4ebfa88efc',
      hash: '519328aadafaef0fbd9fb9025d852b33c33ad34d261a9c3deb31afdc4019b494',
      iterations: 1000,
      updatedAt: now
    },
    'STAFF_CRED_TBK': {
      salt: 'cdccd32f-4a64-41f2-8b3f-e4f66eb3619d',
      hash: '7205010489ae65ddd1b84ff9f1322bd9a3f36683eb65bc372f15922684ebfbae',
      iterations: 1000,
      updatedAt: now
    }
  };

  var keys = Object.keys(initialRecords);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (!props.getProperty(k)) {
      props.setProperty(k, JSON.stringify(initialRecords[k]));
    }
  }
  props.setProperty('TBK_CRED_SEEDED_V1', 'TRUE');
}

function syncCounterPropertiesFromSettings_() {
  var props = PropertiesService.getScriptProperties();
  var settings = getSettingsMapInternal_();
  if (!props.getProperty('TBK_CURRENT_SESSION_ID') && settings.current_session_id) {
    props.setProperty('TBK_CURRENT_SESSION_ID', String(settings.current_session_id));
  }
  if (!props.getProperty('TBK_NEXT_BILL_NUMBER') && settings.next_bill_number) {
    props.setProperty('TBK_NEXT_BILL_NUMBER', String(settings.next_bill_number));
  }
  if (!props.getProperty('TBK_LAST_BILL_NUMBER') && settings.last_allocated_bill_number !== undefined) {
    props.setProperty('TBK_LAST_BILL_NUMBER', String(settings.last_allocated_bill_number));
  }
}

/**
 * Protects sensitive sheets from accidental manual edits by non-owners.
 */
function applySheetProtections_(ss) {
  var protectedNames = [
    TBK_CONSTANTS.SHEETS.ORDERS,
    TBK_CONSTANTS.SHEETS.ORDER_ITEMS,
    TBK_CONSTANTS.SHEETS.SETTINGS,
    TBK_CONSTANTS.SHEETS.RESET_HISTORY,
    TBK_CONSTANTS.SHEETS.STAFF,
    TBK_CONSTANTS.SHEETS.PRINT_HISTORY,
    TBK_CONSTANTS.SHEETS.SYSTEM_LOGS
  ];
  try {
    var owner = Session.getEffectiveUser();
    for (var i = 0; i < protectedNames.length; i++) {
      var sheet = ss.getSheetByName(protectedNames[i]);
      if (!sheet) continue;
      var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
      if (protections && protections.length > 0) continue;
      var protection = sheet.protect().setDescription('Protected POS Sheet: ' + protectedNames[i]);
      protection.setWarningOnly(false);
      if (owner && owner.getEmail()) {
        protection.addEditor(owner);
      }
      var editors = protection.getEditors();
      for (var e = 0; e < editors.length; e++) {
        if (owner && editors[e].getEmail() !== owner.getEmail()) {
          protection.removeEditor(editors[e]);
        }
      }
    }
  } catch (err) {
    // Protection requires editor/owner context; log safely without blocking setup
    logSystemEvent_('PROTECT_SHEETS', ss.getId(), 'SYSTEM', 'WARN', err && err.message ? err.message : 'Skipped');
  }
}

/**
 * Safely migrates Menu sheet items 1–10 to Roll/Mug variants, removes redundant 11–19
 * Shawarma Mug rows, sets Has_Variants=FALSE on all remaining items, and appends Variant
 * column to Order_Items — after creating a full backup copy of Menu.
 */
function migrateMenuToVariantsInternal_(actorId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'System is busy. Please retry migration.', true);
  }

  try {
    var ss = getSpreadsheet_();
    var menuSheet = getSheetOrThrow_(TBK_CONSTANTS.SHEETS.MENU);
    var itemsSheet = getSheetOrThrow_(TBK_CONSTANTS.SHEETS.ORDER_ITEMS);

    // 1. Create a full Menu backup sheet before touching any data
    var lastRowBefore = menuSheet.getLastRow();
    var lastColBefore = menuSheet.getLastColumn();
    var stamp = formatInTimezone_(new Date(), TBK_CONSTANTS.DEFAULT_TIMEZONE, 'yyyyMMdd_HHmmss');
    var backupName = 'Menu_Backup_' + stamp;
    if (ss.getSheetByName(backupName)) {
      backupName = backupName + '_' + String(Date.now()).slice(-3);
    }
    var backupSheet = ss.insertSheet(backupName);
    if (lastRowBefore > 0 && lastColBefore > 0) {
      var snapValues = menuSheet.getRange(1, 1, lastRowBefore, lastColBefore).getValues();
      backupSheet.getRange(1, 1, snapValues.length, lastColBefore).setValues(snapValues);
    }

    // 2. Append new columns at the end without altering existing column positions
    ensureSheetHeaders_(menuSheet, TBK_SHEET_SCHEMAS.Menu);
    ensureSheetHeaders_(itemsSheet, TBK_SHEET_SCHEMAS.Order_Items);

    var table = readSheetRows_(TBK_CONSTANTS.SHEETS.MENU, true);
    var headers = table.headerMap.headers;
    var now = nowIso_();
    var rowsToDelete = [];
    var seenVariantIds = {};
    var migratedVariantItems = [];
    var nonVariantUpdated = 0;

    for (var i = 0; i < table.rows.length; i++) {
      var row = table.rows[i];
      var itemNum = normalizeItemNumber_(
        row.display.Item_Number !== undefined && row.display.Item_Number !== ''
          ? row.display.Item_Number
          : row.data.Item_Number
      );
      var numInt = /^\d+$/.test(itemNum) ? parseInt(itemNum, 10) : NaN;
      var rawName = sanitizeText_(unsanitizeFromSheet_(row.data.Food_Name), 120);
      var rawCat = sanitizeText_(unsanitizeFromSheet_(row.data.Category), 60);

      // Ignore empty pre-formatted checkbox/filler rows with no Item_Number or Food_Name
      if (!itemNum && !rawName) {
        continue;
      }

      // Mark redundant Shawarma Mug rows numbered 11-19 for removal
      if (numInt >= 11 && numInt <= 19 && (/shawarma|mug/i.test(rawName) || /shawarma/i.test(rawCat))) {
        rowsToDelete.push({ rowNumber: row.rowNumber, itemNumber: itemNum, foodName: rawName });
        continue;
      }

      if (TBK_SHAWARMA_VARIANT_MENU[itemNum]) {
        var spec = TBK_SHAWARMA_VARIANT_MENU[itemNum];
        seenVariantIds[itemNum] = true;
        var defaultRefPrice = spec.rollPrice !== null ? spec.rollPrice : spec.mugPrice;
        var updatedObj = Object.assign({}, row.data, {
          Item_Number: itemNum,
          Food_Name: sanitizeForSheet_(spec.foodName, 120),
          Category: sanitizeForSheet_(rawCat || 'Shawarma', 60),
          Unit_Price: defaultRefPrice,
          Has_Variants: true,
          Roll_Price: spec.rollPrice !== null ? spec.rollPrice : '',
          Mug_Price: spec.mugPrice !== null ? spec.mugPrice : '',
          Updated_At: now
        });
        var arr = buildRowArray_(headers, updatedObj);
        menuSheet.getRange(row.rowNumber, 1, 1, headers.length).setValues([arr]);
        migratedVariantItems.push(itemNum);
      } else {
        var otherObj = Object.assign({}, row.data, {
          Has_Variants: false,
          Roll_Price: '',
          Mug_Price: ''
        });
        var otherArr = buildRowArray_(headers, otherObj);
        menuSheet.getRange(row.rowNumber, 1, 1, headers.length).setValues([otherArr]);
        nonVariantUpdated++;
      }
    }

    // Delete rows 11-19 bottom-up so row numbers never shift beneath earlier deletions
    rowsToDelete.sort(function (a, b) { return b.rowNumber - a.rowNumber; });
    for (var d = 0; d < rowsToDelete.length; d++) {
      menuSheet.deleteRow(rowsToDelete[d].rowNumber);
    }

    // Insert any missing Shawarma items 1-10 if absent from Menu sheet
    var variantIds = Object.keys(TBK_SHAWARMA_VARIANT_MENU);
    var toInsert = [];
    for (var v = 0; v < variantIds.length; v++) {
      var idKey = variantIds[v];
      if (!seenVariantIds[idKey]) {
        var vSpec = TBK_SHAWARMA_VARIANT_MENU[idKey];
        toInsert.push(
          buildRowArray_(headers, {
            Item_Number: idKey,
            Food_Name: sanitizeForSheet_(vSpec.foodName, 120),
            Category: 'Shawarma',
            Unit_Price: vSpec.rollPrice !== null ? vSpec.rollPrice : vSpec.mugPrice,
            Available: true,
            Active: true,
            Updated_At: now,
            Has_Variants: true,
            Roll_Price: vSpec.rollPrice !== null ? vSpec.rollPrice : '',
            Mug_Price: vSpec.mugPrice !== null ? vSpec.mugPrice : ''
          })
        );
        migratedVariantItems.push(idKey);
      }
    }
    if (toInsert.length > 0) {
      appendRowsBatch_(menuSheet, toInsert, [1]);
    }

    logSystemEvent_(
      'MIGRATE_MENU_VARIANTS',
      backupName,
      actorId || 'SYSTEM',
      'SUCCESS',
      'Variants=' + migratedVariantItems.length + ',Deleted=' + rowsToDelete.length + ',Other=' + nonVariantUpdated
    );

    return {
      ok: true,
      backupSheetName: backupName,
      migratedVariantItems: migratedVariantItems,
      removedRedundantItems: rowsToDelete.map(function (r) { return { itemNumber: r.itemNumber, foodName: r.foodName }; }),
      nonVariantUpdated: nonVariantUpdated
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Runnable directly from the Apps Script Editor to migrate Menu to Roll/Mug variants.
 */
function migrateMenuToVariants() {
  return migrateMenuToVariantsInternal_('EDITOR');
}

/**
 * Admin-only RPC endpoint to run Menu Roll/Mug migration safely.
 */
function migrateMenuToVariantsAdmin(token) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  return migrateMenuToVariantsInternal_(session.staffId);
}
