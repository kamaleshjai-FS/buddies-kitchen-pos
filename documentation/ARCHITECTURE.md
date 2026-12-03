# The Buddies Kitchen — Smart POS V1.0 Architecture

## System Overview

The POS runs entirely on **Google Apps Script (V8)** with **Google Sheets** as the centralized database and **Apps Script HTML Service** serving a responsive Bootstrap 5 + Vanilla JS single-page counter application.

## Concurrency & Reliability Flow

1. **Client Idempotency**: When staff click `Save & Print` (`F4` / `Ctrl+Enter`), the client generates a UUID `idempotencyKey` and retains it across retries or lost network responses until the server confirms persistence.
2. **Server Validation**: `validateOrderInternal_()` verifies menu item numbers, availability, duplicate menu errors, and detects mid-order menu price updates (`PRICE_CHANGED`). Totals are always computed server-side.
3. **Centralized Locking**: Both `saveOrder()` and `resetBillNumber()` acquire `LockService.getScriptLock()` (`15000ms` bounded timeout). If busy, a retryable `SYSTEM_BUSY` error is returned.
4. **Two-Phase Commit & Recovery**:
   - Under lock, `Orders` is written with `Commit_Status = PENDING` alongside a `PENDING_TX_<idempotencyKey>` property marker.
   - `Order_Items` rows are appended in a single batch (`appendRowsBatch_`).
   - `Orders.Commit_Status` is updated to `COMMITTED` via `batchUpdateSheetRanges_()` (using Advanced Sheets Service `Sheets.Spreadsheets.Values.batchUpdate` when enabled, or `SpreadsheetApp` fallback).
   - If a failure interrupts after `Orders` is written, retrying with the same `idempotencyKey` recovers the `PENDING` order without allocating a duplicate bill number, and `recoverIncompleteOrders()` handles orphaned `PENDING` rows cleanly.

## Security Model

- **Authentication**: Supports Google Identity email matching (`Session.getActiveUser().getEmail()`) and custom Staff ID + Password/PIN verified against salted iterated HMAC-SHA256 hashes stored exclusively in `PropertiesService.getScriptProperties()` (`STAFF_CRED_<STAFF_ID>`).
- **Session Tokens**: HMAC-SHA256 signed, expiring (12-hour TTL) web-safe base64 tokens verified on every server call (`validateSession` / `authorizeRole`), with revocation via `STAFF_MIN_IAT_<STAFF_ID>`.
- **Formula Injection Protection**: User-supplied spreadsheet text passes through `sanitizeForSheet_()`, and ID/bill/item-number columns are formatted as plain text `@` to preserve leading zeros.

## Extensibility Hooks

- **Future USB Thermal Printer**: `TBKPrintAdapter` in `Scripts.html` dispatches to `window.print()` in `BROWSER` mode and checks `window.TBKUsbThermalBridge.sendRaw(receiptData, receiptType)` when `print_adapter_mode` is set to `USB_THERMAL_FUTURE`.
- **Future Online Ordering**: `Orders.Order_Source` (`MANUAL` for counter POS), `Order_ID` UUIDs, centralized `allocateBillNumberLocked_()`, and modular `Orders.gs` / `Menu.gs` allow future online orders to share the same menu and sequential bill allocator.
