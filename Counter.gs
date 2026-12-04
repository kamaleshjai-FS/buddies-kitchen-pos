/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Centralized sequential bill number allocation and admin serial reset.
 * All mutations run exclusively under LockService.getScriptLock().
 */

/**
 * Allocates the next sequential bill number under an already-held ScriptLock.
 * Never resets automatically; continues past 999 -> 1000.
 */
function allocateBillNumberLocked_(preReadSettingsState) {
  var settingsState = preReadSettingsState || readSettingsStateInternal_();
  var settings = settingsState.map;
  var props = PropertiesService.getScriptProperties();

  var sessionId = settings.current_session_id || props.getProperty('TBK_CURRENT_SESSION_ID') || 'SESSION-0001';
  var sheetNext = parseInt(settings.next_bill_number || '1', 10);
  if (isNaN(sheetNext) || sheetNext < 1) sheetNext = 1;

  var propSession = props.getProperty('TBK_CURRENT_SESSION_ID');
  var propNext = parseInt(props.getProperty('TBK_NEXT_BILL_NUMBER') || '1', 10);
  if (isNaN(propNext) || propNext < 1) propNext = 1;

  // Within the same billing session, never allow counter regression even after partial write recovery
  var nextNum = sheetNext;
  if (propSession === sessionId && propNext > nextNum) {
    nextNum = propNext;
  }

  var allocatedNum = nextNum;
  var newNextNum = allocatedNum + 1;

  // Persist to ScriptProperties and Settings sheet
  props.setProperty('TBK_CURRENT_SESSION_ID', sessionId);
  props.setProperty('TBK_LAST_BILL_NUMBER', String(allocatedNum));
  props.setProperty('TBK_NEXT_BILL_NUMBER', String(newNextNum));

  writeSettingsKeysBatch_(
    {
      current_session_id: sessionId,
      last_allocated_bill_number: String(allocatedNum),
      next_bill_number: String(newNextNum)
    },
    'COUNTER_ALLOCATOR',
    settingsState
  );

  return {
    sessionId: sessionId,
    billNumberInt: allocatedNum,
    billNumber: formatBillNumber_(allocatedNum)
  };
}

/**
 * Public/server wrapper for explicit bill number allocation (always protected by ScriptLock).
 */
function allocateBillNumber(token) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'Counter is busy. Please retry.', true);
  }
  try {
    return {
      ok: true,
      allocation: allocateBillNumberLocked_()
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Admin-only: manually resets the sequential bill number to 001 by starting a new billing session.
 * Uses the exact same centralized ScriptLock as order creation.
 * Preserves all historical orders, order items, and sales totals.
 */
function resetBillNumber(token, confirmed) {
  var session = authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  if (confirmed !== true) {
    throwAppError_('CONFIRMATION_REQUIRED', 'Explicit confirmation is required to reset the bill number.', false);
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_(
      'SYSTEM_BUSY',
      'Counter is busy processing an order. Please wait a moment and try resetting again.',
      true
    );
  }

  try {
    var settings = getSettingsMapInternal_();
    var props = PropertiesService.getScriptProperties();

    var previousSessionId = settings.current_session_id || props.getProperty('TBK_CURRENT_SESSION_ID') || 'SESSION-0001';
    var previousLastBill = parseInt(settings.last_allocated_bill_number || props.getProperty('TBK_LAST_BILL_NUMBER') || '0', 10);
    if (isNaN(previousLastBill) || previousLastBill < 0) previousLastBill = 0;

    var prevSeq = parseSessionSequence_(previousSessionId);
    var newSessionId = formatSessionId_(prevSeq + 1);
    var now = nowIso_();
    var resetByLabel = session.staffName + ' (' + session.staffId + ')';

    // Update Settings and Properties atomically under lock
    props.setProperty('TBK_CURRENT_SESSION_ID', newSessionId);
    props.setProperty('TBK_LAST_BILL_NUMBER', '0');
    props.setProperty('TBK_NEXT_BILL_NUMBER', '1');

    writeSettingsKeysBatch_(
      {
        current_session_id: newSessionId,
        last_allocated_bill_number: '0',
        next_bill_number: '1',
        last_reset_at: now,
        last_reset_by: resetByLabel
      },
      resetByLabel
    );

    // Append immutable audit record in Reset_History
    var resetTable = readSheetRows_(TBK_CONSTANTS.SHEETS.RESET_HISTORY);
    var resetId = 'RST-' + generateUuid_().substring(0, 8).toUpperCase();
    var prevBillFormatted = previousLastBill > 0 ? formatBillNumber_(previousLastBill) : '000';
    var historyRow = buildRowArray_(resetTable.headerMap.headers, {
      Reset_ID: resetId,
      Previous_Session_ID: previousSessionId,
      New_Session_ID: newSessionId,
      Previous_Bill_Number: prevBillFormatted,
      New_Next_Bill_Number: '001',
      Reset_By: sanitizeForSheet_(resetByLabel, 80),
      Reset_At: now
    });
    appendRowsBatch_(resetTable.sheet, [historyRow], [1, 2, 3, 4, 5]);

    logSystemEvent_('RESET_BILL_NUMBER', newSessionId, session.staffId, 'SUCCESS', 'From ' + previousSessionId + ' #' + prevBillFormatted);

    return {
      ok: true,
      reset: {
        resetId: resetId,
        previousSessionId: previousSessionId,
        newSessionId: newSessionId,
        previousBillNumber: prevBillFormatted,
        nextBillNumber: 1,
        nextBillNumberFormatted: '001',
        resetBy: resetByLabel,
        resetAt: now
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Admin-only: returns current counter status and reset history newest-first.
 */
function getResetHistory(token) {
  authorizeRole(token, [TBK_CONSTANTS.ROLES.ADMIN]);
  var settings = getSettingsMapInternal_();
  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.RESET_HISTORY);
  var history = [];
  for (var i = table.rows.length - 1; i >= 0; i--) {
    var d = table.rows[i].data;
    var disp = table.rows[i].display;
    history.push({
      resetId: normalizeItemNumber_(disp.Reset_ID || d.Reset_ID),
      previousSessionId: normalizeItemNumber_(disp.Previous_Session_ID || d.Previous_Session_ID),
      newSessionId: normalizeItemNumber_(disp.New_Session_ID || d.New_Session_ID),
      previousBillNumber: normalizeItemNumber_(disp.Previous_Bill_Number || d.Previous_Bill_Number),
      newNextBillNumber: normalizeItemNumber_(disp.New_Next_Bill_Number || d.New_Next_Bill_Number),
      resetBy: sanitizeText_(unsanitizeFromSheet_(d.Reset_By), 80),
      resetAt: toIsoStringSafe_(d.Reset_At)
    });
  }

  var nextNum = parseInt(settings.next_bill_number || '1', 10) || 1;
  var lastNum = parseInt(settings.last_allocated_bill_number || '0', 10) || 0;

  return {
    ok: true,
    counter: {
      currentSessionId: settings.current_session_id || 'SESSION-0001',
      lastAllocatedBillNumber: lastNum,
      lastAllocatedBillNumberFormatted: lastNum > 0 ? formatBillNumber_(lastNum) : 'None',
      nextBillNumber: nextNum,
      nextBillNumberFormatted: formatBillNumber_(nextNum),
      lastResetAt: settings.last_reset_at || '',
      lastResetBy: settings.last_reset_by || ''
    },
    history: history
  };
}
