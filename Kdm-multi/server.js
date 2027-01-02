'use strict';
/* Kilo de merde - serveur multijoueur (Node.js, aucune bibliothèque à installer).
   Lancer :  node server.js            (port 8080)
   Tester avec le jeu sur le même Wi-Fi :  STATIC=../kilo-de-merde node server.js
   Variables : PORT, STATIC (dossier du jeu à servir), SCALE (accélère les chronos pour les tests), ORIGINS (liste séparée par des virgules). */
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const E = require('./engine'), { createBot } = require('./bot');

const MAX_MSG = 16 * 1024, MAX_ROOMS = 200, MAX_NAME = 16, RATE = 40;   // taille max d'un message, nombre de salles, longueur du pseudo, messages max par seconde
const ALLOWED_BONUS = ['papier', 'mouche', 'ventouse', 'insecticide', 'chasse'];
const BOT_NAMES = ['Léo', 'Maëlle', 'Hugo', 'Jade', 'Tom', 'Inès', 'Lucas', 'Zoé', 'Nino'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };

function start(port, opts = {}) {
  const SCALE = opts.scale || +process.env.SCALE || 1, STATIC = opts.static != null ? opts.static : (process.env.STATIC || '');
  const ORIGINS = (opts.origins || process.env.ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const QUICK_N = 4, QUICK_WAIT = opts.quickWait || +process.env.QUICK_WAIT_MS || 20000, QUICK_MAX = opts.quickMax || +process.env.QUICK_MAX_MS || 35000, QUICK_AFTER = opts.quickAfter || +process.env.QUICK_AFTER_MS || 8000;
  const rooms = new Map(), sessions = new Map();   // sessions : id -> { id, name, conn, room }
  const T = {}; Object.keys(E.DEFAULT_T).forEach(k => { T[k] = E.DEFAULT_T[k] / SCALE; });

  // ---------- HTTP : santé + fichiers du jeu (pratique pour tester sur le Wi-Fi)
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    if (url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, rooms: rooms.size, online: [...sessions.values()].filter(x => x.conn).length })); return; }
    if (!STATIC) { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Serveur Kilo de merde : en marche.'); return; }
    let f = path.normalize(path.join(STATIC, url === '/' ? 'index.html' : url));
    if (!f.startsWith(path.resolve(STATIC))) { res.writeHead(403); res.end(); return; }   // pas de sortie du dossier
    fs.readFile(f, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Fichier introuvable : ' + url + '\nDossier du jeu utilisé : ' + path.resolve(STATIC) + '\n' +
          (fs.existsSync(path.join(STATIC, 'index.html')) ? '' : "ATTENTION : il n'y a pas de index.html dans ce dossier.\nRelance avec STATIC=<le dossier où se trouve ton index.html>.\n"));
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' }); res.end(data);
    });
  });

  // ---------- WebSocket minimal
  class Conn {
    constructor(socket) { this.socket = socket; this.buf = Buffer.alloc(0); this.frags = []; this.s = null; this.alive = true; this.last = Date.now(); this.count = 0; this.winStart = Date.now(); socket.on('data', d => this.onData(d)); socket.on('close', () => this.onClose()); socket.on('error', () => this.onClose()); }
    onData(chunk) {
      this.buf = Buffer.concat([this.buf, chunk]);
      for (;;) {
        if (this.buf.length < 2) return;
        const b0 = this.buf[0], b1 = this.buf[1], fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
        let len = b1 & 0x7f, off = 2;
        if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (this.buf.length < 10) return; const big = this.buf.readBigUInt64BE(2); if (big > BigInt(MAX_MSG)) { this.close(1009); return; } len = Number(big); off = 10; }
        if (len > MAX_MSG) { this.close(1009); return; }
        if (!masked) { this.close(1002); return; }
        if (this.buf.length < off + 4 + len) return;
        const mask = this.buf.subarray(off, off + 4), payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
        this.buf = this.buf.subarray(off + 4 + len);
        this.onFrame(fin, op, payload);
      }
    }
    onFrame(fin, op, payload) {
      this.last = Date.now();
      if (op === 8) { this.close(1000); return; }
      if (op === 9) { this.raw(0x8a, payload); return; }
      if (op === 10) return;
      if (op === 1 || op === 0) {
        if (op === 1) this.frags = [];
        this.frags.push(payload);
        if (this.frags.reduce((s, b) => s + b.length, 0) > MAX_MSG) { this.close(1009); return; }
        if (fin) { const msg = Buffer.concat(this.frags).toString('utf8'); this.frags = []; this.onMessage(msg); }
      }
    }
    onMessage(text) {
      const now = Date.now();
      if (now - this.winStart > 1000) { this.winStart = now; this.count = 0; }
      if (++this.count > RATE) { this.close(1008); return; }   // trop de messages : on coupe
      let m; try { m = JSON.parse(text); } catch (e) { this.send({ t: 'err', msg: 'message illisible' }); return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) { this.send({ t: 'err', msg: 'message invalide' }); return; }
      try { handle(this, m); } catch (e) { console.error('erreur de traitement :', e); this.send({ t: 'err', msg: 'erreur du serveur' }); }
    }
    raw(byte0, p) {
      if (!this.alive) return;
      let h; if (p.length < 126) h = Buffer.from([byte0, p.length]);
      else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = byte0; h[1] = 126; h.writeUInt16BE(p.length, 2); }
      else { h = Buffer.alloc(10); h[0] = byte0; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
      try { this.socket.write(Buffer.concat([h, p])); } catch (e) { /* connexion déjà fermée */ }
    }
    send(obj) { this.raw(0x81, Buffer.from(JSON.stringify(obj))); }
    close(code) { if (!this.alive) return; this.raw(0x88, Buffer.from([code >> 8, code & 255])); this.alive = false; try { this.socket.end(); } catch (e) { } this.onClose(); }
    onClose() { if (this.gone) return; this.gone = true; this.alive = false; if (this.s && this.s.conn === this) { this.s.conn = null; leave(this.s, true); } }
  }
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return; }
    if (ORIGINS.length && req.headers.origin && !ORIGINS.includes(req.headers.origin)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.setNoDelay(true);
    new Conn(socket);
  });

  // ---------- salles et sessions
  const cleanName = s => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME) || 'Joueur';
  // pseudos en partie publique : filtre simple (insultes, haine, termes sexuels) ; un pseudo refusé devient « Joueur1234 »
  const BAD_PART = ['salope', 'connard', 'connasse', 'enculer', 'encule', 'nigger', 'nigga', 'negre', 'pedophile', 'pedo', 'nazi', 'hitler', 'bitch', 'fuck', 'cunt', 'bougnoul', 'youpin', 'gouine'], BAD_EXACT = ['fdp', 'ntm', 'pute', 'pd', 'tg', 'nique', 'niquer', 'sexe', 'bite'];
  function okName(name) {
    const n = String(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/0/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/[4@]/g, 'a').replace(/[5$]/g, 's').replace(/[^a-z]/g, '');
    return !BAD_PART.some(w => n.includes(w)) && !BAD_EXACT.includes(n);
  }
  function newCode() { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; for (let t = 0; t < 50; t++) { let c = ''; for (let i = 0; i < 4; i++) c += A[crypto.randomInt(A.length)]; if (!rooms.has(c)) return c; } return null; }
  function roomInfo(r, s) { return { t: 'room', code: r.code, host: r.host === s.id, started: !!r.game, members: r.members.map(m => ({ name: m.name, you: m.id === s.id, host: m.id === r.host, av: m.av | 0, lvl: m.lvl | 0 || 1, ready: !!m.ready })), n: r.n || 4, max: 6, pub: !!r.pub, wait: r.pub && !r.game ? Math.max(0, (r.startAt || 0) - Date.now()) : 0 }; }
  function broadcastRoom(r) { r.members.forEach(m => { if (m.conn) m.conn.send(roomInfo(r, m)); }); }
  function sendState(r, force) {
    const G = r.game; if (!G) return; const now = Date.now();
    r.members.forEach(m => { if (m.conn) { const seat = G.players.findIndex(p => p.id === m.id); m.conn.send({ t: 'state', v: E.view(G, m.id, now), seat }); } });
    r.lastSent = now; r.sentVer = G.ver;
  }
  function sendEvents(r, ev) {
    if (!ev.length) return;
    r.members.forEach(m => { if (m.conn) { const seat = r.game.players.findIndex(p => p.id === m.id); m.conn.send({ t: 'ev', list: ev.map(e => E.eventFor(e, seat)) }); } });
  }
  function leave(s, disconnected) {
    const r = s.room; if (!r) return;
    if (r.game) {   // en pleine partie : un robot prend la place, on peut revenir avec le même identifiant
      const p = r.game.players.find(x => x.id === s.id); if (p) { p.auto = true; r.game.ver++; }
      if (!disconnected) { r.members = r.members.filter(m => m.id !== s.id); s.room = null; }
    } else { r.members = r.members.filter(m => m.id !== s.id); s.room = null; if (r.host === s.id && r.members.length) r.host = r.members[0].id; if (r.pub && !r.members.length) rooms.delete(r.code); else broadcastRoom(r); }
    if (!r.members.some(m => m.conn)) r.emptySince = Date.now();
  }
  function startGame(r, wantN) {
    const humans = r.members, n = Math.max(3, Math.min(6, Math.max(humans.length, wantN | 0 || humans.length)));
    const names = BOT_NAMES.filter(x => !humans.some(h => h.name === x)); const players = humans.map(m => ({ id: m.id, name: m.name, bonus: m.bonus || [], av: m.av || 0, lvl: m.lvl || 1 }));
    const rng = Math.random;
    while (players.length < n) { const k = players.length - humans.length; players.push({ id: 'bot' + k + '-' + r.code, name: (r.pub ? '🤖 ' : '') + names[k % names.length], bot: true, av: Math.floor(Math.random() * 16), lvl: 1 + Math.floor(Math.random() * 25), bonus: ['papier', 'mouche', 'chasse', 'ventouse', 'insecticide'].filter(() => rng() < .45).slice(0, 3) }); }
    r.game = E.createGame(players, { rng, T });
    r.bots = {}; r.game.players.forEach(p => { r.bots[p.id] = createBot(rng, { scale: SCALE }); });
    const ev = E.start(r.game, Date.now()); r.lastSent = 0; sendEvents(r, ev); sendState(r); broadcastRoom(r);
    r.loop = setInterval(() => step(r), 100);
  }
  function step(r) {
    const G = r.game, now = Date.now(); if (!G) return;
    let ev = E.tick(G, now);
    G.players.forEach(p => {   // robots : places vides et joueurs déconnectés
      if (!(p.bot || p.auto) || G.phase === 'over') return;
      const a = r.bots[p.id].step(E.view(G, p.id, now), now); if (!a) return;
      const res = E.act(G, p.id, a, now); if (res.ok) ev = ev.concat(res.ev);
    });
    sendEvents(r, ev);
    if (G.ver !== r.sentVer || now - r.lastSent > 1000) sendState(r);
    if (G.phase === 'over' && !r.overAt) r.overAt = now;
  }
  const gc = setInterval(() => {   // nettoyage des salles vides ou terminées et des connexions mortes
    const now = Date.now();
    rooms.forEach((r, code) => {
      const dead = (r.emptySince && now - r.emptySince > 5 * 60000) || (r.overAt && now - r.overAt > 3 * 60000);
      if (dead) { clearInterval(r.loop); rooms.delete(code); r.members.forEach(m => { const s = sessions.get(m.id); if (s && s.room === r) s.room = null; }); }
    });
    sessions.forEach((s, id) => { if (!s.conn && !s.room) sessions.delete(id); });
  }, 15000);
  const hb = setInterval(() => { /* ping : détecte les téléphones qui ont perdu le réseau */
    const now = Date.now();
    sessions.forEach(s => { if (s.conn) { if (now - s.conn.last > 60000) s.conn.close(1001); else s.conn.raw(0x89, Buffer.alloc(0)); } });
  }, 20000);

  const lb = setInterval(() => {   // parties rapides : départ quand la table est pleine ou que l'attente est finie (les places libres deviennent des robots)
    const now = Date.now();
    rooms.forEach(r => { if (r.pub && !r.game && r.members.length && (r.members.length >= r.n || now >= r.startAt)) { r.members.forEach(x => { x.bonus = []; }); startGame(r, r.n); } });
  }, 250);

  // ---------- messages des clients
  function handle(c, m) {
    if (m.t === 'hello') {
      let s = typeof m.id === 'string' && /^[0-9a-f]{32}$/.test(m.id) ? sessions.get(m.id) : null;
      if (s) { if (s.conn && s.conn !== c) { const old = s.conn; s.conn = null; old.s = null; old.close(1000); } }   // même joueur sur un autre appareil : l'ancien est déconnecté
      else { s = { id: crypto.randomBytes(16).toString('hex'), room: null, conn: null }; sessions.set(s.id, s); }
      s.name = cleanName(m.name); s.conn = c; c.s = s;
      c.send({ t: 'welcome', id: s.id, name: s.name });
      if (s.room) {   // retour dans une partie en cours
        const r = s.room, p = r.game && r.game.players.find(x => x.id === s.id);
        if (p) { p.auto = false; r.game.ver++; r.emptySince = null; }
        c.send(roomInfo(r, s)); if (r.game) sendState(r);
      }
      return;
    }
    const s = c.s; if (!s) { c.send({ t: 'err', msg: 'dis bonjour d\'abord (hello)' }); return; }
    switch (m.t) {
      case 'create': {
        if (s.room) { c.send({ t: 'err', msg: 'déjà dans une salle' }); return; }
        if (rooms.size >= MAX_ROOMS) { c.send({ t: 'err', msg: 'serveur plein' }); return; }
        const code = newCode(); if (!code) { c.send({ t: 'err', msg: 'serveur plein' }); return; }
        const r = { code, host: s.id, n: 4, members: [], game: null, bots: {}, created: Date.now() };
        rooms.set(code, r); r.members.push(s); s.room = r; s.bonus = []; s.ready = false; broadcastRoom(r); return;
      }
      case 'quick': {   // partie rapide en ligne : on rejoint une salle publique en attente, ou on en ouvre une
        if (s.room) { c.send({ t: 'err', msg: 'déjà dans une salle' }); return; }
        const now = Date.now(); let r = null;
        rooms.forEach(x => { if (x.pub && !x.game && x.members.length < x.n && x.startAt - now > Math.min(2500, QUICK_WAIT / 4) && (!r || x.members.length > r.members.length)) r = x; });
        if (!r) {
          if (rooms.size >= MAX_ROOMS) { c.send({ t: 'err', msg: 'serveur plein' }); return; }
          const code = newCode(); if (!code) { c.send({ t: 'err', msg: 'serveur plein' }); return; }
          r = { code, host: s.id, pub: true, n: QUICK_N, members: [], game: null, bots: {}, created: now, startAt: now + QUICK_WAIT };
          rooms.set(code, r);
        } else r.startAt = Math.min(r.created + QUICK_MAX, Math.max(r.startAt, now + QUICK_AFTER));
        if (!okName(s.name)) s.name = 'Joueur' + (1000 + crypto.randomInt(9000));
        if (r.members.some(x => x.name === s.name)) s.name = s.name.slice(0, 12) + '#' + (2 + crypto.randomInt(98));
        r.members.push(s); s.room = r; s.bonus = []; s.ready = false; r.emptySince = null; broadcastRoom(r); return;
      }
      case 'join': {
        if (s.room) { c.send({ t: 'err', msg: 'déjà dans une salle' }); return; }
        const r = rooms.get(String(m.room || '').toUpperCase());
        if (!r || r.pub) { c.send({ t: 'err', msg: 'salle introuvable' }); return; }
        if (r.game) { c.send({ t: 'err', msg: 'partie déjà commencée' }); return; }
        if (r.members.length >= 6) { c.send({ t: 'err', msg: 'salle pleine' }); return; }
        r.members.push(s); s.room = r; s.bonus = []; s.ready = false; r.emptySince = null; broadcastRoom(r); return;
      }
      case 'leave': leave(s, false); c.send({ t: 'left' }); return;
      case 'bonus': {   // choix des bonus avant la partie (3 emplacements)
        if (!s.room || s.room.game) return;
        s.bonus = s.room.pub ? [] : (Array.isArray(m.slots) ? m.slots : []).filter(x => ALLOWED_BONUS.includes(x)).slice(0, 3);   // plus tard : vérifié avec l'inventaire du compte
        const av = Number.isInteger(m.av) && m.av >= 0 && m.av < 64 ? m.av : 0, lvl = Number.isInteger(m.lvl) && m.lvl >= 1 && m.lvl <= 999 ? m.lvl : 1;   // avatar et niveau : affichage seulement
        const changed = s.av !== av || s.lvl !== lvl; s.av = av; s.lvl = lvl;
        if (changed) broadcastRoom(s.room);
        return;
      }
      case 'ready': {   // « je suis prêt » : vu par tout le monde dans le salon
        const r = s.room; if (!r || r.game || r.pub) return;
        const v = !!m.v; if (s.ready !== v) { s.ready = v; broadcastRoom(r); }
        return;
      }
      case 'size': {    // le créateur choisit le nombre de joueurs (les places libres seront des robots)
        const r = s.room; if (!r || r.game) return;
        if (r.pub) { c.send({ t: 'err', msg: 'partie rapide : table de ' + r.n + ' joueurs' }); return; }
        if (r.host !== s.id) { c.send({ t: 'err', msg: 'seul le créateur choisit le nombre de joueurs' }); return; }
        const n = m.n | 0; if (n < 3 || n > 6) { c.send({ t: 'err', msg: 'entre 3 et 6 joueurs' }); return; }
        if (n < r.members.length) { c.send({ t: 'err', msg: 'trop de joueurs déjà dans la salle' }); return; }
        r.n = n; broadcastRoom(r); return;
      }
      case 'start': {
        const r = s.room; if (!r || r.game) { c.send({ t: 'err', msg: 'pas de salle à lancer' }); return; }
        if (r.pub) { c.send({ t: 'err', msg: 'partie rapide : lancement automatique' }); return; }
        if (r.host !== s.id) { c.send({ t: 'err', msg: 'seul le créateur lance la partie' }); return; }
        r.members.forEach(x => { x.bonus = x.bonus || []; }); startGame(r, (+m.n) || r.n); return;
      }
      case 'a': {   // action de jeu
        const r = s.room; if (!r || !r.game) { c.send({ t: 'err', msg: 'pas de partie en cours' }); return; }
        const res = E.act(r.game, s.id, m.a, Date.now());
        if (!res.ok) { c.send({ t: 'refused', err: res.err }); return; }
        sendEvents(r, res.ev); sendState(r); return;
      }
      case 'ping': c.send({ t: 'pong', now: Date.now(), echo: m.echo }); return;
      default: c.send({ t: 'err', msg: 'message inconnu' });
    }
  }

  return new Promise((resolve, reject) => {
    server.once('error', err => { clearInterval(gc); clearInterval(hb); clearInterval(lb); reject(err); });   // port déjà pris, etc.
    server.listen(port, () => {
      server.removeAllListeners('error'); server.on('error', e => console.error('erreur du serveur :', e.message));
      server.stop = () => { clearInterval(gc); clearInterval(hb); clearInterval(lb); rooms.forEach(r => clearInterval(r.loop)); server.close(); server.closeAllConnections && server.closeAllConnections(); };
      server.rooms = rooms; server.sessions = sessions;
      resolve(server);
    });
  });
}

