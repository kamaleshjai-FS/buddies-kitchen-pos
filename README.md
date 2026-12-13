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
├── Code.gs                 # Web app entrypoint (doGet & doPost JSON RPC), includes, bundle
├── Setup.gs                # 8-sheet schema initializer, default settings, demo menu/staff seeders
├── Auth.gs                 # Salted iterated HMAC password hashing, expiring tokens, role checks
├── Menu.gs                 # Menu loading, duplicate/invalid validation, refresh endpoint
├── Orders.gs               # Order validation, ScriptLock saveOrder, idempotency, history, cancel
├── Counter.gs              # Centralized bill number allocator & Admin Reset Bill Number
├── Printing.gs             # Receipt data retrieval, Print_History logging, reprint tracking
├── Sales.gs                # Admin sales KPIs, daily series, bestselling items (Asia/Kolkata)
├── Settings.gs             # Restaurant/receipt settings & Admin staff management
├── Utils.gs                # Shared constants, sheet I/O, formula-injection guard, audit logs
├── Index.html              # Login/setup shell, top header, PWA install & update UI, modals
├── Styles.html             # Brand palette (#242321, #F3EADF, #B8784C), safe-area & 58mm print CSS
├── Scripts.html            # Client state, RPC/GAS bridge, PWA SW manager, keyboard shortcuts
├── Billing.html            # Counter billing workspace
├── History.html            # Paginated bill history, detail modal, reprint & cancel modals
├── SalesDashboard.html     # Admin sales dashboard, KPIs, charts, bestselling summary
├── AdminSettings.html      # Admin Reset Bill Number, restaurant/printer settings, staff & maintenance
├── ReceiptTemplates.html   # Virtual receipt preview modal, fallback controls & hidden print mount
├── PrinterService.html     # Thermal receipt formatters (HTML + ESC/POS) & platform print adapters
├── Logo.html               # Embedded brand logo asset
├── scripts/build-pwa.js    # Builds HTTPS PWA assets + generates logo PNG icons into vercel/
├── vercel/                 # Installable HTTPS PWA distribution (index.html, manifest, sw.js, icons/)
├── vercel.json             # Vercel static hosting headers (SW no-cache, Service-Worker-Allowed, MIME)
├── appsscript.json         # GAS manifest (Asia/Kolkata, V8, Advanced Sheets v4)
├── .clasp.json.example     # Template config for clasp CLI
├── .claspignore            # Excludes tests/scripts/vercel/docs from Apps Script push
├── tests/                  # Server, PWA Service Worker/offline, and responsive browser E2E suites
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

1. Open the **`Menu`** sheet in Google Sheets (`Item_Number`, `Food_Name`, `Category`, `Unit_Price`, `Available`, `Active`, `Updated_At`, `Has_Variants`, `Roll_Price`, `Mug_Price`).
2. Items `1`–`10` (Shawarma) use **`Has_Variants = TRUE`** with **`Roll_Price`** and **`Mug_Price`** columns. For **Loaded Shawarma (`#5`)**, keep `Roll_Price` blank so only **Mug (`₹160`)** can be billed.
3. All other items (`21`–`31`, `41`–`51`, `61`–`64`, etc.) use **`Has_Variants = FALSE`** and bill using **`Unit_Price`**. Unpriced items (e.g., blank `Unit_Price`) are marked unconfigured and blocked from billing until a price is added.
4. Keep `Item_Number` unique (plain text formatting preserves leading zeros such as `05`).
5. Set `Available` to `FALSE` when a dish is sold out, or `Active` to `FALSE` to retire an item.
6. In the POS, click **Refresh** (or wait for auto-refresh) to pull updates. If a price changes mid-order, the POS alerts the cashier and requires explicit confirmation before saving.
7. **Legacy Shawarma Migration**: Running `migrateMenuToVariants()` in Apps Script (or `migrateMenuToVariantsAdmin(token)` as Admin) automatically creates a timestamped `Menu_Backup_*` sheet, appends `Has_Variants`/`Roll_Price`/`Mug_Price` and `Order_Items.Variant` without reordering columns, updates `#1`–`#10`, and removes redundant `#11`–`#19` Mug entries.

