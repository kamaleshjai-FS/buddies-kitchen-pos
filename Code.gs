/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Web App entrypoints (doGet HTML UI & doPost JSON RPC bridge for installable PWA),
 * HTML template include helper, and initial bootstrap.
 */

function getRpcHandlersMap_() {
  return {
    getAuthBootstrapState: getAuthBootstrapState,
    completeInitialAdminSetup: completeInitialAdminSetup,
    authenticateStaff: authenticateStaff,
    logoutStaff: logoutStaff,
    getInitialPosBundle: getInitialPosBundle,
    getMenu: getMenu,
    refreshMenu: refreshMenu,
    getBillingSettings: getBillingSettings,
    validateOrder: validateOrder,
    saveOrder: saveOrder,
    getOrderById: getOrderById,
    getOrderHistory: getOrderHistory,
    getReceiptData: getReceiptData,
    recordPrintEvent: recordPrintEvent,
    recordReprint: recordReprint,
    cancelOrder: cancelOrder,
    resetBillNumber: resetBillNumber,
    getResetHistory: getResetHistory,
    getSalesSummary: getSalesSummary,
    getTopSellingItems: getTopSellingItems,
    updateSettings: updateSettings,
    getStaffList: getStaffList,
    upsertStaffMember: upsertStaffMember,
    verifyAndInitializeSheets: verifyAndInitializeSheets,
    recoverIncompleteOrders: recoverIncompleteOrders,
    migrateMenuToVariantsAdmin: migrateMenuToVariantsAdmin
  };
}

function createJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  if (e && e.parameter && String(e.parameter.health || '') === '1') {
    return createJsonResponse_({
      ok: true,
      service: 'The Buddies Kitchen POS',
      version: TBK_CONSTANTS.APP_VERSION
    });
  }
  var template = HtmlService.createTemplateFromFile('Index');
  template.appVersion = TBK_CONSTANTS.APP_VERSION;
  return template
    .evaluate()
    .setTitle('The Buddies Kitchen — Smart POS')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover');
}

/**
 * JSON RPC bridge for the installable HTTPS PWA shell.
 * Only explicitly allowlisted API functions can be invoked; every protected
 * function enforces server-side session and role validation.
 */
function doPost(e) {
  try {
    var rawBody = e && e.postData && e.postData.contents ? String(e.postData.contents) : '';
    if (!rawBody || rawBody.length > 262144) {
      throwAppError_('INVALID_REQUEST', 'Invalid or oversized RPC payload.', false);
    }
    var req = null;
    try {
      req = JSON.parse(rawBody);
    } catch (parseErr) {
      throwAppError_('INVALID_JSON', 'Malformed JSON request.', false);
    }
    var fnName = req && typeof req.fn === 'string' ? req.fn.trim() : '';
    var handlers = getRpcHandlersMap_();
    var handler = fnName && Object.prototype.hasOwnProperty.call(handlers, fnName) ? handlers[fnName] : null;
    if (typeof handler !== 'function') {
      throwAppError_('FORBIDDEN_RPC', 'Requested operation is not permitted via RPC.', false);
    }
    var args = req && Array.isArray(req.args) ? req.args : [];
    var result = handler.apply(null, args);
    return createJsonResponse_({ ok: true, result: result });
  } catch (err) {
    return createJsonResponse_({
      ok: false,
      error: parseAppError_(err)
    });
  }
}

/**
 * Includes partial HTML files (Styles, Scripts, Billing, History, etc.).
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Loads initial POS workspace state for an already-authenticated session in one round-trip.
 */
function getInitialPosBundle(token) {
  var session = validateSession(token);
  var menuRes = getMenu(token);
  var settingsRes = getBillingSettings(token);

  return {
    ok: true,
    session: session,
    menu: menuRes,
    settings: settingsRes.settings
  };
}
