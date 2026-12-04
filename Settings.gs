/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Restaurant settings, configuration management, and admin staff management.
 */

var TBK_EDITABLE_SETTINGS_KEYS = {
  restaurant_name: { maxLen: 100, type: 'text' },
  restaurant_address: { maxLen: 200, type: 'text' },
  contact_number: { maxLen: 40, type: 'text' },
  receipt_paper_width: { allowed: ['58mm', '80mm'], type: 'enum' },
  receipt_footer: { maxLen: 160, type: 'text' },
  menu_refresh_interval_sec: { min: 15, max: 3600, type: 'int' },
  print_adapter_mode: { allowed: ['BROWSER', 'USB_THERMAL_FUTURE'], type: 'enum' },
  demo_mode: { allowed: ['TRUE', 'FALSE'], type: 'enum' }
};

/**
 * Reads Settings sheet into a key-value map and row lookup table.
 */
function readSettingsStateInternal_() {
  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.SETTINGS);
  var map = {};
  var rowByKey = {};
  for (var i = 0; i < table.rows.length; i++) {
    var row = table.rows[i];
    var key = String(row.data.Setting_Key || '').trim();
    if (!key) continue;
    var val = row.display.Setting_Value !== undefined && row.display.Setting_Value !== ''
      ? unsanitizeFromSheet_(row.display.Setting_Value)
      : unsanitizeFromSheet_(row.data.Setting_Value);
    map[key] = String(val);
    rowByKey[key] = row.rowNumber;
  }
  return {
    sheet: table.sheet,
    headerMap: table.headerMap,
    map: map,
    rowByKey: rowByKey
  };
}

function getSettingsMapInternal_() {
  return readSettingsStateInternal_().map;
}

/**
 * Batch updates/inserts multiple Setting_Key rows safely.
 * Pass optional preReadState to avoid a redundant Settings sheet read under ScriptLock.
 */
function writeSettingsKeysBatch_(keyValuePairs, actorLabel, preReadState) {
  var state = preReadState || readSettingsStateInternal_();
  var ss = getSpreadsheet_();
  var now = nowIso_();
  var rangeEntries = [];
  var toAppend = [];

  var valCol = state.headerMap.indexByName.Setting_Value + 1;
  var updAtCol = state.headerMap.indexByName.Updated_At + 1;
  var updByCol = state.headerMap.indexByName.Updated_By + 1;

  var keys = Object.keys(keyValuePairs);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var valueStr = String(keyValuePairs[key] === undefined || keyValuePairs[key] === null ? '' : keyValuePairs[key]);
    var rowNum = state.rowByKey[key];
    if (rowNum) {
      // Update Value, Updated_At, Updated_By in one contiguous range (cols 2..4)
      if (valCol === 2 && updAtCol === 3 && updByCol === 4) {
        rangeEntries.push({
          sheetName: TBK_CONSTANTS.SHEETS.SETTINGS,
          a1Range: 'B' + rowNum + ':D' + rowNum,
          values: [[sanitizeForSheet_(valueStr, 250), now, sanitizeForSheet_(actorLabel, 80)]]
        });
      } else {
        state.sheet.getRange(rowNum, valCol).setValue(sanitizeForSheet_(valueStr, 250));
        state.sheet.getRange(rowNum, updAtCol).setValue(now);
        state.sheet.getRange(rowNum, updByCol).setValue(sanitizeForSheet_(actorLabel, 80));
      }
    } else {
      toAppend.push(
        buildRowArray_(state.headerMap.headers, {
          Setting_Key: key,
          Setting_Value: sanitizeForSheet_(valueStr, 250),
          Updated_At: now,
          Updated_By: sanitizeForSheet_(actorLabel, 80)
        })
      );
    }
  }

  if (rangeEntries.length > 0) {
    batchUpdateSheetRanges_(ss, rangeEntries);
  }
  if (toAppend.length > 0) {
    appendRowsBatch_(state.sheet, toAppend, [1, 2]);
  }
}

/**
 * Returns billing and restaurant settings needed by the POS UI.
 */
