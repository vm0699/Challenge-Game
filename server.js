// Zero-dependency server: serves /public, stores challengers and results in DATA_DIR or a Google Sheet.
// Run it with `node server.js`, or let Vercel load it as a function (vercel.json).
// Settings (environment variables) are described in README.md.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fileStore, sheetStore } = require('./store');

const PORT = process.env.PORT || 4321;
const PUBLIC = path.join(__dirname, 'public');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || !!process.env.VERCEL;
const SITE_URL = (process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : '')).replace(/\/+$/, '');
const HOUR = 3600e3;
const STANDALONE = require.main === module; // false on Vercel, which has no permanent disk
const { SHEET_URL, SHEET_SECRET } = process.env;

// The admin key comes from ADMIN_KEY, or is generated once into admin-key.txt.
const keyFile = path.join(DATA, 'admin-key.txt');
let ADMIN_KEY = process.env.ADMIN_KEY1 || process.env.ADMIN_KEY; // the Vercel project uses ADMIN_KEY1
let store = null;
const problems = [];
if (ADMIN_KEY && ADMIN_KEY.length < 16) problems.push('ADMIN_KEY must be at least 16 characters.');
if (SHEET_URL && !SHEET_SECRET) problems.push('SHEET_URL is set, so SHEET_SECRET is needed too.');
if (!STANDALONE && !SHEET_URL) problems.push('SHEET_URL and SHEET_SECRET are needed to save anything here.');
if (!STANDALONE && !ADMIN_KEY) problems.push('ADMIN_KEY is needed to open the admin page.');
if (problems.length) {
  problems.forEach((p) => console.error(p));
  if (STANDALONE) process.exit(1); // on Vercel the pages still load, and saving answers "not set up"
}
if (SHEET_URL && SHEET_SECRET) store = sheetStore(SHEET_URL, SHEET_SECRET);
else if (STANDALONE) store = fileStore(DATA);
if (!ADMIN_KEY && STANDALONE) {
  fs.mkdirSync(DATA, { recursive: true });
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(12).toString('hex'), { mode: 0o600 });
  ADMIN_KEY = fs.readFileSync(keyFile, 'utf8').trim();
  if (ADMIN_KEY.length < 16) { console.error(`${keyFile} is empty or too short. Delete it and restart.`); process.exit(1); }
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function db() {
  if (!store) throw new HttpError(503, 'This site is not fully set up yet. Try again later.');
  return store;
}
// The public score is remembered for 30 seconds, because reading a sheet is slow.
let score = null;
async function publicResults() {
  if (!score || Date.now() - score.at > 30e3) score = { at: Date.now(), rows: await db().list('results') };
  return score.rows;
}

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
// Trims, removes control characters and invisible text-direction tricks, and limits length.
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max) : '');

function clientIp(req) {
  let ip = req.socket.remoteAddress || '';
  // The last entry is the one our own proxy added; earlier ones can be forged by the visitor.
  if (TRUST_PROXY && req.headers['x-forwarded-for']) ip = req.headers['x-forwarded-for'].split(',').pop().trim();
  ip = ip.replace(/^::ffff:/, '');
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; // one IPv6 home = one address
}

const hits = new Map();
const recent = (key) => (hits.get(key) || []).filter((t) => Date.now() - t < HOUR);
const hit = (key) => hits.set(key, [...recent(key), Date.now()]);
setInterval(() => { for (const key of hits.keys()) if (!recent(key).length) hits.delete(key); }, 10 * 60e3).unref();

function requireAdmin(req) {
  if (!ADMIN_KEY || ADMIN_KEY.length < 16) throw new HttpError(503, 'Set ADMIN_KEY (16 characters or more) on the host first.');
  const key = 'admin ' + clientIp(req);
  if (recent(key).length >= 20) throw new HttpError(429, 'Too many wrong keys. Try again in an hour.');
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  if (crypto.timingSafeEqual(hash(req.headers['x-admin-key'] || ''), hash(ADMIN_KEY))) return;
  hit(key);
  throw new HttpError(401, 'Wrong admin key.');
}

async function readBody(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20000) throw new HttpError(413, 'That is too much text.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* handled below */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'That request could not be read.');
  return body;
}

