// गपशप (GupShup) signaling / matchmaking server
// Deploy: Railway / Render / any Node host. Start: npm install && npm start
// Env: PORT (host deta hai), GIRLS_PLAN_TOKENS (comma-separated valid plan tokens,
// payment judne par Razorpay webhook se token issue hoga), REPORT_BAN_LIMIT (default 3)
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const BAN_LIMIT = parseInt(process.env.REPORT_BAN_LIMIT || '3', 10);
const planTokens = new Set((process.env.GIRLS_PLAN_TOKENS || '').split(',').map(s => s.trim()).filter(Boolean));

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({ ok: true, online: clients.size })); }
  res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'});
  res.end('गपशप सर्वर चालू है');
});
const wss = new WebSocketServer({ server });

const clients = new Map();      // ws -> user
const reports = new Map();      // deviceId -> count
const banned = new Set();       // deviceId
let seq = 0;

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcastOnline() {
  for (const ws of clients.keys()) send(ws, { type: 'online', count: clients.size });
}
function compatible(a, b) {
  if (a.ws === b.ws || a.partner || b.partner) return false;
  if (a.blocked.has(b.deviceId) || b.blocked.has(a.deviceId)) return false;
  if (a.mode !== b.mode) return false;
  if (a.mode === 'girls') {
    // Ek taraf verified opt-in ladki (host), dusri taraf plan wala seeker
    const host = a.role === 'host' ? a : b.role === 'host' ? b : null;
    const seeker = a.role === 'seeker' ? a : b.role === 'seeker' ? b : null;
    return !!(host && seeker && host !== seeker);
  }
  return true; // random: sabke liye muft
}
function tryMatch(user) {
  for (const other of clients.values()) {
    if (other.waiting && compatible(user, other)) {
      user.partner = other; other.partner = user;
      user.waiting = other.waiting = false;
      send(user.ws, { type: 'matched', partnerName: other.name, initiator: true });
      send(other.ws, { type: 'matched', partnerName: user.name, initiator: false });
      return true;
    }
  }
  user.waiting = true;
  send(user.ws, { type: 'waiting', online: clients.size });
  return false;
}
function unpair(user, notifyPartner = true) {
  const p = user.partner;
  user.partner = null; user.waiting = false;
  if (p) { p.partner = null; p.waiting = false;
    if (notifyPartner) send(p.ws, { type: 'partner_left' }); }
  return p;
}

wss.on('connection', (ws) => {
  const user = { id: ++seq, ws, deviceId: '', name: 'पार्टनर', gender: '',
    mode: 'random', role: 'seeker', partner: null, waiting: false, blocked: new Set() };
  clients.set(ws, user); broadcastOnline();

  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'join') {
      user.deviceId = String(msg.deviceId || '');
      user.name = String(msg.name || 'पार्टनर').slice(0, 30);
      user.gender = msg.gender || '';
      user.mode = msg.mode === 'girls' ? 'girls' : 'random';
      user.blocked = new Set(Array.isArray(msg.blocked) ? msg.blocked : []);
      if (banned.has(user.deviceId)) {
        return send(ws, { type: 'error', message: 'आपका अकाउंट नियम तोड़ने पर बंद है।' });
      }
      if (user.mode === 'girls') {
        // Verified opt-in ladki = host. Verification admin dwara server par hogi:
        // abhi ke liye VERIFIED_GIRLS env me deviceIds daalein (comma-separated).
        const verified = new Set((process.env.VERIFIED_GIRLS || '').split(',').map(s => s.trim()).filter(Boolean));
        if (user.gender === 'female' && msg.girlOptIn && verified.has(user.deviceId)) {
          user.role = 'host';
        } else if (planTokens.has(String(msg.planToken || ''))) {
          user.role = 'seeker';
        } else {
          return send(ws, { type: 'error',
            message: 'गर्ल्स चैट के लिए ₹299/महीना प्लान ज़रूरी है। भुगतान जल्द आ रहा है — तब तक रैंडम चैट मुफ़्त है।' });
        }
      }
      tryMatch(user);
    }
    else if (msg.type === 'signal') {
      if (user.partner) send(user.partner.ws, { type: 'signal', data: msg.data });
    }
    else if (msg.type === 'next') {
      const p = unpair(user); if (p) tryMatch(p);
      tryMatch(user);
    }
    else if (msg.type === 'report') {
      const p = user.partner;
      if (p) {
        user.blocked.add(p.deviceId);
        const n = (reports.get(p.deviceId) || 0) + 1;
        reports.set(p.deviceId, n);
        console.log('report', p.deviceId, msg.reason, 'total', n);
        if (n >= BAN_LIMIT) banned.add(p.deviceId);
      }
      const old = unpair(user); if (old) tryMatch(old);
      tryMatch(user);
    }
    else if (msg.type === 'leave') {
      const p = unpair(user); if (p) tryMatch(p);
    }
  });
  ws.on('close', () => {
    const p = unpair(user); clients.delete(ws); broadcastOnline();
    if (p) tryMatch(p);
  });
});
server.listen(PORT, () => console.log('GupShup signaling server on port', PORT));