function getBillingSettings(token) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN, TBK_CONSTANTS.ROLES.STAFF]);
  var map = getSettingsMapInternal_();
  var nextNum = parseInt(map.next_bill_number || '1', 10);
  if (isNaN(nextNum) || nextNum < 1) nextNum = 1;
  var lastNum = parseInt(map.last_allocated_bill_number || '0', 10);
  if (isNaN(lastNum) || lastNum < 0) lastNum = 0;

  return {
    ok: true,
    settings: {
      restaurantName: map.restaurant_name || 'THE BUDDIES KITCHEN',
      restaurantAddress: map.restaurant_address || '',
      contactNumber: map.contact_number || '',
      currentSessionId: map.current_session_id || 'SESSION-0001',
      lastAllocatedBillNumber: lastNum,
      lastAllocatedBillNumberFormatted: lastNum > 0 ? formatBillNumber_(lastNum) : 'None',
      nextBillNumber: nextNum,
      nextBillNumberFormatted: formatBillNumber_(nextNum),
      businessTimezone: map.business_timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE,
      receiptPaperWidth: map.receipt_paper_width || '58mm',
      receiptFooter: map.receipt_footer || 'Thank you! Visit again.',
      menuRefreshIntervalSec: parseInt(map.menu_refresh_interval_sec || String(TBK_CONSTANTS.DEFAULT_MENU_REFRESH_SEC), 10) || 120,
      printAdapterMode: map.print_adapter_mode || 'BROWSER',
      lastResetAt: map.last_reset_at || '',
      lastResetBy: map.last_reset_by || '',
      demoMode: parseBoolean_(map.demo_mode)
    }
  };
}

/**
 * Admin-only: updates editable restaurant & POS settings.
 */
function updateSettings(token, updates) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  if (!updates || typeof updates !== 'object') {
    throwAppError_('INVALID_INPUT', 'Settings update payload is required.', false);
  }

  // Map camelCase or snake_case inputs cleanly
  var normalizedInput = {
    restaurant_name: updates.restaurantName !== undefined ? updates.restaurantName : updates.restaurant_name,
    restaurant_address: updates.restaurantAddress !== undefined ? updates.restaurantAddress : updates.restaurant_address,
    contact_number: updates.contactNumber !== undefined ? updates.contactNumber : updates.contact_number,
    receipt_paper_width: updates.receiptPaperWidth !== undefined ? updates.receiptPaperWidth : updates.receipt_paper_width,
    receipt_footer: updates.receiptFooter !== undefined ? updates.receiptFooter : updates.receipt_footer,
    menu_refresh_interval_sec: updates.menuRefreshIntervalSec !== undefined ? updates.menuRefreshIntervalSec : updates.menu_refresh_interval_sec,
    print_adapter_mode: updates.printAdapterMode !== undefined ? updates.printAdapterMode : updates.print_adapter_mode,
    demo_mode: updates.demoMode !== undefined ? updates.demoMode : updates.demo_mode
  };

  var toWrite = {};
  var keys = Object.keys(TBK_EDITABLE_SETTINGS_KEYS);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (normalizedInput[key] === undefined) continue;
    var spec = TBK_EDITABLE_SETTINGS_KEYS[key];
    var rawVal = normalizedInput[key];

    if (spec.type === 'text') {
      var cleaned = sanitizeText_(rawVal, spec.maxLen);
      if (key === 'restaurant_name' && !cleaned) {
        throwAppError_('INVALID_INPUT', 'Restaurant name cannot be empty.', false);
      }
      toWrite[key] = cleaned;
    } else if (spec.type === 'enum') {
      var strVal = String(rawVal === true ? 'TRUE' : rawVal === false ? 'FALSE' : rawVal).trim();
      if (key === 'demo_mode' || key === 'print_adapter_mode') {
        strVal = strVal.toUpperCase();
      }
      if (spec.allowed.indexOf(strVal) === -1) {
        throwAppError_('INVALID_INPUT', 'Invalid value for ' + key + '.', false);
      }
      toWrite[key] = strVal;
    } else if (spec.type === 'int') {
      var intVal = parseInt(rawVal, 10);
      if (isNaN(intVal) || intVal < spec.min || intVal > spec.max) {
        throwAppError_('INVALID_INPUT', key + ' must be between ' + spec.min + ' and ' + spec.max + '.', false);
      }
      toWrite[key] = String(intVal);
    }
  }

  if (Object.keys(toWrite).length > 0) {
    writeSettingsKeysBatch_(toWrite, session.staffName + ' (' + session.staffId + ')');
    logSystemEvent_('UPDATE_SETTINGS', Object.keys(toWrite).join(','), session.staffId, 'SUCCESS', '');
  }

  return getBillingSettings(token);
}

