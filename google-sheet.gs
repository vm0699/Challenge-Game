// Paste this into your Google Sheet: Extensions > Apps Script. Steps are in README.md.
// Put your own long random password here, and the same one in SHEET_SECRET on Vercel.
// Do not save the real password in this file on GitHub.
const SECRET = 'CHANGE-ME';

const COLUMNS = {
  challengers: ['id', 'at', 'status', 'name', 'contact', 'city', 'work', 'problem', 'stake', 'trash', 'topic', 'kind'],
  results: ['id', 'at', 'name', 'problem', 'winner', 'video'],
};
const MAX_CHALLENGERS = 5000;
const MAX_PER_HOUR = 10;

function doPost(e) {
  let out;
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse(e.postData.contents);
    if (SECRET.length < 16) throw new Error('Set SECRET in the script to 16 characters or more, then deploy a new version.');
    if (body.secret !== SECRET) throw new Error('SHEET_SECRET does not match SECRET in the script.');
    lock.waitLock(20000); // one change at a time, so no sign-up is lost
    out = { ok: true, value: handle(body) };
    SpreadsheetApp.flush();
  } catch (err) {
    out = { ok: false, error: err.message };
  }
  lock.releaseLock();
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function handle(body) {
  if (body.op === 'status') {
    const sheet = open('challengers');
    const at = find(sheet, body.id);
    if (at) sheet.getRange(at, COLUMNS.challengers.indexOf('status') + 1).setValue(asText(body.status));
    return !!at;
  }
  if (!Object.keys(COLUMNS).includes(body.name)) throw new Error('Unknown tab.');
  const sheet = open(body.name);
  if (body.op === 'list') return rows(sheet, body.name);
  if (body.op === 'add') return add(sheet, body);
  if (body.op === 'remove') {
    const at = find(sheet, body.id);
    if (at) sheet.deleteRow(at);
    return !!at;
  }
  throw new Error('Unknown action.');
}

function add(sheet, body) {
  if (body.name === 'challengers') {
    const all = rows(sheet, body.name);
    if (all.some((r) => r.contact.toLowerCase() === body.row.contact.toLowerCase() && ['new', 'booked'].includes(r.status))) return 'duplicate';
    if (all.length >= MAX_CHALLENGERS) return 'full';
    if (body.limitKey) {
      const cache = CacheService.getScriptCache();
      const times = JSON.parse(cache.get(body.limitKey) || '[]').filter((t) => Date.now() - t < 3600e3);
      if (times.length >= MAX_PER_HOUR) return 'limited';
      cache.put(body.limitKey, JSON.stringify([...times, Date.now()]), 3600);
    }
  }
  const values = COLUMNS[body.name].map((c) => asText(body.row[c]));
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, values.length).setValues([values]);
  return 'ok';
}

// The leading ' makes Sheets keep it as plain text, so nobody can send in a formula.
function asText(v) { return v === undefined || v === null || v === '' ? '' : "'" + v; }

// Opens a tab, or makes it with a header row the first time.
function open(name) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(name);
  if (!sheet) sheet = book.insertSheet(name);
  if (!sheet.getLastRow()) {
    sheet.getRange(1, 1, 1, COLUMNS[name].length).setValues([COLUMNS[name]]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function rows(sheet, name) {
  const count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  return sheet.getRange(2, 1, count, COLUMNS[name].length).getDisplayValues()
    .filter((line) => line[0])
    .map((line) => Object.fromEntries(COLUMNS[name].map((c, i) => [c, line[i]])));
}

function find(sheet, id) {
  const count = sheet.getLastRow() - 1;
  if (count < 1 || !id) return 0;
  const at = sheet.getRange(2, 1, count, 1).getDisplayValues().findIndex((line) => line[0] === id);
  return at < 0 ? 0 : at + 2;
}