module.exports = { start };
if (require.main === module) {
  (async () => {
    let port = +process.env.PORT || 8080, srv = null;
    for (let i = 0; i < 15 && !srv; i++) {
      try { srv = await start(port); }
      catch (e) {
        if (e.code !== 'EADDRINUSE') { console.error('Impossible de démarrer le serveur :', e.message); process.exit(1); }
        console.log('⚠️  Le port ' + port + " est déjà utilisé (un ancien serveur tourne peut-être encore). J'essaie le port " + (port + 1) + '…\n    Pour arrêter les anciens serveurs : pkill -f server.js   (ou ferme l\'autre fenêtre Termux)');
        port++;
      }
    }
    if (!srv) { console.error('Aucun port libre trouvé entre 8080 et ' + port + '.'); process.exit(1); }
    console.log('Serveur Kilo de merde sur le port ' + port + (process.env.STATIC ? ' (jeu servi depuis ' + path.resolve(process.env.STATIC) + ')' : ''));
    const S = process.env.STATIC;
    if (S) {
      if (!fs.existsSync(path.join(S, 'index.html'))) console.log('⚠️  ATTENTION : pas de index.html dans ' + path.resolve(S) + ' : Chrome affichera « introuvable ».\n    Relance avec STATIC=<le dossier où se trouve ton index.html>  (pour le trouver : find ~ -name index.html)');
      else if (!fs.existsSync(path.join(S, 'multi.js'))) console.log('⚠️  multi.js est absent de ' + path.resolve(S) + ' : copie-le dans le dossier du jeu.');
      else if (!/multi\.js/.test(fs.readFileSync(path.join(S, 'index.html'), 'utf8'))) console.log('⚠️  index.html ne charge pas multi.js : ajoute <script src="multi.js"></script> après cartes.js.');
      else console.log('Jeu prêt : ouvre http://127.0.0.1:' + port + ' dans Chrome.');
    } else console.log('Serveur seul (sans le jeu). Pour servir le jeu : STATIC=<dossier du jeu> node server.js');
  })();
}
