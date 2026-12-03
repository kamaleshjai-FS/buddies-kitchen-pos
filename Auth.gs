/**
 * The Buddies Kitchen — Smart POS Billing System V1.0
 * Server-side authentication, PBKDF2-like iterated HMAC password hashing,
 * expiring HMAC-signed session tokens, and role-based authorization.
 */

var TBK_AUTH_ITERATIONS = 1000;

/**
 * Computes an iterated HMAC-SHA256 derived key (PBKDF2-style key stretching).
 */
function derivePasswordHash_(password, salt, iterations) {
  var iters = iterations || TBK_AUTH_ITERATIONS;
  var secretKey = String(password || '');
  var current = computeHmacSha256Hex_(String(salt) + ':1', secretKey);
  for (var i = 2; i <= iters; i++) {
    current = computeHmacSha256Hex_(current + ':' + i, secretKey);
  }
  return current;
}

function getAuthHmacSecret_() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('AUTH_HMAC_SECRET');
  if (!secret) {
    secret = generateUuid_() + '-' + generateUuid_();
    props.setProperty('AUTH_HMAC_SECRET', secret);
  }
  return secret;
}

function getStaffCredentialKey_(staffId) {
  return 'STAFF_CRED_' + String(staffId || '').trim().toUpperCase();
}

function hasAnyConfiguredCredentials_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  var keys = Object.keys(props);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf('STAFF_CRED_') === 0 && props[keys[i]]) {
      return true;
    }
  }
  return false;
}

/**
 * Stores a hashed password for a staff member in ScriptProperties (never in Sheets).
 * Call directly from Apps Script editor for initial setup, or via admin-protected endpoints.
 */
function configureStaffPassword_(staffId, rawPassword) {
  var cleanId = String(staffId || '').trim().toUpperCase();
  var pwd = String(rawPassword || '');
  if (!cleanId) {
    throwAppError_('INVALID_INPUT', 'Staff ID is required.', false);
  }
  if (pwd.length < 4 || pwd.length > 128) {
    throwAppError_('WEAK_PASSWORD', 'Password/PIN must be between 4 and 128 characters.', false);
  }
  var salt = generateUuid_();
  var hash = derivePasswordHash_(pwd, salt, TBK_AUTH_ITERATIONS);
  var record = {
    salt: salt,
    hash: hash,
    iterations: TBK_AUTH_ITERATIONS,
    updatedAt: nowIso_()
  };
  var props = PropertiesService.getScriptProperties();
  props.setProperty(getStaffCredentialKey_(cleanId), JSON.stringify(record));
  // Invalidate prior tokens issued before this password change
  props.setProperty('STAFF_MIN_IAT_' + cleanId, String(Date.now()));
}

/**
 * Helper runnable directly from Google Apps Script Editor to set/reset an admin or staff password.
 */
function configureStaffPassword(staffId, rawPassword) {
  var staff = findStaffRecord_(staffId);
  if (!staff) {
    throwAppError_('STAFF_NOT_FOUND', 'Staff ID "' + staffId + '" not found in Staff sheet.', false);
  }
  configureStaffPassword_(staff.staffId, rawPassword);
  logSystemEvent_('PASSWORD_CONFIGURED', staff.staffId, 'EDITOR', 'SUCCESS', '');
  return { ok: true, staffId: staff.staffId };
}

/**
 * Finds an active or inactive staff record by Staff_ID or Authorized_Identity.
 */
function findStaffRecord_(identifier) {
  var needle = sanitizeText_(identifier, 120).toLowerCase();
  if (!needle) return null;
  var table = readSheetRows_(TBK_CONSTANTS.SHEETS.STAFF);
  for (var i = 0; i < table.rows.length; i++) {
    var row = table.rows[i].data;
    var staffId = normalizeItemNumber_(row.Staff_ID);
    var identity = sanitizeText_(unsanitizeFromSheet_(row.Authorized_Identity), 120).toLowerCase();
    if (staffId.toLowerCase() === needle || (identity && identity === needle)) {
      return {
        rowNumber: table.rows[i].rowNumber,
        staffId: staffId,
        staffName: sanitizeText_(unsanitizeFromSheet_(row.Staff_Name), 80),
        authorizedIdentity: identity,
        role: String(row.Role || TBK_CONSTANTS.ROLES.STAFF).trim().toUpperCase(),
        active: parseBoolean_(row.Active)
      };
    }
  }
  return null;
}

