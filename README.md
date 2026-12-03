# The Buddies Kitchen — Smart POS Billing System V1.0

A lightweight, production-oriented Point of Sale (POS) billing web application built on **Google Apps Script**, **Google Sheets**, and **HTML5 / CSS3 / Vanilla JavaScript / Bootstrap 5** for **The Buddies Kitchen**.

Staff enter unique item numbers from the printed menu card; the POS looks up food names and prices instantly from cached menu data, calculates totals on both client and server, allocates centralized sequential bill numbers protected by `LockService`, persists orders to Google Sheets, and generates both a **58mm Customer Bill** and a **Kitchen Order Ticket (KOT)**.

---

## Confirmed Features

- **Staff Login & Role-Based Access**: `ADMIN` and `STAFF` roles with server-side iterated HMAC-SHA256 password verification, expiring HMAC-signed session tokens, optional Google Identity SSO, and server-side authorization on every protected call.
- **Fast Item-Number Counter Billing**: Instant in-memory lookup by item number (preserving leading zeros), live availability checks, default quantity `1`, optional customer name, cooking instructions (with 1-tap chips), and searchable menu reference.
- **Keyboard-First Desktop Workflow**: Auto-focus item number, `Enter` chaining (Item # → Quantity → Add Item → Item #), `F2`, `F4`, `Ctrl + Enter`, and `Escape`.
- **Mobile-First Responsive Layout**: Tested from `320px` to `1920px` with numeric mobile keypads (`inputmode="numeric"`), bottom navigation bar, and non-overlapping sticky `Save & Print` bar.
- **Order Line Management**: Merges identical item + cooking instructions; separates lines when cooking instructions differ; quantity steppers, inline edit modal, clear order confirmation, and local unfinished draft recovery.
- **Cash & UPI Payment Recording**: Cash optional amount received + automatic balance calculation; explicit manual UPI payment confirmation (`PAID` vs `UNPAID`). Only `PAID` orders count toward collected revenue.
- **Centralized Sequential Bill Numbering**: Continuous `001`, `002`, …, `999`, `1000`, … sequence protected by `LockService.getScriptLock()` across all devices, independent of midnight or browser refresh.
- **Protected Admin Serial Reset**: `Reset Bill Number` starts a new billing session (`SESSION-0002`, next bill `001`) while preserving all historical orders, order items, and sales totals.
- **Idempotency & Partial-Failure Recovery**: Prevents duplicate bills on double-clicks, slow networks, or lost responses; recovers incomplete `PENDING` orders cleanly.
- **Dual 58mm Thermal Receipts**: Independent virtual preview + `@media print` thermal layout for **Customer Bill** (with monochrome brand logo) and **Kitchen Order Ticket** (no prices/totals/payment info). Supports Print Both, Print Customer, Print KOT, and configurable `TBKPrintAdapter`.
- **Bill History, Reprinting & Cancellation**: Server-paginated search/filtering, `REPRINT / DUPLICATE` watermarked reprints without inflating sales, and Admin-only bill cancellation with reason and refund status tracking.
- **Owner Sales Dashboard (Admin Only)**: `Asia/Kolkata` timezone metrics (Collected Revenue, Valid Order Value, Cash vs UPI, Unpaid Value, Cancelled/Refunded, Avg Order Value, Items Sold), lightweight charts, and Bestselling Food Summary.

---

## Technology Stack

- **Frontend**: HTML5, CSS3, Vanilla JavaScript, Bootstrap 5.3.3 (CDN), inline SVG icons
- **Backend**: Google Apps Script (V8), HTML Service, `google.script.run`, `LockService`, `PropertiesService`, Advanced Sheets Service (`Sheets` v4)
- **Database**: Google Sheets (8 structured tabs)
- **Printing**: Browser `@media print` 58mm/80mm thermal CSS + extensible `TBKPrintAdapter`

---

## Project Structure

```text
POS/
├── Code.gs                 # Web app entrypoint (doGet), template include, initial POS bundle
├── Setup.gs                # 8-sheet schema initializer, default settings, demo menu/staff seeders
├── Auth.gs                 # Salted iterated HMAC password hashing, expiring tokens, role checks
├── Menu.gs                 # Menu loading, duplicate/invalid validation, refresh endpoint
├── Orders.gs               # Order validation, ScriptLock saveOrder, idempotency, history, cancel
├── Counter.gs              # Centralized bill number allocator & Admin Reset Bill Number
├── Printing.gs             # Receipt data retrieval, Print_History logging, reprint tracking
├── Sales.gs                # Admin sales KPIs, daily series, bestselling items (Asia/Kolkata)
├── Settings.gs             # Restaurant/receipt settings & Admin staff management
├── Utils.gs                # Shared constants, sheet I/O, formula-injection guard, audit logs
├── Index.html              # Login/setup shell, top header, mobile nav, global modals
├── Styles.html             # Brand palette (#242321, #F3EADF, #B8784C), responsive & 58mm print CSS
├── Scripts.html            # Client state, lookup, keyboard shortcuts, print adapter, UI controllers
├── Billing.html            # Counter billing workspace
├── History.html            # Paginated bill history, detail modal, reprint & cancel modals
├── SalesDashboard.html     # Admin sales dashboard, KPIs, charts, bestselling summary
├── AdminSettings.html      # Admin Reset Bill Number, restaurant settings, staff & maintenance
├── ReceiptTemplates.html   # Virtual receipt preview modal & hidden print mount
├── appsscript.json         # GAS manifest (Asia/Kolkata, V8, Advanced Sheets v4)
├── .clasp.json.example     # Template config for clasp CLI
├── .claspignore            # Excludes tests/docs/package files from Apps Script push
├── tests/                  # Node.js server & headless browser E2E/responsive test suite
├── documentation/          # Architecture notes
└── README.md
```

---

## Google Sheets Setup & Automatic Initialization

1. Create a new **Google Spreadsheet** in Google Drive (keep it **private** — never publish it publicly).
2. Open **Extensions → Apps Script** from that spreadsheet (container-bound deployment is recommended), **or** create a standalone Apps Script project and set Script Property `SPREADSHEET_ID` to your spreadsheet's ID (`Project Settings → Script Properties`).
3. Enable the **Google Sheets API** Advanced Service in the Apps Script Editor (**Services → + → Google Sheets API v4 → Identifier: `Sheets`**).
4. In the Apps Script Editor, select **`initializeSpreadsheet`** from `Setup.gs` and click **Run**.

`initializeSpreadsheet()` safely creates and verifies all 8 sheets without deleting existing data:

1. `Menu`: `Item_Number`, `Food_Name`, `Category`, `Unit_Price`, `Available`, `Active`, `Updated_At`
2. `Orders`: `Order_ID`, `Bill_Number`, `Session_ID`, `Business_Date`, `Created_At`, `Customer_Name`, `Staff_ID`, `Staff_Name`, `Order_Source`, `Total_Items`, `Subtotal`, `Grand_Total`, `Payment_Method`, `Payment_Status`, `Amount_Received`, `Change_Amount`, `Order_Status`, `Overall_Instructions`, `Commit_Status`, `Print_Status`, `Reprint_Count`, `Idempotency_Key`, `Payload_Hash`, `Cancelled_At`, `Cancelled_By`, `Cancellation_Reason`, `Refund_Status`, `Updated_At`
3. `Order_Items`: `Order_Item_ID`, `Order_ID`, `Bill_Number`, `Session_ID`, `Item_Number`, `Food_Name`, `Quantity`, `Unit_Price`, `Line_Total`, `Cooking_Instructions`, `Created_At`
4. `Settings`: `Setting_Key`, `Setting_Value`, `Updated_At`, `Updated_By`
5. `Reset_History`: `Reset_ID`, `Previous_Session_ID`, `New_Session_ID`, `Previous_Bill_Number`, `New_Next_Bill_Number`, `Reset_By`, `Reset_At`
6. `Staff`: `Staff_ID`, `Staff_Name`, `Authorized_Identity`, `Role`, `Active`, `Created_At`, `Updated_At`
7. `Print_History`: `Print_Event_ID`, `Order_ID`, `Bill_Number`, `Session_ID`, `Receipt_Type`, `Print_Action`, `Requested_By`, `Requested_At`, `Print_Status`
8. `System_Logs`: `Log_ID`, `Event_Type`, `Reference_ID`, `Staff_ID`, `Status`, `Error_Message`, `Created_At`

---

## Web App Deployment Instructions

1. Copy all `.gs`, `.html`, and `appsscript.json` files into your Apps Script project (manually or using `clasp push`).
2. Run `initializeSpreadsheet()` once.
3. Click **Deploy → New deployment → Select type: Web app**.
4. Configure:
   - **Execute as**: `Me (owner email)` (`USER_DEPLOYING`)
   - **Who has access**: `Anyone with Google account` (`ANYONE`) — or `Anyone within your domain` (`DOMAIN`) if using Google Workspace.
5. Click **Deploy** and authorize the requested permissions.
6. Open the Web App URL on counter laptops, tablets, and mobile phones.

---

## Authentication & Staff Setup

- **Default Staff Accounts**: Running `initializeSpreadsheet()` creates `ADMIN-TBK` (`ADMIN`) and `TBK` (`STAFF`) in the `Staff` sheet and seeds salted iterated HMAC-SHA256 hashes in `PropertiesService` (no plaintext passwords are stored in code, frontend, or Sheets).
  - Signing in with an `ADMIN` account (`ADMIN-TBK`) redirects to the **Admin Console** (`Settings`).
  - Signing in with a `STAFF` account (`TBK`) redirects to the **Counter Ordering Page** (`Billing`).
- **Changing Passwords Later**:
  - **Admin UI**: Sign in as `ADMIN-TBK`, go to **Settings → Staff Access & Roles → Edit**, enter a new Password/PIN, and save. Prior tokens for that account are immediately invalidated, and re-running `initializeSpreadsheet()` will never overwrite updated passwords.
  - **Apps Script Editor**: You can also update any account's password directly by running:
    ```javascript
    configureStaffPassword('ADMIN-TBK', 'NewAdminPassword');
    configureStaffPassword('TBK', 'NewStaffPin');
    ```
- **Shared-Counter Browser Protection**: Login inputs use `autocomplete="off"` / `new-password`, clear values immediately on submit/logout, and never save passwords in `localStorage` or `sessionStorage`.
- **Google Identity SSO**: Admins can link optional Google emails (`Authorized_Identity` in the `Staff` sheet) for Google SSO.

---

## Menu Management Instructions

1. Open the **`Menu`** sheet in Google Sheets.
2. Replace or edit the 6 demonstration items (`21`–`41`) with your restaurant's actual printed menu items.
3. Keep `Item_Number` unique (plain text formatting preserves leading zeros such as `05`).
4. Set `Available` to `FALSE` when a dish is sold out, or `Active` to `FALSE` to retire an item.
5. In the POS, click **Refresh Menu** (or wait for the configurable auto-refresh interval) to pull updates. If a price changes mid-order, the POS alerts the cashier and requires explicit confirmation before saving.

---

## Billing Workflow & Keyboard Shortcuts

1. Enter optional **Customer Name** (if needed).
2. Type the **Item Number** (e.g., `23`) → press `Enter` to jump to **Quantity**.
3. Adjust quantity (default `1`) and optional **Cooking Instructions** (or tap quick chips) → press `Enter` to add to the order and automatically return focus to **Item Number**.
4. Select **Cash** (optionally enter Amount Received to view change) or **UPI** (tap **Confirm UPI Paid** or **Mark Unpaid**).
5. Click **Save & Print** (or press `F4` / `Ctrl + Enter`).

| Shortcut | Action |
|---|---|
| `F2` | Focus Item Number input |
| `Enter` (in Item #) | Move focus to Quantity |
| `Enter` (in Quantity / Note) | Add item and return focus to Item # |
| `F4` or `Ctrl + Enter` | Save & Print order (when ready & no modal open) |
| `Escape` | Close active dialog/modal |

---

## Serial Number Reset & Sales Dashboard

- **Serial Number Reset**: Admin opens **Settings → Bill Number Counter & Reset → Reset Bill Number**, confirms the prompt, and starts a new session (`SESSION-0002`, next bill `001`). Historical bills and sales totals remain untouched.
- **Sales Dashboard**: Admin opens **Sales** to filter by `Today`, `Yesterday`, `Last 7 Days`, `This Month`, or `Custom` date range (`Asia/Kolkata`), inspect Cash vs UPI collections, Unpaid vs Collected revenue, Cancelled/Refunded totals, and Bestselling Food Items.

---

## Receipt Printing Instructions

- After saving an order, the **Receipt Preview & Print** modal opens automatically.
- Choose **Print Both Bills**, **Print Customer Bill**, or **Print Kitchen Ticket**.
- In your browser's print dialog, select your 58mm thermal printer, set margins to **None**, and disable headers/footers.
- Click **Confirm Printed** to log `STAFF_CONFIRMED` in `Print_History`.
- On mobile devices, virtual previews work across Android and iOS; physical USB thermal printing depends on device OS/printer support.

---

## VS Code & Clasp Development

1. Install clasp globally: `npm install -g @google/clasp`
2. Authenticate: `clasp login`
3. Copy `.clasp.json.example` to `.clasp.json` and insert your Apps Script `scriptId` (do **not** commit `.clasp.json`).
4. Push code: `clasp push`

---

## Testing Instructions

The repository includes an offline Google Apps Script VM sandbox (`tests/gas-mock.js`), server integration tests (`tests/server.test.js`), and a headless Edge/Chrome E2E + responsive viewport suite (`tests/ui-e2e.test.js`).

```bash
npm test
```

> **Note on Test Environment**: `npm test` runs against a local in-memory GAS/Sheets mock and local headless browser. Always use a **separate test spreadsheet** (`SPREADSHEET_ID` + `demo_mode = TRUE`) when running live integration checks in Google Apps Script so test bills never mix with real restaurant sales.

---

## Security Considerations

- Keep the underlying Google Spreadsheet private and enable sheet protections via `initializeSpreadsheet({ protectSheets: true })`.
- Never store passwords, secrets, or `AUTH_HMAC_SECRET` in spreadsheet cells.
- Use `Admins` sparingly; regular cashiers should use `STAFF` accounts.

---

## Known Limitations & Future Integrations

- **Browser Print Dialog**: Standard web browsers require the OS print dialog unless paired with a local silent-print bridge or kiosk browser flags.
- **Offline Billing**: Cached menu lookup works offline, but final bill saving and authoritative bill numbering are intentionally disabled offline to prevent duplicate bill numbers across counter devices.
- **Future USB Thermal Printer Integration**: Configure `Print Mode = USB_THERMAL_FUTURE` in Settings and attach a local desktop bridge implementing `window.TBKUsbThermalBridge.sendRaw(receiptData, receiptType)`.
- **Future Online Ordering Integration**: `Orders.Order_Source`, permanent UUID `Order_ID`, centralized `allocateBillNumberLocked_()`, and modular server functions are ready to accept future `ONLINE` orders without duplicating menu or counter logic.
