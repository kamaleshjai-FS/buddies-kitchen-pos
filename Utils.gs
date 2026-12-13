/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Core shared utilities, validation, formatting, hashing, and audit logging.
 */

var TBK_CONSTANTS = {
  APP_VERSION: '1.0.0',
  DEFAULT_TIMEZONE: 'Asia/Kolkata',
  CURRENCY_SYMBOL: 'Rs.',
  LOCK_TIMEOUT_MS: 15000,
  SESSION_TTL_MS: 12 * 60 * 60 * 1000, // 12 hours
  DEFAULT_MENU_REFRESH_SEC: 120,
  MAX_CUSTOMER_NAME_LEN: 80,
  MAX_INSTRUCTION_LEN: 140,
  MAX_OVERALL_NOTE_LEN: 200,
  MAX_CANCEL_REASON_LEN: 200,
  MAX_ITEM_QTY: 999,
  SHEETS: {
    MENU: 'Menu',
    ORDERS: 'Orders',
    ORDER_ITEMS: 'Order_Items',
    SETTINGS: 'Settings',
    RESET_HISTORY: 'Reset_History',
    STAFF: 'Staff',
    PRINT_HISTORY: 'Print_History',
    SYSTEM_LOGS: 'System_Logs'
  },
  ROLES: {
    ADMIN: 'ADMIN',
    STAFF: 'STAFF'
  },
  ORDER_STATUS: {
    COMPLETED: 'COMPLETED',
    CANCELLED: 'CANCELLED',
    INCOMPLETE: 'INCOMPLETE'
  },
  COMMIT_STATUS: {
    PENDING: 'PENDING',
    COMMITTED: 'COMMITTED',
    FAILED_PARTIAL: 'FAILED_PARTIAL'
  },
  PAYMENT_METHOD: {
    CASH: 'CASH',
    UPI: 'UPI'
  },
  PAYMENT_STATUS: {
    PAID: 'PAID',
    UNPAID: 'UNPAID'
  },
  REFUND_STATUS: {
    NONE: 'NONE',
    PENDING: 'PENDING',
    REFUNDED: 'REFUNDED'
  },
  ORDER_SOURCE: {
    MANUAL: 'MANUAL'
  }
};

/**
 * Throws a structured application error compatible with google.script.run failure handlers.
 */
function throwAppError_(code, message, retryable, details) {
  var payload = {
    code: code || 'INTERNAL_ERROR',
    message: message || 'An unexpected error occurred.',
    retryable: Boolean(retryable),
    details: details || null
  };
  throw new Error('TBK_ERR:' + JSON.stringify(payload));
}

/**
 * Parses a structured TBK_ERR or generic Error into a safe client object.
 */
function parseAppError_(err) {
  var raw = err && err.message ? String(err.message) : String(err || 'Unknown error');
  if (raw.indexOf('TBK_ERR:') === 0) {
    try {
      return JSON.parse(raw.substring(8));
    } catch (e) {
      // fall through
    }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: 'Operation failed due to a server error. Please try again.',
    retryable: true,
    details: null
  };
}

var _tbkExecCache = {
  ssKey: null,
  ss: null,
  sheets: {}
};

/**
 * Resolves the target Google Spreadsheet using Script Property SPREADSHEET_ID
 * or the container-bound active spreadsheet (cached per execution).
 */
function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var configuredId = props.getProperty('SPREADSHEET_ID');
  var key = configuredId && String(configuredId).trim() !== '' ? String(configuredId).trim() : '__ACTIVE__';
  if (_tbkExecCache.ss && _tbkExecCache.ssKey === key) {
    return _tbkExecCache.ss;
  }
  var ss = key !== '__ACTIVE__'
    ? SpreadsheetApp.openById(key)
    : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throwAppError_(
      'SPREADSHEET_NOT_CONFIGURED',
      'Database spreadsheet is not configured. Run initializeSpreadsheet() or set SPREADSHEET_ID.',
      false
    );
  }
  _tbkExecCache.ssKey = key;
  _tbkExecCache.ss = ss;
  _tbkExecCache.sheets = {};
  return ss;
}

/**
 * Gets a named sheet or throws a structured error (cached per execution).
 */