async function api(req, res, route) {
  const key = req.method + ' ' + route;
  if (key === 'GET /api/health') return json(res, 200, { ok: true });
  if (key === 'GET /api/results') return json(res, 200, req.headers['x-admin-key'] ? await db().list('results') : await publicResults());

  if (key === 'POST /api/challengers') {
    const b = await readBody(req);
    if (b.website) return json(res, 201, { ok: true }); // hidden field: only bots fill it
    const row = {
      id: crypto.randomUUID(), at: new Date().toISOString(), status: 'new',
      name: text(b.name, 80), contact: text(b.contact, 120), city: text(b.city, 80),
      work: text(b.work, 120), problem: text(b.problem, 80), stake: text(b.stake, 80), trash: text(b.trash, 200),
      topic: text(b.topic, 300), kind: b.kind === 'Build' ? 'Build' : b.kind === 'Idea' ? 'Idea' : '',
    };
    if (!row.name || !row.contact || !row.city) throw new HttpError(400, 'Add your name, contact and city.');
    if (!/^(@?[\w.]{2,30}|[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/(www\.)?instagram\.com\/\S+)$/i.test(row.contact)) throw new HttpError(400, 'Enter an email address or an Instagram name, so I can reach you.');
    if (row.problem === 'My own topic' && !row.topic) throw new HttpError(400, 'Tell me your topic.');
    if (b.consent !== true) throw new HttpError(400, 'You need to be 18 or older and agree to being filmed.');
    const ip = 'signup ' + clientIp(req);
    const limited = new HttpError(429, 'Too many sign-ups from here. Try again in an hour.');
    if (recent(ip).length >= 10) throw limited;
    // The sheet counts too, since Vercel may run several copies of this server. It only gets a scrambled address.
    const saved = await db().add('challengers', row, crypto.createHmac('sha256', ADMIN_KEY || '').update(ip).digest('hex'));
    if (saved === 'duplicate') throw new HttpError(409, 'You already have a challenge waiting. I’ll message you soon.');
    if (saved === 'full') throw new HttpError(503, 'Sign-ups are full right now. Try again later.');
    if (saved === 'limited') throw limited;
    hit(ip);
    return json(res, 201, { ok: true });
  }

  requireAdmin(req);
  if (key === 'GET /api/challengers') return json(res, 200, await db().list('challengers'));

  if (key === 'POST /api/status') {
    const b = await readBody(req);
    if (!['new', 'booked', 'done', 'passed'].includes(b.status)) throw new HttpError(400, 'Unknown status.');
    if (!(await db().setStatus(text(b.id, 80), b.status))) throw new HttpError(404, 'Challenger not found.');
    return json(res, 200, { ok: true });
  }

  if (key === 'POST /api/results') {
    const b = await readBody(req);
    const row = { id: crypto.randomUUID(), at: new Date().toISOString(), name: text(b.name, 80), problem: text(b.problem, 80), winner: b.winner, video: text(b.video, 300) };
    if (!row.name || !row.problem || !['me', 'them'].includes(row.winner)) throw new HttpError(400, 'Add a name, challenge and winner.');
    if (row.video && !(URL.canParse(row.video) && new URL(row.video).protocol === 'https:')) throw new HttpError(400, 'The video link must start with https://');
    await db().add('results', row);
    score = null;
    return json(res, 201, { ok: true });
  }

  const del = route.match(/^\/api\/(results|challengers)\/([\w-]+)$/);
  if (req.method === 'DELETE' && del) {
    if (!(await db().remove(del[1], del[2]))) throw new HttpError(404, 'That was already deleted.');
    score = null;
    return json(res, 200, { ok: true });
  }
  throw new HttpError(404, 'Not found.');
}

async function page(req, res, route) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Not allowed.');
  if (route === '/') route = '/index.html';
  if (!path.extname(route)) route += '.html';
  const target = path.join(PUBLIC, route);
  let body = null, status = 200, ext = path.extname(target);
  if (!route.includes('\0') && target.startsWith(PUBLIC + path.sep) && TYPES[ext]) body = await fs.promises.readFile(target).catch(() => null);
  if (!body) { status = 404; ext = '.html'; body = await fs.promises.readFile(path.join(PUBLIC, '404.html')); }
  if (ext === '.html') body = Buffer.from(body.toString('utf8').replaceAll('{{SITE_URL}}', SITE_URL));
  const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url') + '"';
  const headers = { 'Content-Type': TYPES[ext], 'Cache-Control': 'no-cache', ETag: etag };
  if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(status, { ...headers, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function handler(req, res) {
  try {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    if (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    let route;
    try { route = decodeURIComponent(req.url.split('?')[0]); } catch { throw new HttpError(400, 'Bad address.'); }
    await (route.startsWith('/api/') ? api(req, res, route) : page(req, res, route));
  } catch (e) {
    if (!e.status) console.error(new Date().toISOString(), req.method, e);
    if (res.headersSent || res.destroyed) return res.destroy();
    if (e.status === 413) res.setHeader('Connection', 'close');
    json(res, e.status || 500, { error: e.status ? e.message : 'Something broke on our side. Try again in a minute.' });
  }
}
module.exports = handler;

if (STANDALONE) {
  const server = http.createServer(handler);
  server.requestTimeout = 15000;
  server.listen(PORT, () => {
    const at = `http://localhost:${server.address().port}`;
    console.log(`Site:   ${at}\nMatch:  ${at}/match\nAdmin:  ${at}/admin  (key: ${process.env.ADMIN_KEY1 || process.env.ADMIN_KEY ? 'from ADMIN_KEY' : 'saved in ' + keyFile})`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}