/**
 * Admin-only: lists all staff members (never exposes password hashes).
 */
function getStaffList(token) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF);
  var props = PropertiesService.getScriptProperties();
  var list = [];
  for (var i = 0; i < table.rows.length; i++) {
    var d = table.rows[i].data;
    var staffId = normalizeItemNumber_(d.Staff_ID);
    if (!staffId) continue;
    list.push({
      staffId: staffId,
      staffName: sanitizeText_(unsanitizeFromSheet_(d.Staff_Name), 80),
      authorizedIdentity: sanitizeText_(unsanitizeFromSheet_(d.Authorized_Identity), 120),
      role: String(d.Role || 'STAFF').trim().toUpperCase(),
      active: parseBoolean_(d.Active),
      hasPasswordConfigured: Boolean(props.getProperty(getStaffCredentialKey_(staffId))),
      updatedAt: toIsoStringSafe_(d.Updated_At)
    });
  }
  return { ok: true, staff: list };
}

/**
 * Admin-only: creates or updates a staff member and optionally sets a new password.
 */
function upsertStaffMember(token, staffInput) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  if (!staffInput || typeof staffInput !== 'object') {
    throwAppError_('INVALID_INPUT', 'Staff payload is required.', false);
  }

  var staffId = sanitizeText_(staffInput.staffId, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  var staffName = sanitizeText_(staffInput.staffName, 80);
  var authorizedIdentity = sanitizeText_(staffInput.authorizedIdentity || '', 120).toLowerCase();
  var role = String(staffInput.role || 'STAFF').trim().toUpperCase();
  var active = staffInput.active !== false;
  var newPassword = staffInput.password ? String(staffInput.password) : '';

  if (!staffId || !staffName) {
    throwAppError_('INVALID_INPUT', 'Staff ID and Staff Name are required.', false);
  }
  if (role !== TBK_CONSTANTS.ROLES.ADMIN && role !== TBK_CONSTANTS.ROLES.STAFF) {
    throwAppError_('INVALID_INPUT', 'Role must be ADMIN or STAFF.', false);
  }
  if (staffId === session.staffId && !active) {
    throwAppError_('INVALID_INPUT', 'You cannot deactivate your own active Admin account.', false);
  }

  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF);
  var existingRow = null;
  for (var i = 0; i < table.rows.length; i++) {
    if (normalizeItemNumber_(table.rows[i].data.Staff_ID).toUpperCase() === staffId) {
      existingRow = table.rows[i];
      break;
    }
  }

  var now = nowIso_();
  if (existingRow) {
    var updatedRow = buildRowArray_(table.headerMap.headers, {
      Staff_ID: staffId,
      Staff_Name: sanitizeForSheet_(staffName, 80),
      Authorized_Identity: sanitizeForSheet_(authorizedIdentity, 120),
      Role: role,
      Active: active,
      Created_At: existingRow.data.Created_At || now,
      Updated_At: now
    });
    table.sheet.getRange(existingRow.rowNumber, 1, 1, updatedRow.length).setValues([updatedRow]);
    if (!active) {
      PropertiesService.getScriptProperties().setProperty('STAFF_MIN_IAT_' + staffId, String(Date.now()));
    }
  } else {
    var newRow = buildRowArray_(table.headerMap.headers, {
      Staff_ID: staffId,
      Staff_Name: sanitizeForSheet_(staffName, 80),
      Authorized_Identity: sanitizeForSheet_(authorizedIdentity, 120),
      Role: role,
      Active: active,
      Created_At: now,
      Updated_At: now
    });
    appendRowsBatch_(table.sheet, [newRow], [1]);
  }

  if (newPassword) {
    configureStaffPassword_(staffId, newPassword);
  }

  logSystemEvent_('UPSERT_STAFF', staffId, session.staffId, 'SUCCESS', 'Role=' + role + ',Active=' + active);
  return getStaffList(token);
}

/**
 * Admin-only: runs spreadsheet schema verification from the UI safely.
 */
function verifyAndInitializeSheets(token) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  return initializeSpreadsheet({ actorId: session.staffId, seedDemoMenu: false });
}
