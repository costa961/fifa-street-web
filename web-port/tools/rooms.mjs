// Rooms for a match between two computers (serve.mjs --friend-port, deploy/): the messages that set up the WebRTC
// connection between the host's page (web/src/friend.ts) and the friend's (web/src/guest.ts). The picture, sound
// and buttons go straight between the two browsers, or through the TURN server beside this one.
//   TURN_HOST, TURN_SECRET: that server's name and shared secret (coturn's use-auth-secret); unset: none.
//
// GET  /api/rooms            200 where rooms are on
// POST /api/rooms            {room?, key?} -> {room, key, ice}. Only on the players' port, behind the login
// POST /api/rooms/ID/join    {key?} -> {key, ice}; 409 when somebody else is in
// GET  /api/rooms/ID/events?key=   server-sent events: {t:'peer', id} (null: absent), {t:'msg', m}
// POST /api/rooms/ID/send?key=     a message for the other side
// POST /api/rooms/ID/leave?key=    the friend goes away / the host closes the room
import crypto from 'node:crypto';

const { TURN_HOST = '', TURN_SECRET = '' } = process.env;
if (TURN_HOST && (TURN_SECRET.length < 16 || TURN_SECRET === 'CHANGE_ME')) {
  console.error('rooms: TURN_SECRET must have at least 16 characters');
  process.exit(2);
}

// tells a browser its public address when this server's port 3478 is closed: enough for a direct connection
const PUBLIC_STUN = { urls: 'stun:stun.l.google.com:19302' };

const MAX_ROOMS = 20, MAX_BODY = 64 * 1024, MAX_QUEUE = 200;
const GUEST_GRACE = 10_000, HOST_GRACE = 10 * 60_000, CREDENTIAL_HOURS = 12;

const id = bytes => crypto.randomBytes(bytes).toString('base64url');
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

/** STUN and TURN for the browsers; the TURN password is made for this visit and expires (coturn's use-auth-secret). */
function ice() {
  if (!TURN_HOST) return [PUBLIC_STUN];
  const username = `${Math.floor(Date.now() / 1000) + CREDENTIAL_HOURS * 3600}:street`;
  const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
  return [{ urls: `stun:${TURN_HOST}:3478` }, PUBLIC_STUN,
    { urls: [`turn:${TURN_HOST}:3478?transport=udp`, `turn:${TURN_HOST}:3478?transport=tcp`], username, credential }];
}

// ---- rooms: two sides each, `id` names the page that is there now (a reload gets a new one) ----
const rooms = new Map();
const side = (key, visit) => ({ key, id: visit, stream: null, queue: [], timer: null });
const other = (room, s) => s === room.host ? room.guest : room.host;

function push(s, value) {
  const line = `data: ${JSON.stringify(value)}\n\n`;
  if (s.stream) s.stream.write(line);
  else if (s.queue.length < MAX_QUEUE) s.queue.push(line);
}
const presence = (to, from) => { if (to) push(to, { t: 'peer', id: from?.stream ? from.id : null }); };

function closeSide(room, s) {
  clearTimeout(s.timer);
  s.stream?.end();
  s.stream = null;
  if (s === room.host) {
    rooms.delete(room.name);
    if (room.guest) { presence(room.guest, null); clearTimeout(room.guest.timer); room.guest.stream?.end(); }
  } else if (s === room.guest) {
    room.guest = null;
    presence(room.host, null);
  }
}
const expire = (room, s) => {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => closeSide(room, s), s === room.host ? HOST_GRACE : GUEST_GRACE);
};
/** The same page's place taken again after a reload: what was queued for the old page is void. */
function renew(room, s) {
  s.id = id(6);
  s.queue = [];
  s.stream?.end();
  s.stream = null;
  expire(room, s);
}

setInterval(() => { for (const r of rooms.values()) for (const s of [r.host, r.guest]) s?.stream?.write(': still here\n\n'); }, 15_000).unref();

const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };

async function body(req) {
  const parts = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
    parts.push(c);
  }
  if (!size) return {};
  let value;
  try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* below */ }
  if (!value || typeof value !== 'object') throw Object.assign(new Error('bad JSON'), { status: 400 });
  return value;
}

async function api(req, res, url, mayCreate) {
  const [, , , name, action] = url.pathname.split('/');
  if (mayCreate && url.pathname === '/api/rooms') {
    if (req.method === 'GET') return json(res, 200, {});
    if (req.method !== 'POST') return json(res, 405, { error: 'method' });
    const b = await body(req);
    const old = rooms.get(b.room);
    if (old && same(b.key, old.host.key)) {
      renew(old, old.host);
      presence(old.guest, null);
      return json(res, 200, { room: old.name, key: old.host.key, ice: ice() });
    }
    if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: 'The server has too many rooms open.' });
    const room = { name: id(9), host: side(id(18), id(6)), guest: null };
    rooms.set(room.name, room);
    expire(room, room.host);
    return json(res, 200, { room: room.name, key: room.host.key, ice: ice() });
  }

  const room = rooms.get(name);
  if (!room) return json(res, 404, { error: 'This room is closed. Ask for a new link.' });
  if (action === 'join' && req.method === 'POST') {
    const b = await body(req);
    if (room.guest) {
      if (!same(b.key ?? '', room.guest.key)) return json(res, 409, { error: 'Somebody is already playing in this room.' });
      renew(room, room.guest);
      presence(room.host, null);
    } else {
      room.guest = side(id(18), id(6));
      expire(room, room.guest);
    }
    return json(res, 200, { key: room.guest.key, ice: ice() });
  }

  const key = url.searchParams.get('key') ?? '';
  const me = same(key, room.host.key) ? room.host : room.guest && same(key, room.guest.key) ? room.guest : null;
  if (!me) return json(res, 403, { error: 'Not in this room.' });
  if (action === 'events' && req.method === 'GET') {
    clearTimeout(me.timer);
    me.stream?.end();
    me.stream = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1000\n\n');
    presence(me, other(room, me));
    for (const line of me.queue.splice(0)) res.write(line);
    presence(other(room, me), me);
    res.on('close', () => {
      if (me.stream !== res) return;
      me.stream = null;
      expire(room, me);
    });
    return;
  }
  if (action === 'send' && req.method === 'POST') {
    const m = await body(req), to = other(room, me);
    if (to) push(to, { t: 'msg', m });
    return json(res, 200, {});
  }
  if (action === 'leave' && req.method === 'POST') { closeSide(room, me); return json(res, 200, {}); }
  return json(res, 404, { error: 'not found' });
}

export async function roomsApi(req, res, url, mayCreate) {
  try {
    await api(req, res, url, mayCreate);
  } catch (e) {
    if (!e?.status) console.error(e);
    if (res.headersSent) res.end();
    else json(res, e?.status ?? 500, { error: e?.status ? e.message : 'server error' });
  }
}