function getSheetOrThrow_(sheetName) {
  var ss = getSpreadsheet_();
  if (_tbkExecCache.sheets[sheetName]) {
    return _tbkExecCache.sheets[sheetName];
  }
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throwAppError_(
      'SHEET_MISSING',
      'Required sheet "' + sheetName + '" is missing. Run initializeSpreadsheet().',
      false
    );
  }
  _tbkExecCache.sheets[sheetName] = sheet;
  return sheet;
}

/**
 * Returns { headers: string[], indexByName: Object<string, number> } for row 1.
 */
function getHeaderMap_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) {
    return { headers: [], indexByName: {} };
  }
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var indexByName = {};
  for (var i = 0; i < headers.length; i++) {
    var key = String(headers[i] || '').trim();
    if (key) {
      indexByName[key] = i;
    }
  }
  return { headers: headers, indexByName: indexByName };
}

/**
 * Reads all rows (header + data) in a single spreadsheet read for speed.
 * Pass includeDisplayValues = true only when display string formatting (e.g. Menu leading zeros) is required.
 */
function readSheetRows_(sheetName, includeDisplayValues) {
  var sheet = getSheetOrThrow_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) {
    return { sheet: sheet, headerMap: { headers: [], indexByName: {} }, rows: [] };
  }
  var allValues = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = allValues[0];
  var indexByName = {};
  for (var i = 0; i < headers.length; i++) {
    var key = String(headers[i] || '').trim();
    if (key) indexByName[key] = i;
  }
  var headerMap = { headers: headers, indexByName: indexByName };
  if (lastRow < 2) {
    return { sheet: sheet, headerMap: headerMap, rows: [] };
  }

  var displayAll = includeDisplayValues ? sheet.getRange(2, 1, lastRow - 1, lastCol).getDisplayValues() : null;
  var rows = [];
  for (var r = 1; r < allValues.length; r++) {
    var rowArr = allValues[r];
    var dispArr = displayAll ? displayAll[r - 1] : null;
    var isEmpty = true;
    for (var c = 0; c < rowArr.length; c++) {
      if (rowArr[c] !== '' && rowArr[c] !== null && rowArr[c] !== undefined) {
        isEmpty = false;
        break;
      }
    }
    if (isEmpty) continue;
    var obj = {};
    var displayObj = {};
    for (var h = 0; h < headers.length; h++) {
      var colName = String(headers[h] || '').trim();
      if (colName) {
        var cell = rowArr[h];
        obj[colName] = cell;
        if (dispArr) {
          displayObj[colName] = dispArr[h];
        } else {
          displayObj[colName] = cell === null || cell === undefined ? '' : (cell instanceof Date ? cell.toISOString() : String(cell));
        }
      }
    }
    rows.push({
      rowNumber: r + 1,
      data: obj,
      display: displayObj
    });
  }
  return { sheet: sheet, headerMap: headerMap, rows: rows };
}

/**
 * Maps an object of { Column_Name: value } into a full row array matching headers.
 */
function buildRowArray_(headers, record) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var col = String(headers[i] || '').trim();
    row.push(Object.prototype.hasOwnProperty.call(record, col) ? record[col] : '');
  }
  return row;
}

/**
 * Appends one or more rows in a single batch write.
 * Set skipFormat = true when the target sheet columns already have '@' plain-text formatting from Setup.gs.
 */
function appendRowsBatch_(sheet, rowArrays, textColumnsOneBased, skipFormat) {
  if (!rowArrays || rowArrays.length === 0) return 0;
  var startRow = Math.max(sheet.getLastRow() + 1, 2);
  var numRows = rowArrays.length;
  var numCols = rowArrays[0].length;
  if (!skipFormat && textColumnsOneBased && textColumnsOneBased.length > 0) {
    for (var i = 0; i < textColumnsOneBased.length; i++) {
      var colIdx = textColumnsOneBased[i];
      if (colIdx >= 1 && colIdx <= numCols) {
        sheet.getRange(startRow, colIdx, numRows, 1).setNumberFormat('@');
      }
    }
  }
  sheet.getRange(startRow, 1, numRows, numCols).setValues(rowArrays);
  return startRow;
}

/**
 * Performs atomic batch value updates using Advanced Sheets Service when available,
 * falling back to SpreadsheetApp range writes if Advanced Sheets Service is unavailable.
 */
