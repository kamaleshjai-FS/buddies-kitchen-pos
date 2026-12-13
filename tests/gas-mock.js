const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  setNumberFormat(fmt) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this.sheet._formats.set(`${this.row + r}:${this.col + c}`, fmt);
      }
    }
    return this;
  }

  setBackground() { return this; }
  setFontColor() { return this; }
  setFontWeight() { return this; }

  setValue(val) {
    return this.setValues([[val]]);
  }

  setValues(values) {
    for (let r = 0; r < this.numRows; r++) {
      const targetRow = this.row + r;
      while (this.sheet._rows.length < targetRow) {
        this.sheet._rows.push([]);
      }
      const rowArr = this.sheet._rows[targetRow - 1];
      for (let c = 0; c < this.numCols; c++) {
        const targetCol = this.col + c;
        while (rowArr.length < targetCol) {
          rowArr.push('');
        }
        let val = values[r] && values[r][c] !== undefined ? values[r][c] : '';
        const fmt = this.sheet._formats.get(`${targetRow}:${targetCol}`) || this.sheet._colFormats.get(targetCol);
        if (typeof val === 'string' && fmt !== '@' && /^\d+$/.test(val) && val.length > 1 && val.startsWith('0')) {
          // Mimic Sheets numeric coercion when column isn't plain text '@'
          val = Number(val);
        }
        rowArr[targetCol - 1] = val;
      }
    }
    return this;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowData = this.sheet._rows[this.row + r - 1] || [];
      const rowOut = [];
      for (let c = 0; c < this.numCols; c++) {
        const v = rowData[this.col + c - 1];
        rowOut.push(v === undefined ? '' : v);
      }
      out.push(rowOut);
    }
    return out;
  }

  getDisplayValues() {
    return this.getValues().map((row) =>
      row.map((cell) => {
        if (cell === null || cell === undefined) return '';
        if (cell instanceof Date) return cell.toISOString();
        return String(cell);
      })
    );
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this._rows = [];
    this._formats = new Map();
    this._colFormats = new Map();
    this._frozenRows = 0;
  }

  getName() { return this.name; }
  setFrozenRows(n) { this._frozenRows = n; }
  getLastRow() { return this._rows.length; }
  getLastColumn() {
    let max = 0;
    for (const r of this._rows) {
      if (r.length > max) max = r.length;
    }
    return max;
  }

  getRange(a1OrRow, col, numRows, numCols) {
    if (typeof a1OrRow === 'string') {
      // Column notation like 'A:A', 'A:D'
      const colRangeMatch = a1OrRow.match(/^([A-Z]+):([A-Z]+)$/);
      if (colRangeMatch) {
        const c1 = letterToCol(colRangeMatch[1]);
        const c2 = letterToCol(colRangeMatch[2]);
        const sheetRef = this;
        return {
          setNumberFormat(fmt) {
            for (let c = c1; c <= c2; c++) {
              sheetRef._colFormats.set(c, fmt);
            }
            return this;
          }
        };
      }
      // A1 range like 'B2:D2' or 'S2'
      const parts = a1OrRow.split(':');
      const start = parseA1(parts[0]);
      const end = parts[1] ? parseA1(parts[1]) : start;
      return new MockRange(
        this,
        start.row,
        start.col,
        end.row - start.row + 1,
        end.col - start.col + 1
      );
    }
    return new MockRange(this, a1OrRow, col, numRows || 1, numCols || 1);
  }

  getProtections() { return []; }
  deleteRow(rowNum) {
    if (rowNum >= 1 && rowNum <= this._rows.length) {
      this._rows.splice(rowNum - 1, 1);
    }
  }
  protect() {
    return {
      setDescription() { return this; },
      setWarningOnly() {},
      addEditor() {},
      getEditors() { return []; },
      removeEditor() {}
    };
  }
}

function letterToCol(letters) {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col;
}

function parseA1(ref) {
  const m = ref.match(/^([A-Z]+)(\d+)$/);
  if (!m) throw new Error('Invalid A1 ref: ' + ref);
  return { col: letterToCol(m[1]), row: parseInt(m[2], 10) };
}

class MockSpreadsheet {
  constructor(id) {
    this.id = id;
    this.sheets = new Map();
  }
  getId() { return this.id; }
  getSheetByName(name) { return this.sheets.get(name) || null; }
  insertSheet(name) {
    const s = new MockSheet(name);
    this.sheets.set(name, s);
    return s;
  }
}

function formatDateWithIntl(date, tz, pattern) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const yyyy = map.year;
  const MM = map.month;
  const dd = map.day;
  const hh = map.hour;
  const mm = map.minute;
  const ss = map.second;
  const a = (map.dayPeriod || '').toUpperCase();

  if (pattern === 'yyyy-MM-dd') return `${yyyy}-${MM}-${dd}`;
  if (pattern === 'dd-MM-yyyy') return `${dd}-${MM}-${yyyy}`;
  if (pattern === 'hh:mm a') return `${hh}:${mm} ${a}`;
  return `${yyyy}-${MM}-${dd} ${hh}:${mm}:${ss}`;
}