/**
 * Checks whether the current Google user email matches an active Staff row.
 */
function getGoogleIdentityMatch_() {
  var email = '';
  try {
    email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (e) {
    email = '';
  }
  if (!email) return null;
  var staff = findStaffRecord_(email);
  if (!staff || !staff.active) return null;
  return staff;
}

/**
 * Creates a signed, expiring session token for an authenticated staff member.
 */
function issueSessionToken_(staff, authMethod) {
  var now = Date.now();
  var payload = {
    staffId: staff.staffId,
    staffName: staff.staffName,
    role: staff.role,
    authMethod: authMethod || 'CREDENTIALS',
    iat: now,
    exp: now + TBK_CONSTANTS.SESSION_TTL_MS,
    jti: generateUuid_()
  };
  var jsonStr = JSON.stringify(payload);
  var encoded = Utilities.base64EncodeWebSafe(jsonStr);
  var sig = computeHmacSha256Hex_(encoded, getAuthHmacSecret_());
  return {
    token: encoded + '.' + sig,
    expiresAt: new Date(payload.exp).toISOString(),
    staff: {
      staffId: staff.staffId,
      staffName: staff.staffName,
      role: staff.role,
      authMethod: payload.authMethod
    }
  };
}

/**
 * Returns public auth bootstrap info (never leaks secrets or user lists).
 */
function getAuthBootstrapState() {
  var googleStaff = getGoogleIdentityMatch_();
  var needsInitialSetup = !hasAnyConfiguredCredentials_();
  var googleSession = null;
  if (googleStaff) {
    googleSession = issueSessionToken_(googleStaff, 'GOOGLE_IDENTITY');
    logSystemEvent_('AUTH_GOOGLE_SSO', googleStaff.staffId, googleStaff.staffId, 'SUCCESS', '');
  }
  return {
    ok: true,
    needsInitialAdminSetup: needsInitialSetup,
    googleSession: googleSession
  };
}

/**
 * One-time initial Admin password setup when no credentials have been configured yet.
 * Protected by ScriptLock and only allowed when zero STAFF_CRED_* keys exist.
 */
function completeInitialAdminSetup(adminStaffId, newPassword) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(TBK_CONSTANTS.LOCK_TIMEOUT_MS)) {
    throwAppError_('SYSTEM_BUSY', 'System is busy. Please retry.', true);
  }
  try {
    if (hasAnyConfiguredCredentials_()) {
      throwAppError_('SETUP_ALREADY_COMPLETED', 'Initial admin credentials are already configured.', false);
    }
    var targetId = sanitizeText_(adminStaffId || 'ADMIN-TBK', 40) || 'ADMIN-TBK';
    var staff = findStaffRecord_(targetId);
    if (!staff || !staff.active || staff.role !== TBK_CONSTANTS.ROLES.ADMIN) {
      throwAppError_('INVALID_ADMIN', 'Active ADMIN account "' + targetId + '" not found in Staff sheet.', false);
    }
    configureStaffPassword_(staff.staffId, newPassword);
    var session = issueSessionToken_(staff, 'CREDENTIALS');
    logSystemEvent_('INITIAL_ADMIN_SETUP', staff.staffId, staff.staffId, 'SUCCESS', '');
    return {
      ok: true,
      session: session
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Authenticates staff using Staff_ID or Authorized_Identity + password,
 * OR via verified Google Identity if no password provided and Google email matches.
 */
function authenticateStaff(identifier, password) {
  var cleanId = sanitizeText_(identifier, 120);
  var rawPwd = String(password || '');

  // Optional Google Identity SSO path
  if (!cleanId && !rawPwd) {
    var googleStaff = getGoogleIdentityMatch_();
    if (googleStaff) {
      var ssoSession = issueSessionToken_(googleStaff, 'GOOGLE_IDENTITY');
      logSystemEvent_('AUTH_LOGIN', googleStaff.staffId, googleStaff.staffId, 'SUCCESS', 'Google Identity');
      return { ok: true, session: ssoSession };
    }
    throwAppError_('AUTH_REQUIRED', 'Please enter your Staff ID and Password.', false);
  }

  if (!cleanId || !rawPwd) {
    throwAppError_('INVALID_CREDENTIALS', 'Staff ID and Password are required.', false);
  }

  var staff = findStaffRecord_(cleanId);
  if (!staff || !staff.active) {
    logSystemEvent_('AUTH_LOGIN_FAILED', cleanId, cleanId, 'DENIED', 'Unknown or inactive staff');
    throwAppError_('INVALID_CREDENTIALS', 'Invalid credentials or inactive staff account.', false);
  }

  var props = PropertiesService.getScriptProperties();
  var credRaw = props.getProperty(getStaffCredentialKey_(staff.staffId));
  if (!credRaw) {
    logSystemEvent_('AUTH_LOGIN_FAILED', staff.staffId, staff.staffId, 'DENIED', 'No password configured');
    throwAppError_('CREDENTIALS_NOT_CONFIGURED', 'Password not configured for this account. Contact Admin.', false);
  }

  var cred = JSON.parse(credRaw);
  var computed = derivePasswordHash_(rawPwd, cred.salt, cred.iterations);
  if (!constantTimeEquals_(computed, cred.hash)) {
    logSystemEvent_('AUTH_LOGIN_FAILED', staff.staffId, staff.staffId, 'DENIED', 'Password mismatch');
    throwAppError_('INVALID_CREDENTIALS', 'Invalid credentials.', false);
  }

  var session = issueSessionToken_(staff, 'CREDENTIALS');
  logSystemEvent_('AUTH_LOGIN', staff.staffId, staff.staffId, 'SUCCESS', '');
  return {
    ok: true,
    session: session
  };
}

/**
 * Validates an expiring session token and verifies the staff member is still active.
 */
function validateSession(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') === -1) {
    throwAppError_('SESSION_INVALID', 'Authentication required. Please sign in.', false);
  }
  var parts = token.split('.');
  if (parts.length !== 2) {
    throwAppError_('SESSION_INVALID', 'Malformed session token.', false);
  }
  var encoded = parts[0];
  var sig = parts[1];
  var expectedSig = computeHmacSha256Hex_(encoded, getAuthHmacSecret_());
  if (!constantTimeEquals_(sig, expectedSig)) {
    throwAppError_('SESSION_INVALID', 'Invalid session signature. Please sign in again.', false);
  }

  var payload;
  try {
    var decodedBytes = Utilities.base64DecodeWebSafe(encoded);
    var json = Utilities.newBlob(decodedBytes).getDataAsString('UTF-8');
    payload = JSON.parse(json);
  } catch (e) {
    throwAppError_('SESSION_INVALID', 'Corrupt session payload.', false);
  }

  if (!payload || !payload.staffId || !payload.exp || Date.now() > payload.exp) {
    throwAppError_('SESSION_EXPIRED', 'Your session has expired. Please sign in again.', false);
  }

  var props = PropertiesService.getScriptProperties();
  var minIatRaw = props.getProperty('STAFF_MIN_IAT_' + String(payload.staffId).toUpperCase());
  if (minIatRaw && payload.iat < Number(minIatRaw)) {
    throwAppError_('SESSION_REVOKED', 'Session has been revoked. Please sign in again.', false);
  }

  var staff = findStaffRecord_(payload.staffId);
  if (!staff || !staff.active) {
    throwAppError_('ACCOUNT_DISABLED', 'Staff account is inactive or removed.', false);
  }

  return {
    staffId: staff.staffId,
    staffName: staff.staffName,
    role: staff.role,
    authMethod: payload.authMethod || 'CREDENTIALS',
    expiresAt: new Date(payload.exp).toISOString()
  };
}

/**
 * Validates session and enforces role authorization on protected server calls.
 */
function authorizeRole(token, allowedRoles) {
  var session = validateSession(token);
  if (allowedRoles && allowedRoles.length > 0) {
    var allowed = false;
    for (var i = 0; i < allowedRoles.length; i++) {
      if (session.role === allowedRoles[i]) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      logSystemEvent_('UNAUTHORIZED_ACCESS', session.role, session.staffId, 'DENIED', 'Required: ' + allowedRoles.join(','));
      throwAppError_('FORBIDDEN', 'You do not have permission to perform this action.', false);
    }
  }
  return session;
}

/**
 * Invalidates active tokens for the signed-in user on logout.
 */
function logoutStaff(token) {
  try {
    var session = validateSession(token);
    PropertiesService.getScriptProperties().setProperty(
      'STAFF_MIN_IAT_' + String(session.staffId).toUpperCase(),
      String(Date.now())
    );
    logSystemEvent_('AUTH_LOGOUT', session.staffId, session.staffId, 'SUCCESS', '');
  } catch (e) {
    // Even if token already expired, logout succeeds cleanly
  }
  return { ok: true };
}
