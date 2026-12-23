// Where challengers and results are kept: JSON files on a disk, or a Google Sheet (see google-sheet.gs).
// Both have: list(name), add(name, row, limitKey), setStatus(id, status), remove(name, id).
// add() answers 'ok', 'duplicate', 'full' or 'limited'. The other two answer true if the row was found.
const fs = require('fs');
const path = require('path');

const MAX_CHALLENGERS = 5000;

function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name + '.json');
  const load = (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), 'utf8')) : []);
  function save(name, rows) { // write then rename, so a crash never leaves half a file
    fs.writeFileSync(file(name) + '.tmp', JSON.stringify(rows, null, 2), { mode: 0o600 });
    fs.renameSync(file(name) + '.tmp', file(name));
  }
  for (const name of ['challengers', 'results']) {
    if (!Array.isArray(load(name))) throw new Error(`${file(name)} is damaged. Restore it from a backup.`);
  }
  return {
    async list(name) { return load(name); },
    async add(name, row) {
      const rows = load(name);
      if (name === 'challengers') {
        if (rows.some((r) => r.contact.toLowerCase() === row.contact.toLowerCase() && ['new', 'booked'].includes(r.status))) return 'duplicate';
        if (rows.length >= MAX_CHALLENGERS) return 'full';
      }
      save(name, [...rows, row]);
      return 'ok';
    },
    async setStatus(id, status) {
      const rows = load('challengers');
      const row = rows.find((r) => r.id === id);
      if (!row) return false;
      row.status = status;
      save('challengers', rows);
      return true;
    },
    async remove(name, id) {
      const rows = load(name);
      const rest = rows.filter((r) => r.id !== id);
      if (rest.length === rows.length) return false;
      save(name, rest);
      return true;
    },
  };
}

function sheetStore(url, secret) {
  async function call(body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, secret }), signal: AbortSignal.timeout(25000) });
    const raw = await r.text();
    let out;
    try { out = JSON.parse(raw); } catch { throw new Error(`Google Sheet: got a web page instead of data (status ${r.status}). Check SHEET_URL ends in /exec and the script is deployed with access for "Anyone".`); }
    if (!out.ok) throw new Error('Google Sheet: ' + out.error);
    return out.value;
  }
  return {
    list: (name) => call({ op: 'list', name }),
    add: (name, row, limitKey) => call({ op: 'add', name, row, limitKey }),
    setStatus: (id, status) => call({ op: 'status', id, status }),
    remove: (name, id) => call({ op: 'remove', name, id }),
  };
}

module.exports = { fileStore, sheetStore };