---

## Billing Workflow & Keyboard Shortcuts

1. Enter optional **Customer Name** (if needed).
2. Type the **Item Number**:
   - **Shawarma items (`1`–`10`):** A compact **Roll / Mug** variant selector appears immediately with each option's price. Select **Roll** or **Mug** (Mug is auto-selected for `#5 Loaded Shawarma`), adjust quantity, and click **Add to Bill**. Same item with different variants (`Roll` vs `Mug`) creates separate cart lines and prints `(Roll)` / `(Mug)` on Customer Bill + bold `ROLL` / `MUG` on Kitchen Copy.
   - **Standard items (`21+`):** No variant box is shown; press `Enter` to jump to **Quantity**, then `Enter` to add directly.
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

## Receipt Printing & Thermal Printer Setup

The POS includes a dedicated thermal printing module ([PrinterService.html](file:///c:/Users/Asus%20vivobook%20s15/Desktop/POS/PrinterService.html)) supporting **58mm** (default, 32 columns) and **80mm** (48 columns) receipts, **Customer Bill**, **Kitchen Order (KOT)**, and **Print Both Bills** with manual-tear paper feed.

### Why Portable Bluetooth Printers Need an Android Print App
Most portable 58mm/80mm thermal printers use **Bluetooth Classic (SPP)**, whereas browser Web Bluetooth (`navigator.bluetooth`) only supports **BLE (GATT)** devices. Pairing a Classic SPP printer in Android settings does not make it directly accessible via Web Bluetooth.

### Android Setup (Recommended: RawBT Print Service)
1. Pair your portable thermal printer in **Android Settings → Bluetooth** (e.g., PIN `0000` or `1234`).
2. Install **RawBT Print Service** from the Google Play Store.
3. Open **RawBT** → **Settings** → choose **Bluetooth**, select your paired printer, and set paper width to **58mm** (or **80mm**). Grant Bluetooth/Nearby Devices permission to RawBT when asked.
4. In the POS, sign in as Admin (`ADMIN-TBK`) → **Settings → Thermal Printer Settings (This Device)**:
   - **Printing Method**: `Android Print App (RawBT / Bluetooth Classic)`
   - **Paper Width**: `58mm` (default) or `80mm`
   - **Copies**: `1` (or `1–5`)
   - Toggle **Print Customer Receipt** / **Print Kitchen Receipt (KOT)** as needed
   - Click **Save Printer Settings** (stored locally per device in `localStorage`) and tap **Test Print**.
5. Works in **Android Chrome** and **installed PWA mode** (`Add to Home Screen`). When you tap **Print Both Bills**, Android launches RawBT via `rawbt:base64,...` from your direct button tap.

### Android Alternative (System Print Service)
- If you prefer Android's built-in print dialog, install a compatible Android Print Service app (such as RawBT Print Service or Bluetooth Printer+), enable it under **Android Settings → Connected devices → Connection preferences → Printing**, set POS Printing Method to **System Print**, and choose your thermal printer in the print sheet.

### Windows Desktop / Laptop Setup (USB or Bluetooth Driver)
1. Install your thermal printer's Windows USB or Bluetooth driver in **Windows Settings → Bluetooth & devices → Printers & scanners**.
2. In POS **Settings → Thermal Printer Settings**, select **System Print** and **58mm** (or **80mm**).
3. When printing, select your thermal printer in the browser print dialog, set **Margins: None**, and disable **Headers and footers**. *(Standard browsers display the print dialog unless configured with `--kiosk-printing` or a local print service.)*

### Optional Web Bluetooth BLE
- Only select **Web Bluetooth BLE** if your printer explicitly supports **BLE (GATT)** serial service. Classic SPP printers will not appear in the BLE chooser.

### Troubleshooting Printing Issues
- **External app did not open / RawBT missing**: Use the **Open RawBT App** fallback link or **Use System Print** shown in the receipt modal, or install RawBT Print Service and verify printer selection inside RawBT.
- **Bluetooth disabled or printer switched off**: Your order is already safely saved in Google Sheets (`Orders` & `Order_Items`). Turn the printer on, open **History**, select the order, and use **Reprint Both**, **Reprint Customer**, or **Reprint KOT** — reprinting never creates duplicate orders or increments order numbers.
- **Rupee symbol prints as garbage characters**: The ESC/POS encoder automatically converts `₹` to `Rs.` for reliable ASCII thermal printing.
- **Blank pages in Windows System Print**: Confirm **Paper Width** matches your printer (`58mm` / `80mm`) and **Margins** are set to **None**.

---

## Installable Progressive Web App (PWA) Setup

Opening the raw Google Apps Script `/exec` URL wraps the POS inside a nested Google `<iframe>`, which prevents PWA installation and triggers *"Unable to open the file at present"* / multi-account Incognito issues on mobile phones.

Deploying the pre-built `vercel/` static PWA bundle over HTTPS fixes this cleanly: the installed PWA communicates directly with the Apps Script `doPost(e)` RPC endpoint using `credentials: 'omit'` while keeping 100% of your existing Google Sheets database and sequential numbering.

### 1. Deploy the PWA Shell (Free HTTPS on Vercel)
1. Push this repository to GitHub (the ready-to-serve static PWA files are built into `vercel/` via `npm run build:pwa`).
2. Import the repository on **Vercel** (Framework Preset: **Other**, Output Directory: **`vercel`** — pre-configured in `vercel.json`).
3. Share your permanent Vercel HTTPS URL (e.g. `https://buddies-kitchen-pos.vercel.app`) with staff instead of the long `/exec` URL.
4. No paid hosting or extra backend server is required; if your Apps Script Web App URL ever changes, run:
   ```bash
   TBK_GAS_API_URL="https://script.google.com/macros/s/<YOUR_DEPLOYMENT_ID>/exec" npm run build:pwa
   ```

### 2. Install on Counter Devices
- **Android Chrome**: Open the HTTPS POS URL → tap **Install App** on the login/header bar (or Chrome menu `⋮` → **Install app**). Launches fullscreen without browser bars or Incognito mode, and RawBT `rawbt:` receipt printing launches cleanly from a direct tap.
- **iPhone / iPad (Safari)**: Open the HTTPS POS URL → tap **Share** (`□↑`) → **Add to Home Screen** → **Add**.
- **Windows Desktop (Chrome / Edge)**: Click **Install App** in the top header or the install icon in the browser address bar to create a standalone desktop window.

> Installed standalone mode automatically hides browser install prompts.

### 3. Application Updates & Offline Behavior
- **Automatic Update Detection**: When a new version of `vercel/sw.js` is deployed, active POS terminals detect the update automatically without forcing a mid-bill refresh. Staff see an unobtrusive **"A new version of The Buddies Kitchen POS is ready"** banner with an **Update Now** button (preserving any active cart draft and local printer settings).
- **Offline Behavior**: Once loaded online, the app shell (`index.html`, icons, manifest, styling) and last synced menu cache open even without internet connectivity, showing an **Offline** status banner.
- **Strict Sequential Integrity Offline**: Authoritative bill numbers and order submissions (`Save & Print`) are intentionally blocked offline and never queued or faked locally. Unfinished items remain preserved in local draft storage until connectivity returns.
- **Zero Cached Dynamic Data / Zero Stored Passwords**: The Service Worker strictly bypasses (`Network-Only`) all Google Apps Script API calls, order submissions, menu price refreshes, sales metrics, and login endpoints. Passwords are never saved in `localStorage`.

---

## VS Code & Clasp Development

1. Install clasp globally: `npm install -g @google/clasp`
2. Authenticate: `clasp login`
3. Copy `.clasp.json.example` to `.clasp.json` and insert your Apps Script `scriptId` (do **not** commit `.clasp.json`).
4. Push code: `clasp push`
5. Rebuild PWA distribution if UI files changed: `npm run build:pwa`

---

## Testing Instructions

The repository includes an offline Google Apps Script VM sandbox (`tests/gas-mock.js`), server integration & RPC security tests (`tests/server.test.js`), PWA manifest/icon/Service Worker/offline tests (`tests/pwa.test.js`), and a headless Edge/Chrome E2E + responsive viewport suite (`tests/ui-e2e.test.js`).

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