function batchUpdateSheetRanges_(ss, rangeEntries) {
  if (!rangeEntries || rangeEntries.length === 0) return;
  if (typeof Sheets !== 'undefined' && Sheets && Sheets.Spreadsheets && Sheets.Spreadsheets.Values) {
    try {
      var data = [];
      for (var i = 0; i < rangeEntries.length; i++) {
        var entry = rangeEntries[i];
        data.push({
          range: "'" + entry.sheetName.replace(/'/g, "''") + "'!" + entry.a1Range,
          values: entry.values
        });
      }
      Sheets.Spreadsheets.Values.batchUpdate(
        {
          valueInputOption: 'RAW',
          data: data
        },
        ss.getId()
      );
      return;
    } catch (sheetsApiErr) {
      if (typeof Logger !== 'undefined' && Logger.log) {
        Logger.log('Advanced Sheets batchUpdate fallback: ' + (sheetsApiErr && sheetsApiErr.message ? sheetsApiErr.message : sheetsApiErr));
      }
    }
  }

  for (var j = 0; j < rangeEntries.length; j++) {
    var item = rangeEntries[j];
    var sheet = ss.getSheetByName(item.sheetName);
    if (sheet) {
      sheet.getRange(item.a1Range).setValues(item.values);
    }
  }
}

/**
 * Converts a 1-based column index to A1 column letters (e.g., 1 -> A, 28 -> AB).
 */
function colIndexToLetter_(colIndex) {
  var letter = '';
  var temp = colIndex;
  while (temp > 0) {
    var rem = (temp - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    temp = Math.floor((temp - 1) / 26);
  }
  return letter;
}

/**
 * Strips control characters, trims, and truncates text.
 */
function sanitizeText_(value, maxLength) {
  if (value === null || value === undefined) return '';
  var str = String(value).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (maxLength && str.length > maxLength) {
    str = str.substring(0, maxLength).trim();
  }
  return str;
}

/**
 * Protects against spreadsheet formula injection (=, +, -, @, tab, CR)
 * when writing user-supplied text to Google Sheets.
 */
function sanitizeForSheet_(value, maxLength) {
  var clean = sanitizeText_(value, maxLength);
  if (!clean) return '';
  var first = clean.charAt(0);
  if (first === '=' || first === '+' || first === '-' || first === '@') {
    return "'" + clean;
  }
  return clean;
}

/**
 * Strips any protective single-quote prefix if read back directly.
 */
function unsanitizeFromSheet_(value) {
  if (value === null || value === undefined) return '';
  var str = String(value);
  if (str.charAt(0) === "'" && str.length > 1) {
    var second = str.charAt(1);
    if (second === '=' || second === '+' || second === '-' || second === '@') {
      return str.substring(1);
    }
  }
  return str;
}

/**
 * Normalizes an item number as a string identifier, preserving leading zeros.
 */
function normalizeItemNumber_(val) {
  if (val === null || val === undefined) return '';
  var str = String(val).trim();
  if (str.charAt(0) === "'") {
    str = str.substring(1).trim();
  }
  return str;
}

/**
 * Formats an integer bill number: 001..999, then 1000, 1001, ...
 */
function formatBillNumber_(num) {
  var n = parseInt(num, 10);
  if (isNaN(n) || n < 0) n = 0;
  if (n < 1000) {
    return ('000' + n).slice(-3);
  }
  return String(n);
}

/**
 * Formats a session number: SESSION-0001, ...
 */
function formatSessionId_(num) {
  var n = parseInt(num, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n < 10000) {
    return 'SESSION-' + ('0000' + n).slice(-4);
  }
  return 'SESSION-' + String(n);
}

/**
 * Parses numeric suffix from SESSION-0001.
 */
function parseSessionSequence_(sessionId) {
  var match = String(sessionId || '').match(/(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
}

/**
 * Rounds currency to 2 decimal places cleanly.
 */
function roundCurrency_(val) {
  var num = Number(val);
  if (!isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Parses sheet boolean values reliably.
 */
function parseBoolean_(val) {
  if (val === true || val === 1) return true;
  if (val === false || val === 0 || val === null || val === undefined) return false;
  var s = String(val).trim().toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === '1' || s === 'Y';
}

/**
 * Returns current ISO-8601 UTC timestamp string.
 */
function nowIso_() {
  return new Date().toISOString();
}

/**
 * Formats a Date or ISO string in the configured timezone.
 */
function formatInTimezone_(dateInput, timezone, pattern) {
  var d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  if (isNaN(d.getTime())) d = new Date();
  var tz = timezone || TBK_CONSTANTS.DEFAULT_TIMEZONE;
  return Utilities.formatDate(d, tz, pattern);
}

/**
 * Normalizes any cell date/timestamp value into an ISO string for safe client serialization.
 */
function toIsoStringSafe_(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? '' : val.toISOString();
  }
  var parsed = new Date(val);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return String(val);
}

/**
 * Generates a unique UUID string.
 */
function generateUuid_() {
  return Utilities.getUuid();
}

/**
 * Generates a short human-friendly order reference from permanent UUID.
 */
function getShortOrderRef_(orderId) {
  return 'ORD-' + String(orderId || '').replace(/-/g, '').substring(0, 8).toUpperCase();
}

/**
 * Converts byte array from Utilities digest/HMAC to lowercase hex string.
 */
function bytesToHex_(bytes) {
  var hex = [];
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    if (b < 0) b += 256;
    var h = b.toString(16);
    hex.push(h.length === 1 ? '0' + h : h);
  }
  return hex.join('');
}

/**
 * Computes SHA-256 hex digest.
 */
function computeSha256Hex_(text) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(text),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(digest);
}

/**
 * Computes HMAC-SHA256 hex digest.
 */
function computeHmacSha256Hex_(message, secret) {
  var sig = Utilities.computeHmacSha256Signature(
    String(message),
    String(secret),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(sig);
}

/**
 * Constant-time string comparison to reduce timing leaks on hashes/tokens.
 */
function constantTimeEquals_(a, b) {
  var strA = String(a || '');
  var strB = String(b || '');
  if (strA.length !== strB.length) return false;
  var diff = 0;
  for (var i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Builds deterministic payload hash for idempotency checks.
 * Covers items (itemNumber, quantity, instructions), customerName, paymentMethod, paymentStatus, overallInstructions.
 */
function computeOrderPayloadHash_(orderInput) {
  var normalizedItems = [];
  var items = Array.isArray(orderInput.items) ? orderInput.items : [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    normalizedItems.push({
      itemNumber: normalizeItemNumber_(it.itemNumber),
      variant: String(it.variant || '').trim().toUpperCase(),
      quantity: parseInt(it.quantity, 10) || 0,
      cookingInstructions: sanitizeText_(it.cookingInstructions, TBK_CONSTANTS.MAX_INSTRUCTION_LEN)
    });
  }
  var canonical = {
    customerName: sanitizeText_(orderInput.customerName, TBK_CONSTANTS.MAX_CUSTOMER_NAME_LEN),
    paymentMethod: String(orderInput.paymentMethod || '').trim().toUpperCase(),
    paymentStatus: String(orderInput.paymentStatus || '').trim().toUpperCase(),
    amountReceived: roundCurrency_(orderInput.amountReceived || 0),
    overallInstructions: sanitizeText_(orderInput.overallInstructions, TBK_CONSTANTS.MAX_OVERALL_NOTE_LEN),
    items: normalizedItems
  };
  return computeSha256Hex_(JSON.stringify(canonical));
}

/**
 * Writes an audit log record to System_Logs without storing secrets or sensitive PII.
 */
function logSystemEvent_(eventType, referenceId, staffId, status, errorMessage) {
  try {
    var sheet = getSheetOrThrow_(TBK_CONSTANTS.SHEETS.SYSTEM_LOGS);
    var headers = typeof TBK_SHEET_SCHEMAS !== 'undefined' && TBK_SHEET_SCHEMAS.System_Logs
      ? TBK_SHEET_SCHEMAS.System_Logs
      : getHeaderMap_(sheet).headers;
    var row = buildRowArray_(headers, {
      Log_ID: 'LOG-' + generateUuid_().substring(0, 12).toUpperCase(),
      Event_Type: sanitizeText_(eventType, 60),
      Reference_ID: sanitizeForSheet_(referenceId || '', 64),
      Staff_ID: sanitizeForSheet_(staffId || 'SYSTEM', 40),
      Status: sanitizeText_(status || 'INFO', 24),
      Error_Message: sanitizeForSheet_(errorMessage || '', 300),
      Created_At: nowIso_()
    });
    appendRowsBatch_(sheet, [row], null, true);
  } catch (e) {
    // Audit logging must never crash caller or leak details
    if (typeof Logger !== 'undefined' && Logger.log) {
      Logger.log('logSystemEvent_ skipped: ' + (e && e.message ? e.message : e));
    }
  }
}
