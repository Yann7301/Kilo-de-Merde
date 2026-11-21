'use strict';
/* Test réseau : démarre le serveur, connecte 4 clients WebSocket (un vrai trajet réseau local) qui jouent une partie complète
   avec un robot en renfort, avec déconnexion/reconnexion, messages truqués, contrôle de confidentialité et limite de débit. */
const { start } = require('./server'), { createBot } = require('./bot'), E = require('./engine');
const SCALE = 20, TIMEOUT = 150000;
if (typeof WebSocket === 'undefined' || typeof fetch === 'undefined') { console.log('Il faut Node.js 22 ou plus (tape : node --version). Sur Termux : pkg upgrade nodejs'); process.exit(2); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
let CUR = 'démarrage', snap = () => '';
const results = []; const ok = (cond, msg) => { results.push([!!cond, msg]); console.log((cond ? '  OK  ' : ' ÉCHEC ') + msg); };
async function waitFor(cond, ms = 10000, step = 30) {
  const t0 = Date.now(); let beat = t0;
  while (Date.now() - t0 < ms) {
    if (cond()) return true; await sleep(step);
    if (Date.now() - beat > 5000) { beat = Date.now(); console.log('     … toujours en attente (' + Math.round((Date.now() - t0) / 1000) + ' s) : ' + CUR + ' ' + snap()); }
  }
  console.log(' ÉCHEC délai dépassé à l\'étape : ' + CUR + ' ' + snap()); return false;
}

(async () => {
  const srv = await start(0, { scale: SCALE }), port = srv.address().port, url = 'ws://127.0.0.1:' + port;
  let privacy = 0, statesSeen = 0, giveLeaks = 0, rngSeed = 7;
  function mk(name, withBot = true) {
    const c = { name, id: null, view: null, seat: -1, room: null, errors: [], refused: [], closed: false, bot: createBot(E.rngFrom(rngSeed++), { scale: SCALE }), ws: null, drive: null, welcomed: false };
    c.connect = () => new Promise(res => {
      const ws = new WebSocket(url); c.ws = ws; c.closed = false;
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name, id: c.id }));
      ws.onclose = () => { c.closed = true; };
      ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.t === 'welcome') { c.id = m.id; c.welcomed = true; res(); }
        else if (m.t === 'room') c.room = m;
        else if (m.t === 'state') {
          c.view = m.v; c.seat = m.seat; statesSeen++;
          const raw = JSON.stringify(m.v);
          if (m.v.players.some(p => 'h' in p || 'hand' in p || 'bn' in p || 'chasse' in p) || 'h' in m.v || /"tas"|"bots"|"rng"/.test(raw)) privacy++;
        }
        else if (m.t === 'ev') m.list.forEach(ev => { if (ev.e === 'give' && ev.to !== c.seat && 'card' in ev) giveLeaks++; });
        else if (m.t === 'refused') c.refused.push(m.err);
        else if (m.t === 'err') c.errors.push(m.msg);
      };
    });
    c.play = () => { c.drive = setInterval(() => { if (!c.view || c.closed || c.ws.readyState !== 1) return; const a = c.bot.step(c.view, Date.now()); if (a) c.ws.send(JSON.stringify({ t: 'a', a })); }, 40); };
    c.send = o => c.ws.send(typeof o === 'string' ? o : JSON.stringify(o));
    return c;
  }
  console.log('Serveur de test sur le port', port, '(chronos ×' + SCALE + ' plus rapides)');
  const h = await (await fetch('http://127.0.0.1:' + port + '/health')).json(); ok(h.ok, 'page /health répond');

  const [A, B, C, D] = ['Alice', 'Bob', 'Chloé', 'Dan'].map(n => mk(n));
  for (const c of [A, B, C, D]) await c.connect();
  ok([A, B, C, D].every(c => /^[0-9a-f]{32}$/.test(c.id)), 'les 4 joueurs reçoivent un identifiant de session');

  snap = () => A && A.view ? '[manche ' + A.view.round + '/' + A.view.rounds + ', phase ' + A.view.phase + ']' : '';
  CUR = 'création de la salle'; A.send({ t: 'create' }); await waitFor(() => A.room);
  const code = A.room.code; ok(/^[A-Z2-9]{4}$/.test(code) && A.room.host, 'Alice crée la salle ' + code);
  for (const c of [B, C, D]) { c.send({ t: 'join', room: code.toLowerCase() }); }
  await waitFor(() => A.room.members.length === 4); ok(A.room.members.length === 4, 'Bob, Chloé et Dan rejoignent (code accepté en minuscules)');

  B.send({ t: 'start' }); await sleep(150); ok(B.errors.some(e => /créateur/.test(e)), "un joueur qui n'est pas le créateur ne peut pas lancer la partie");
  D.send('ceci n est pas du json'); D.send({ t: 'nimporte' }); D.send([1, 2]); await sleep(150);
  ok(D.errors.length >= 3 && !D.closed, 'messages illisibles ou inconnus : refusés sans couper la connexion');
  [A, B, C, D].forEach((c, i) => c.send({ t: 'bonus', slots: [['papier', 'mouche', 'chasse'], ['insecticide', 'ventouse', 'xxx'], ['papier', 'papier', 'papier', 'papier'], []][i] }));
  await sleep(100);
  const X = mk('Intrus'); await X.connect(); X.send({ t: 'a', a: { t: 'tap' } }); X.send({ t: 'join', room: 'ZZZZ' }); await sleep(150);
  ok(X.errors.length >= 2, "un joueur hors partie ne peut ni jouer ni rejoindre une salle qui n'existe pas");

  CUR = 'lancement de la partie'; A.send({ t: 'start', n: 5 });
  await waitFor(() => A.view && A.view.n === 5, 5000); ok(A.view && A.view.n === 5 && A.view.players.length === 5, 'partie lancée : 4 joueurs + 1 robot');
  ok([A, B, C, D].every(c => c.seat >= 0 && c.view.you === c.seat), 'chacun connaît sa place à la table');
  [A, B, C, D].forEach(c => c.play());

  // déconnexion brutale puis retour avec le même identifiant
  CUR = 'partie en cours (attente de la manche 2)'; await waitFor(() => A.view.round >= 2 && A.view.phase === 'turn', TIMEOUT);
  const seatC = C.seat; clearInterval(C.drive); C.ws.close();
  await waitFor(() => A.view.players[seatC].auto, 5000);
  ok(A.view.players[seatC].auto === true, 'Chloé se déconnecte : un robot prend sa place aux yeux des autres');
  await sleep(600); await C.connect(); await waitFor(() => C.view && C.view.you === seatC && !C.view.players[seatC].auto, 5000);
  ok(C.view && C.view.you === seatC && C.view.players[seatC].auto === false, 'Chloé revient avec son identifiant : elle retrouve sa place et la main');
  C.play();

  CUR = 'fin de la partie'; const finished = await waitFor(() => [A, B, C, D].every(c => c.view && c.view.phase === 'over'), TIMEOUT, 100);
  ok(finished, 'la partie va jusqu\'au bout (classement final reçu par les 4 joueurs)');
  if (finished) {
    const r0 = JSON.stringify(A.view.over.ranking);
    ok([B, C, D].every(c => JSON.stringify(c.view.over.ranking) === r0), 'le classement final est identique chez tous les joueurs');
    const rk = A.view.over.ranking; ok(rk.length === 5 && rk[0].rank === 1 && rk.every((x, i) => !i || x.kg >= rk[i - 1].kg), 'classement cohérent : 5 joueurs, trié du moins au plus de kilos');
    console.log('     classement :', rk.map(x => x.rank + '. ' + x.name + ' ' + x.kg + ' kg').join(' | '));
  }
  ok(privacy === 0 && statesSeen > 100, 'confidentialité : ' + statesSeen + ' états reçus, aucun ne contient les mains, le tas ou les bonus des autres');
  ok(giveLeaks === 0, "confidentialité : la carte donnée n'est révélée qu'à celui qui la reçoit");
  console.log('     actions refusées par le serveur pendant la partie :', [A, B, C, D].reduce((s, c) => s + c.refused.length, 0));

  // partie déjà commencée / limite de débit
  const F = mk('Retardataire'); await F.connect(); F.send({ t: 'join', room: code }); await sleep(150);
  ok(F.errors.some(e => /commencée/.test(e)), 'on ne peut pas rejoindre une partie déjà commencée');
  const Fl = mk('Spammeur'); await Fl.connect(); for (let i = 0; i < 300; i++) Fl.send({ t: 'ping', echo: i });
  const cut = await waitFor(() => Fl.closed, 3000); ok(cut, 'un client qui envoie 300 messages à la seconde est déconnecté');

  [A, B, C, D, X, F, Fl].forEach(c => { clearInterval(c.drive); try { c.ws.close(); } catch (e) { } });
  await sleep(200); srv.stop();
  const bad = results.filter(r => !r[0]).length;
  console.log('\n' + (bad ? bad + ' VÉRIFICATION(S) EN ÉCHEC' : 'TOUT EST OK : ' + results.length + ' vérifications réussies'));
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('Test interrompu :', e); process.exit(2); });
