// Runs server.js the way Vercel does (loaded as a function), with google-sheet.gs behind a stand-in for Google.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const KEY = 'test-key-test-key-123', SECRET = 'sheet-secret-sheet-secret';
const tabs = {}, cache = {};
const cell = (v) => String(v).replace(/^'/, ''); // Sheets hides the leading '
function fakeTab() {
  const grid = [];
  return {
    grid,
    getLastRow: () => grid.length, setFrozenRows() {}, deleteRow: (r) => grid.splice(r - 1, 1),
    getRange: (r, c, h = 1, w = 1) => ({
      setValue: (v) => { grid[r - 1][c - 1] = v; },
      setValues: (vals) => vals.forEach((line, i) => { assert.equal(line.length, w); grid[r - 1 + i] = [...line]; }),
      getDisplayValues: () => grid.slice(r - 1, r - 1 + h).map((line) => line.slice(c - 1, c - 1 + w).map(cell)),
    }),
  };
}
const script = vm.createContext({
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => t }) },
  SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSheetByName: (n) => tabs[n] || null, insertSheet: (n) => (tabs[n] = fakeTab()) }) },
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'google-sheet.gs'), 'utf8').replace("'CHANGE-ME'", JSON.stringify(SECRET)), script);

let google, site, base, broken = false;
const answers = [];
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
before(async () => {
  google = http.createServer(async (req, res) => {
    if (req.method === 'GET') return res.end(answers[Number(req.url.slice(1))]);
    let raw = ''; for await (const c of req) raw += c;
    if (broken) return res.end('<html>Sign in</html>');
    answers.push(script.doPost({ postData: { contents: raw } }));
    res.writeHead(302, { Location: '/' + (answers.length - 1) }); res.end(); // Google answers with a redirect
  });
  Object.assign(process.env, { SHEET_URL: await listen(google) + '/exec', SHEET_SECRET: SECRET, ADMIN_KEY: KEY, VERCEL: '1' });
  site = http.createServer(require('../server.js'));
  base = await listen(site);
});
after(() => { for (const s of [google, site]) { s.close(); s.closeAllConnections(); } });

let n = 0;
const person = (extra) => ({ name: 'Test', contact: `p${++n}@example.com`, city: 'Chennai', problem: 'The clinic queue', stake: 'x', consent: true, ...extra });
const send = (url, body, { method = 'POST', key, ip = `10.0.0.${++n}` } = {}) =>
  fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(key && { 'x-admin-key': key }) }, body: body && JSON.stringify(body) });
const list = async (what, key = KEY) => (await send('/api/' + what, undefined, { method: 'GET', key })).json();

test('empty sheet, then sign-up, status and delete', async () => {
  assert.deepEqual(await list('challengers'), []);
  const p = person({ name: '=1+1', trash: "'quoted'" });
  assert.equal((await send('/api/challengers', p)).status, 201);
  assert.equal(tabs.challengers.grid[1][3], "'=1+1", 'formulas are stored as text');
  const [row] = await list('challengers');
  assert.equal(row.name, '=1+1'); assert.equal(row.trash, "'quoted'"); assert.equal(row.status, 'new');
  assert.equal((await send('/api/challengers', { ...p, contact: p.contact.toUpperCase() })).status, 409);
  assert.equal((await send('/api/status', { id: row.id, status: 'done' }, { key: KEY })).status, 200);
  assert.equal((await list('challengers'))[0].status, 'done');
  assert.equal((await send('/api/status', { id: 'nope', status: 'done' }, { key: KEY })).status, 404);
  assert.equal((await send('/api/challengers/' + row.id, undefined, { method: 'DELETE', key: KEY })).status, 200);
  assert.equal((await send('/api/challengers/' + row.id, undefined, { method: 'DELETE', key: KEY })).status, 404);
});
test('results reach the public score', async () => {
  assert.deepEqual(await list('results', ''), []);
  assert.equal((await send('/api/results', { name: 'A', problem: 'P', winner: 'me' }, { key: KEY })).status, 201);
  assert.equal((await list('results', '')).length, 1);
});
test('private data still needs the key', async () => {
  assert.equal((await send('/api/challengers', undefined, { method: 'GET' })).status, 401);
});
test('simultaneous sign-ups are kept, and the sheet limits each visitor', async () => {
  const before = (await list('challengers')).length;
  const all = await Promise.all(Array.from({ length: 15 }, () => send('/api/challengers', person(), { ip: '7.7.7.7' })));
  assert.equal(all.filter((r) => r.status === 201).length, 10);
  assert.equal(all.filter((r) => r.status === 429).length, 5);
  assert.equal((await list('challengers')).length, before + 10);
  assert.doesNotMatch(Object.keys(cache).join(), /7\.7\.7\.7/);
});
test('the script refuses a wrong secret', () => {
  assert.match(script.doPost({ postData: { contents: JSON.stringify({ op: 'list', name: 'challengers', secret: 'x' }) } }), /"ok":false/);
});
test('a broken sheet gives an error, and pages keep working', async () => {
  broken = true;
  assert.equal((await send('/api/challengers', person())).status, 500);
  assert.equal((await fetch(base + '/')).status, 200);
  broken = false;
});