function createGasSandbox(options = {}) {
  const spreadsheet = new MockSpreadsheet(options.spreadsheetId || 'TEST-SS-001');
  const scriptProps = new Map();
  let lockBusy = false;
  let activeUserEmail = options.activeUserEmail || '';
  let effectiveUserEmail = options.effectiveUserEmail || 'owner@thebuddieskitchen.in';

  const SpreadsheetApp = {
    ProtectionType: { SHEET: 'SHEET' },
    getActiveSpreadsheet() { return spreadsheet; },
    openById(id) {
      if (id === spreadsheet.id) return spreadsheet;
      throw new Error('Spreadsheet not found: ' + id);
    }
  };

  const Sheets = {
    Spreadsheets: {
      Values: {
        batchUpdate(body, ssId) {
          const ss = SpreadsheetApp.openById(ssId);
          for (const item of body.data || []) {
            const bangIdx = item.range.indexOf('!');
            let sheetName = item.range.substring(0, bangIdx);
            if (sheetName.startsWith("'") && sheetName.endsWith("'")) {
              sheetName = sheetName.slice(1, -1).replace(/''/g, "'");
            }
            const a1 = item.range.substring(bangIdx + 1);
            const sheet = ss.getSheetByName(sheetName);
            sheet.getRange(a1).setValues(item.values);
          }
          return { totalUpdatedCells: (body.data || []).length };
        }
      }
    }
  };

  const PropertiesService = {
    getScriptProperties() {
      return {
        getProperty(k) { return scriptProps.has(k) ? scriptProps.get(k) : null; },
        setProperty(k, v) { scriptProps.set(k, String(v)); },
        deleteProperty(k) { scriptProps.delete(k); },
        getProperties() {
          const obj = {};
          for (const [k, v] of scriptProps.entries()) obj[k] = v;
          return obj;
        }
      };
    }
  };

  const LockService = {
    getScriptLock() {
      return {
        tryLock() {
          if (lockBusy) return false;
          lockBusy = true;
          return true;
        },
        releaseLock() {
          lockBusy = false;
        }
      };
    }
  };

  const Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    getUuid() { return crypto.randomUUID(); },
    computeDigest(alg, input) {
      const buf = crypto.createHash('sha256').update(String(input), 'utf8').digest();
      return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
    },
    computeHmacSha256Signature(msg, secret) {
      const buf = crypto.createHmac('sha256', String(secret)).update(String(msg), 'utf8').digest();
      return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
    },
    base64EncodeWebSafe(input) {
      return Buffer.from(String(input), 'utf8').toString('base64url');
    },
    base64DecodeWebSafe(input) {
      return Array.from(Buffer.from(String(input), 'base64url'));
    },
    newBlob(bytes) {
      const buf = Buffer.from(bytes);
      return {
        getDataAsString() { return buf.toString('utf8'); }
      };
    },
    formatDate(date, tz, pattern) {
      return formatDateWithIntl(date, tz, pattern);
    }
  };

  const Session = {
    getActiveUser() { return { getEmail: () => activeUserEmail }; },
    getEffectiveUser() { return { getEmail: () => effectiveUserEmail }; }
  };

  const ContentService = {
    MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
    createTextOutput(content) {
      let mime = 'TEXT';
      return {
        setMimeType(m) { mime = m; return this; },
        getMimeType() { return mime; },
        getContent() { return String(content || ''); }
      };
    }
  };

  const rootDir = path.resolve(__dirname, '..');
  const HtmlService = {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT' },
    createHtmlOutputFromFile(name) {
      const htmlPath = path.join(rootDir, `${name}.html`);
      const content = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
      return { getContent: () => content };
    },
    createTemplateFromFile(name) {
      const htmlPath = path.join(rootDir, `${name}.html`);
      const raw = fs.readFileSync(htmlPath, 'utf8');
      return {
        evaluate() {
          const rendered = raw.replace(/<\?!= include\('([^']+)'\); \?>/g, (_, incName) => {
            return HtmlService.createHtmlOutputFromFile(incName).getContent();
          });
          return {
            getContent: () => rendered,
            setTitle() { return this; },
            setXFrameOptionsMode() { return this; },
            addMetaTag() { return this; }
          };
        }
      };
    }
  };

  const context = vm.createContext({
    SpreadsheetApp,
    Sheets,
    PropertiesService,
    LockService,
    Utilities,
    Session,
    HtmlService,
    ContentService,
    Logger: { log() {} },
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite
  });

  const gsFiles = [
    'Utils.gs',
    'Setup.gs',
    'Auth.gs',
    'Menu.gs',
    'Settings.gs',
    'Counter.gs',
    'Orders.gs',
    'Printing.gs',
    'Sales.gs',
    'Code.gs'
  ];

  for (const file of gsFiles) {
    const src = fs.readFileSync(path.join(rootDir, file), 'utf8');
    vm.runInContext(src, context, { filename: file });
  }

  return {
    ctx: context,
    spreadsheet,
    scriptProps,
    setLockBusy(busy) { lockBusy = busy; },
    setActiveUserEmail(email) { activeUserEmail = email; }
  };
}

module.exports = { createGasSandbox };
