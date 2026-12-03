/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Web App entrypoint (doGet), HTML template include helper, and initial bootstrap.
 */

function doGet(e) {
  var template = HtmlService.createTemplateFromFile('Index');
  template.appVersion = TBK_CONSTANTS.APP_VERSION;
  return template
    .evaluate()
    .setTitle('The Buddies Kitchen — Smart POS')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=5');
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
