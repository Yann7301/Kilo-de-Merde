/* Kilo de merde - mode multijoueur (client).
   À charger APRÈS le script principal et cartes.js :  <script src="multi.js"></script>  juste avant </body>.
   Principe : le serveur décide de tout. Ici on affiche ce qu'il envoie en réutilisant l'affichage du jeu solo,
   et on lui envoie les actions du joueur (donner une carte, taper, suivre, feinter, bonus). */
(function () {
  'use strict';
  if (typeof render !== 'function' || typeof PF === 'undefined') return;
  const MP = window.MP = { on: false, inGame: false, state: 'config', room: null, seat: 0, n: 0, view: null, skew: 0, status: '' };
  let ws = null, sid = null, shouldReconnect = false, retry = null, selSid = null, dealT0 = 0, dealTimer = null, beepT = null, ringRaf = null, turnKey = '', overDone = false, voteT = null, callTimers = [], gameBonus = [];
  const L = s => (s - MP.seat + MP.n) % MP.n;                       // place du serveur -> place locale (moi = 0)
  const now = () => Date.now() + MP.skew;
  const ls = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { } } };

  // ---------- style du salon
  const st = document.createElement('style');
  st.textContent =
    '#mp{z-index:5}#mp .panel{min-width:300px;max-width:92vw;align-items:stretch}#mp label{font-size:12px;opacity:.85;text-align:left}' +
    '.mpin{background:#fff;color:#222;border:0;border-radius:10px;padding:7px 10px;font-size:15px;font-weight:700;width:100%}' +
    '#mp .code{font-size:34px;font-weight:900;letter-spacing:6px;color:var(--gold);text-shadow:0 2px 0 #000}' +
    '#mp .mem{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}#mp .mem span{background:#0007;border-radius:10px;padding:3px 10px;font-size:13px;font-weight:800}#mp .mem span.h{outline:2px solid var(--gold)}' +
    '#mp .row2 .mb{text-align:center}#mp small.st{min-height:16px;opacity:.9}' +
    '#mp.inroom h2{display:none}#mp.inroom{gap:6px}#mp .panel{max-width:94%}#mp .lob{display:grid;grid-template-columns:1.25fr 1fr;gap:14px;align-items:start;text-align:left}#mp .lobl,#mp .lobr{display:flex;flex-direction:column;gap:6px;align-items:stretch;min-width:0}' +
    '#mp .cnt2{font-size:12px;font-weight:800;color:#ffe39a;text-align:center}#mp .seats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}' +
    '#mp .seat{background:#0007;border-radius:10px;padding:5px 2px;display:flex;flex-direction:column;align-items:center;gap:1px;min-width:0}#mp .seat.h{outline:2px solid var(--gold)}#mp .seat.me{background:#1f5a38}#mp .seat.bot{opacity:.55;border:2px dashed #fff5}' +
    '#mp .sav{width:40px;height:40px;border-radius:50%;overflow:hidden;border:2px solid var(--gold);background:#3a2410;display:flex;align-items:center;justify-content:center;font-size:22px}#mp .sav .av{width:100%;height:100%;border:0;border-radius:50%}#mp .sav svg{width:100%;height:100%;display:block}' +
    '#mp .seat b{font-size:11px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#mp .seat small{font-size:9px;opacity:.8}#mp .seat i{font-style:normal;font-size:10px;color:#7dff9a}#mp .seat i.w{color:#ffd34d;opacity:.8}' +
    '#hm1 .mb.gr:not(:disabled){background:linear-gradient(#3fd6c6,#1b8f9e);box-shadow:0 4px 0 #0b4f58,0 0 12px rgba(63,214,198,.55)}';
  document.head.appendChild(st);
  const mp = document.createElement('div');
  mp.id = 'mp'; mp.className = 'ov';
  mp.innerHTML = '<h2>🌐 Multijoueurs</h2><div class="panel" id="mpbody"></div><button class="sec" id="mpback">← Retour</button>';
  document.body.appendChild(mp);
  const bonusSlots = $('bonus-slots'), bsParent = bonusSlots ? bonusSlots.parentNode : null, bsNext = bonusSlots ? bonusSlots.nextSibling : null;

  // ---------- connexion
  function defaultUrl() {
    const saved = ls.get('kdm_server'); if (saved) return saved;
    if (/^https?:$/.test(location.protocol) && !/github\.io$/.test(location.hostname)) return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
    return 'ws://192.168.1.10:8080';
  }
  const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  function connect(url, name) {
    return new Promise((resolve, reject) => {
      let w; try { w = new WebSocket(url); } catch (e) { reject(new Error('adresse invalide')); return; }
      let opened = false; ws = w;
      w.onopen = () => { opened = true; w.send(JSON.stringify({ t: 'hello', name, id: sid || undefined })); };
      w.onerror = () => { if (!opened) reject(new Error('serveur injoignable')); };
      w.onclose = () => { if (ws === w) { ws = null; onClose(); } if (!opened) reject(new Error('serveur injoignable')); };
      w.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (m.t === 'welcome') { sid = m.id; ls.set('kdm_sid', sid); resolve(); }
        else onMsg(m);
      };
    });
  }
  function onClose() {
    if (!shouldReconnect) return;
    MP.status = 'Connexion perdue… reconnexion'; if (MP.inGame) toast('📶 Connexion perdue : reconnexion…', 2500); else mpRender();
    clearTimeout(retry); retry = setTimeout(() => { if (shouldReconnect && !ws) connect(MP.url, MP.name).catch(() => onClose()); }, 1500);
  }
  function onMsg(m) {
    if (m.t === 'room') {
      const old = MP.room && MP.room.code === m.code ? MP.room.members.map(x => x.name) : null;
      if (!old) MP.ready = false;
      if (old && !MP.inGame) {
        m.members.forEach(x => { if (!old.includes(x.name) && !x.you) { toast('➕ ' + x.name + ' a rejoint la salle', 2200); sCard(); } });
        old.forEach(n => { if (!m.members.some(x => x.name === n)) toast('➖ ' + n + ' a quitté la salle', 2200); });
      }
      MP.waitEnd = Date.now() + (m.wait | 0); MP.room = m; if (MP.state !== 'room' || !MP.inGame) { MP.state = 'room'; if (!MP.inGame) mpRender(); } }
    else if (m.t === 'left') { MP.room = null; MP.ready = false; MP.state = 'menu'; mpRender(); }
    else if (m.t === 'state') onState(m.v, m.seat);
    else if (m.t === 'ev') { if (MP.inGame) onEvents(m.list); }
    else if (m.t === 'refused') { if (MP.inGame) vib(40); }
    else if (m.t === 'err') toast('⚠️ ' + m.msg, 2400);
  }

  // ---------- salon
  MP.open = function () {
    au(); MP.name = ls.get('kdm_name') || 'Joueur'; MP.url = defaultUrl();
    $('menu').style.display = 'none'; mp.style.display = 'flex';
    MP.state = ws && ws.readyState === 1 ? (MP.room ? 'room' : 'menu') : 'config'; mpRender();
  };
  function closeLobby() {
    mp.style.display = 'none';
    if (bonusSlots && bsParent && bonusSlots.parentNode !== bsParent) bsParent.insertBefore(bonusSlots, bsNext);
  }
  function mpRender() {
    const b = $('mpbody'); if (!b) return;
    mp.classList.toggle('inroom', MP.state === 'room' && !!MP.room);   // dans la salle : on cache le titre pour que tout tienne à l'écran
    if (MP.state === 'config') {
      b.innerHTML = '<label>Ton pseudo</label><input id="mpname" class="mpin" maxlength="16" value="' + MP.name.replace(/"/g, '') + '">' +
        '<label>Adresse du serveur</label><input id="mpurl" class="mpin" value="' + MP.url.replace(/"/g, '') + '" autocapitalize="off" autocorrect="off" spellcheck="false">' +
        '<button class="mb g" id="mpgo" style="text-align:center">Se connecter</button><small class="st" id="mpstat">' + (MP.status || '') + '</small>';
      $('mpgo').onclick = async () => {
        MP.name = ($('mpname').value || 'Joueur').trim().slice(0, 16) || 'Joueur'; MP.url = $('mpurl').value.trim();
        ls.set('kdm_name', MP.name); ls.set('kdm_server', MP.url); sid = ls.get('kdm_sid') || null;
        $('mpstat').textContent = 'Connexion…'; $('mpgo').disabled = true; shouldReconnect = true;
        try { await connect(MP.url, MP.name); MP.state = 'menu'; MP.status = ''; mpRender(); if (MP.auto) { const code = MP.auto.code; MP.auto = null; send({ t: 'join', room: code }); } }
        catch (e) { shouldReconnect = false; MP.status = '❌ ' + e.message; mpRender(); }
      };
    } else if (MP.state === 'menu') {
      b.innerHTML = '<div class="lob"><div class="lobl"><b>Bonjour ' + MP.name.replace(/</g, '') + ' !</b>' +
        '<button class="mb g big" id="mpquick" style="text-align:center">🌍 Partie rapide<br><small>Joue tout de suite avec des joueurs en ligne (des robots complètent la table)</small></button>' +
        '<small class="st">Pas de bonus en partie rapide pour l\'instant.</small></div>' +
        '<div class="lobr"><label>Avec des amis</label><button class="mb bl" id="mpcr" style="text-align:center">➕ Créer une salle privée</button>' +
        '<label>… ou entre le code d\'une salle</label><input id="mpcode" class="mpin" maxlength="4" placeholder="ABCD" autocapitalize="characters" style="text-transform:uppercase;text-align:center;letter-spacing:4px">' +
        '<button class="mb bl" id="mpjn" style="text-align:center">Rejoindre</button></div></div>';
      $('mpquick').onclick = () => send({ t: 'quick' });
      $('mpcr').onclick = () => send({ t: 'create' });
      $('mpjn').onclick = () => send({ t: 'join', room: $('mpcode').value.trim() });
    } else if (MP.state === 'room' && MP.room) {
      const r = MP.room, N = Math.max(r.n || 4, r.members.length), nb = Math.max(0, N - r.members.length), esc = x => String(x).replace(/[<>&"]/g, '');
      const seat = m => '<div class="seat' + (m.host && !r.pub ? ' h' : '') + (m.you ? ' me' : '') + '"><div class="sav">' + avatar(m.av) + '</div><b>' + (m.host && !r.pub ? '👑 ' : '') + esc(m.name) + '</b><small>Niv ' + m.lvl + (m.you ? ' · toi' : '') + '</small>' + (r.pub ? '<i class="w">&nbsp;</i>' : (m.ready ? '<i>✅ prêt</i>' : (m.host ? '<i>créateur</i>' : '<i class="w">en attente</i>'))) + '</div>';
      const bot = '<div class="seat bot"><div class="sav">🤖</div><b>Robot</b><small>' + (r.pub ? "si personne d'autre" : 'complète la table') + '</small><i class="w">&nbsp;</i></div>';
      const seats = '<div class="seats">' + r.members.map(seat).join('') + Array(nb + 1).join(bot) + '</div>';
      if (r.pub) {
        b.innerHTML = '<div class="lob"><div class="lobl"><label>🌍 Partie rapide en ligne</label><div class="cnt2" id="mpwait"></div>' +
          '<div class="cnt2">👥 ' + r.members.length + ' joueur' + (r.members.length > 1 ? 's' : '') + ' dans cette salle</div>' + seats + '</div>' +
          '<div class="lobr"><small class="st">🔎 On cherche d\'autres joueurs…<br>Les places vides seront prises par des robots 🤖.<br>Pas de bonus en partie rapide pour l\'instant.</small>' +
          '<button class="mb sm" id="mpleave" style="text-align:center">Quitter</button></div></div>';
        if (!MP.waitT) MP.waitT = setInterval(tickWait, 250);
        tickWait(); sendProfile();
      } else {
        const ready = r.members.filter(m => m.ready && !m.host).length, others = r.members.length - 1;
        b.innerHTML = '<div class="lob"><div class="lobl"><label>Code de la salle (à donner à tes amis)</label><div class="code">' + r.code + '</div>' +
          '<div class="cnt2">👥 ' + r.members.length + ' joueur' + (r.members.length > 1 ? 's' : '') + (nb ? ' · 🤖 ' + nb + ' robot' + (nb > 1 ? 's' : '') : '') + ' · table de ' + N + '</div>' + seats + '</div>' +
          '<div class="lobr"><label>Tes bonus pour cette partie</label><div id="mpslots"></div>' +
          (r.host ? '<label>Joueurs à la table (les places libres : robots)</label><div class="row2" id="mpn"></div><button class="mb g" id="mpgo2" style="text-align:center">▶ Lancer la partie' + (others > 0 ? ' (' + ready + '/' + others + ' prêts)' : '') + '</button>'
            : '<button class="mb ' + (MP.ready ? 'or' : 'g') + '" id="mpready" style="text-align:center">' + (MP.ready ? '✋ Je ne suis plus prêt' : '✅ Je suis prêt') + '</button><small class="st">Le créateur lance la partie.</small>') +
          '<button class="mb pu" id="mpinv" style="text-align:center">📤 Inviter un ami</button>' +
          '<button class="mb sm" id="mpleave" style="text-align:center">Quitter la salle</button></div></div>';
        if (bonusSlots) { $('mpslots').appendChild(bonusSlots); renderBonusSlots(); }
        sendProfile();
        if (r.host) {
          const nbx = $('mpn'); [3, 4, 5, 6].forEach(k => { const x = document.createElement('button'); x.className = 'sec'; x.textContent = k; x.disabled = k < r.members.length; x.style.outline = k === N ? '3px solid var(--gold)' : ''; x.onclick = () => send({ t: 'size', n: k }); nbx.appendChild(x); });
          $('mpgo2').onclick = () => { sendProfile(); send({ t: 'start', n: N }); };
        } else $('mpready').onclick = () => { MP.ready = !MP.ready; send({ t: 'ready', v: MP.ready }); mpRender(); };
        $('mpinv').onclick = () => MP.invite();
      }
      $('mpleave').onclick = () => { send({ t: 'leave' }); };
    }
  }
  function tickWait() {   // compte à rebours de la partie rapide
    const e = $('mpwait');
    if (!e || !MP.room || !MP.room.pub || MP.inGame || MP.state !== 'room') { clearInterval(MP.waitT); MP.waitT = null; return; }
    const n = Math.max(0, Math.ceil(((MP.waitEnd || 0) - Date.now()) / 1000));
    e.textContent = n > 0 ? '⏱ Départ dans ' + n + ' s' : "🚀 C'est parti…";
  }
  MP.invite = function () {   // partage le code de salle (WhatsApp, SMS…) avec un lien qui ouvre le jeu et rejoint la salle
    const r = MP.room; if (!r || r.pub) return;
    let u = location.origin + location.pathname + '?salle=' + r.code;
    try { if (new URL(MP.url).host !== location.host) u += '&srv=' + encodeURIComponent(MP.url); } catch (e) { }
    const text = 'Rejoins ma partie de Kilo de merde ! Code de la salle : ' + r.code;
    if (navigator.share) navigator.share({ title: 'Kilo de merde', text, url: u }).catch(() => { });
    else if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text + ' ' + u).then(() => toast('📋 Lien copié : colle-le dans un message', 2600), () => toast(text + ' ' + u, 7000));
    else toast(text + ' ' + u, 7000);
  };
  function sendProfile() {   // bonus choisis (que le joueur possède), avatar et niveau
    const slots = (PF.selSlots || []).filter(id => id && (PF.bag[id] || 0) > 0);
    const cnt = {}; const ok = slots.filter(id => (cnt[id] = (cnt[id] || 0) + 1) <= (PF.bag[id] || 0));
    send({ t: 'bonus', slots: ok, av: PF.eq.sk, lvl: PF.lvl });
  }
  $('mpback').onclick = () => {
    if (MP.state === 'room') { send({ t: 'leave' }); return; }
    closeLobby(); showHome();
  };
  // le choix des bonus change : on prévient le serveur
  const _rbs = renderBonusSlots; renderBonusSlots = function () { _rbs(); if (MP.state === 'room' && !MP.inGame) sendProfile(); };

  // lien d'invitation : ?salle=ABCD (et &srv=adresse du serveur si la page n'est pas servie par lui)
  try {
    const q = new URLSearchParams(location.search), code = (q.get('salle') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4), srv = q.get('srv');
    if (code.length === 4) {
      MP.auto = { code, srv: srv && /^wss?:\/\//.test(srv) ? srv : null };
      history.replaceState(null, '', location.pathname);
      const _sh = showHome;
      showHome = function () { _sh(); setTimeout(() => { if (!MP.auto) return; MP.open(); if (MP.auto.srv) { MP.url = MP.auto.srv; mpRender(); } toast('Invitation : salle ' + code + '. Connecte-toi pour la rejoindre.', 5000); }, 500); };
    }
  } catch (e) { }

  // bouton Multijoueurs du menu
  const mb = document.querySelector('#hm1 .mb.gr');
  if (mb) {
    mb.disabled = false; mb.textContent = '🌐 MULTIJOUEURS'; mb.onclick = () => MP.open();
    Array.prototype.forEach.call(document.querySelectorAll('#hm1 .soonw .soon:not(.l)'), x => { x.style.display = 'none'; });
  }

  // ---------- entrée dans la partie
  function enterGame(v) {
    MP.inGame = true; MP.on = true; overDone = false; selSid = null; turnKey = ''; gameBonus = [];
    ep++; paused = false; au(); goFull(); musicStart('jeu'); SN.forEach(loadSmp);
    ['menu', 'over', 'rules', 'stats', 'shop', 'bag', 'gold', 'set', 'qv', 'vote'].forEach(i => { const e = $(i); if (e) e.style.display = 'none'; });
    closeLobby(); $('stage').innerHTML = ''; $('fcd').style.display = 'none'; $('feint').classList.remove('cooldown');
    // les bonus choisis sont consommés dans le sac (comme en solo) ; ceux qui ne servent pas reviennent à la fin
    (PF.selSlots || []).forEach(id => { if (id && (PF.bag[id] || 0) > 0) { PF.bag[id]--; gameBonus.push(id); } });
    PF.selSlots = [null, null, null]; Store.save(PF); renderBonusSlots();
    G = null; MP.mirror(v); renderMyAvatar(); applyTheme(); buildRings(); render();
  }

  // ---------- le miroir : on reconstruit l'état du jeu solo à partir de la vue du serveur
  const PH = { lobby: 'deal', between: 'res' };
  MP.mirror = function (v) {
    MP.n = v.n; MP.seat = v.you; const n = v.n, old = G;
    const seats = n === 3 ? [1, 3] : n === 4 ? [0, 2, 4] : n === 5 ? [0, 1, 3, 4] : [0, 1, 2, 3, 4];
    const P = new Array(n);
    v.players.forEach(pl => {
      const j = L(pl.i), me = j === 0;
      const p = P[j] = {
        nm: me ? 'Toi' : pl.name, i: j, me, srv: pl.i, h: [], k: [], s: [], bn: [], roundWins: pl.wins, gull: .7, auto: pl.auto,
        av: me ? PF.eq.sk : pl.av, lvl: me ? PF.lvl : pl.lvl, tp: pl.tp ? { round: v.round } : null, fl: pl.fl ? { round: v.round } : null, fcEnd: 0, vis: 0
      };
      p.k = pl.kilos.map(id => { const val = +String(id).split('_')[1] || 2; return { r: val === 100 ? 0 : val - 1, s: 4, kid: id }; });
      if (me) {
        p.h = v.hand.map((c, idx) => ({ r: c.r, s: c.s, sid: idx })); p.bn = v.bn.map(id => ({ id }));
        p.s = Array.from({ length: v.chasse }, () => ({ r: 6, s: 0, b: 1 })); p.fcEnd = performance.now() + pl.fcLeft;
      } else p.h = Array.from({ length: pl.n }, () => ({ r: 0, s: 0 }));
    });
    const call = v.call ? { i: L(v.call.i), real: v.call.real, fol: v.call.fol.map(s => ({ p: P[L(s)], ms: 0 })), t0: performance.now(), settled: false } : null;
    G = {
      n, ranks: [], tas: new Array(v.tasN), P, seats, rounds: v.rounds, round: v.round, cur: L(v.cur), phase: PH[v.phase] || v.phase, call,
      sel: P[0].h.find(c => c.sid === selSid) || null, sort: 'r', tc: v.tc, tk: old ? old.tk : 0, bonus: true, mp: true,
      tpSel: old ? old.tpSel : false, tgt: old ? old.tgt : null, pick: null, dealing: false, fresh: false
    };
    applyDeal();
  };
  function applyDeal() {   // distribution : les cartes arrivent une à une comme en solo
    if (!G || !MP.view) return false;
    const n = G.n, T = MP.view.T || { deal: 2200 }, step = Math.min(80, Math.max(20, (T.deal - 900) / (5 * n))), el = Date.now() - dealT0, total = 5 * n * step + 800;
    if (!dealT0 || el >= total) { G.dealing = false; return false; }
    G.dealing = true;
    G.P.forEach(p => { let c = 0; for (let r = 0; r < 5; r++) if ((r * n + p.i) * step + 650 <= el) c++; p.vis = c; });
    return true;
  }
  function startDeal(e) {
    dealT0 = Date.now(); const n = MP.n, T = (MP.view && MP.view.T) || { deal: 2200 }, step = Math.min(80, Math.max(20, (T.deal - 900) / (5 * n)));
    sWhoosh(); clearInterval(dealTimer);
    for (let r = 0; r < 5; r++) for (let j = 0; j < n; j++) setTimeout(() => { if (!MP.inGame) return; sCard(); const el = j === 0 ? $('hand') : $('fan' + j); fly($('tas'), el, { hide: 1 }); }, (r * n + j) * step);
    dealTimer = setInterval(() => {
      if (!G) return; const was = G.dealing; applyDeal();
      if (was && !G.dealing) { G.fresh = true; render(); G.fresh = false; clearInterval(dealTimer); } else render();
    }, 80);
    const starter = L(e.starter), f = G && G.P[starter];
    banner('Manche ' + e.round + '/' + e.rounds, f ? (f.me ? 'Tu as la dame de ♥ : tu commences !' : f.nm + ' a la dame de ♥ et commence') : '', 2200);
  }

  // ---------- état reçu du serveur
  function onState(v, seat) {
    MP.seat = seat; MP.skew = v.now - Date.now(); MP.view = v; MP.n = v.n;
    if (!MP.inGame) { if (v.phase !== 'lobby') enterGame(v); return; }
    MP.mirror(v); syncUi(v); render();
    if (v.phase === 'over') mpOver(v);
  }
  function syncUi(v) {
    const me = G.P[0], cd = $('feint'), left = v.players[v.you].fcLeft;
    if (left > 0 && !cd.classList.contains('cooldown')) {   // attente de la feinte : le grisé tourne pendant le temps restant
      const total = (v.T && v.T.feint) || 60000; cd.style.animationDelay = '';
      cd.classList.add('cooldown'); const after = document.querySelector('#feint'); after.style.setProperty('--cdOffset', '0');
      try { const a = document.getAnimations().find(x => x.animationName === 'feinteCd'); if (a) a.currentTime = Math.max(0, total - left); } catch (e) { }
    } else if (left === 0 && cd.classList.contains('cooldown')) cd.classList.remove('cooldown');
    // phase de vote
    if (v.phase === 'vote') showVote(v); else if ($('vote').style.display === 'flex' && !$('vr') || (v.phase !== 'vote' && $('vote').style.display === 'flex' && !MP.voteClosing)) hideVote();
    // message du tour
    const key = v.round + ':' + v.tc + ':' + v.cur + ':' + v.phase;
    if (v.phase === 'turn' && key !== turnKey) {
      turnKey = key; const cur = G.P[G.cur];
      msg(cur.me ? (v.four ? '🎉 Tu as un carré ! TAPE ! 🖐️' : 'À toi ! Touche une carte, puis touche-la encore pour la donner à ' + G.P[(G.cur + 1) % G.n].nm + ' 👇') : cur.nm + ' choisit une carte…');
    }
    // bip quand on a un carré
    const want = v.four && ['turn', 'wait', 'tapw'].includes(v.phase);
    if (want && !beepT) { sBip(); beepT = setInterval(() => { if (!(MP.view && MP.view.four && ['turn', 'wait', 'tapw'].includes(MP.view.phase))) { clearInterval(beepT); beepT = null; return; } sBip(); vib(60); }, 950); }
    if (!want && beepT) { clearInterval(beepT); beepT = null; }
    ringLoop();
  }
  function ringLoop() {   // l'anneau vert du joueur dont c'est le tour, calé sur l'horloge du serveur
    if (ringRaf) return;
    const tick1 = () => {
      ringRaf = null; const v = MP.view; if (!MP.on || !v || !G) return;
      if (v.phase === 'turn' && v.T) {
        const fr = Math.max(0, Math.min(1, (v.deadline - now()) / v.T.turn)); setRing(G.cur, fr, fr <= .3);
      } else clearRing();
      ringRaf = requestAnimationFrame(tick1);
    };
    ringRaf = requestAnimationFrame(tick1);
  }
  function showVote(v) {
    const T = v.T || { vote: 5000 }; let mine = MP.myVote || 0;
    if (!$('vr') || $('vote').style.display !== 'flex') {
      MP.myVote = 0; MP.voteClosing = false;
      $('vote').innerHTML = '<h2>Combien de manches ?</h2><div id="vt">5</div><div class="vb">' + [2, 3, 4, 5, 6].map(k => '<button id="vb' + k + '" onclick="MP.vote(' + k + ')"><b>' + k + '</b></button>').join('') + '</div><p id="vr">Vote en 5 secondes</p>';
      $('vote').style.display = 'flex';
    }
    clearInterval(voteT);
    voteT = setInterval(() => { const s = Math.max(0, Math.ceil((v.deadline - now()) / 1000 * (5000 / T.vote))); if ($('vt')) $('vt').textContent = s; }, 150);
  }
  function hideVote() { clearInterval(voteT); $('vote').style.display = 'none'; MP.voteClosing = false; }
  MP.vote = function (k) { MP.myVote = k; send({ t: 'a', a: { t: 'vote', k } }); sCard(); [2, 3, 4, 5, 6].forEach(x => { const b = $('vb' + x); if (b) b.className = x === k ? 'on' : ''; }); };

  // ---------- événements du serveur : les animations
  function onEvents(list) {
    const hasEnd = list.some(e => e.e === 'callEnd'), delay = hasEnd ? 1200 : 0; let k = 0;
    list.forEach(e => {
      switch (e.e) {
        case 'rounds': { const r = $('vr'); if (r) { MP.voteClosing = true; r.textContent = (e.tie ? 'Égalité, tirage au sort : ' : '') + e.rounds + ' manches !'; setTimeout(hideVote, 1500); } break; }
        case 'round': startDeal(e); break;
        case 'give': {
          const a = G.P[L(e.from)], b = G.P[L(e.to)]; if (!a || !b) break;
          sCard(); fly(a.me ? $('hand') : $('fan' + a.i), b.me ? $('hand') : $('fan' + b.i), { hide: 1 });
          msg(a.me ? 'Tu donnes une carte à ' + b.nm : a.nm + ' donne une carte à ' + (b.me ? 'toi' + (e.card ? ' : ' + R[e.card.r] + S[e.card.s] : '') : b.nm)); break;
        }
        case 'call': callUi(e); break;
        case 'follow': { const p = G.P[L(e.i)], fl = $('fl'); if (p && fl) fl.insertAdjacentHTML('beforeend', '<div class="hd mini">🖐️<b>' + nm(p) + '</b></div>'); sCard(); break; }
        case 'draw': { const kk = k++; setTimeout(() => drawAnim(e), delay + kk * 350); break; }
        case 'flush': { const p = G.P[L(e.p)]; if (p) setTimeout(() => { chasse(p, e.n); }, delay); break; }
        case 'bonus': bonusAnim(e); break;
        case 'callEnd': callEndUi(e, list); break;
      }
    });
  }
  function callUi(e) {
    const p = G.P[L(e.i)], T = (MP.view && MP.view.T) || { call: 3000 }, f = T.call / 3000;
    callTimers.forEach(clearTimeout); callTimers = [];
    clearRing();
    $('stage').innerHTML = '<div id="cd" onclick="tapBtn()">3</div><div class="hd main" id="hm" onclick="tapBtn()">🖐️<b>' + nm(p) + '</b></div><div id="fl"></div><div id="bn"></div>';
    msg('🖐️ ' + (p.me ? 'Tu lèves' : p.nm + ' lève') + ' la main… ' + (p.me ? 'Les autres suivront-ils ?' : 'Tu le suis ?'));
    sTick(0); callTimers.push(setTimeout(() => tick(2), 1000 * f), setTimeout(() => tick(1), 2000 * f));
  }
  function callEndUi(e, list) {
    callTimers.forEach(clearTimeout); callTimers = [];
    const hm = $('hm'), cdEl = $('cd'), bn = $('bn'); if (!cdEl) return;
    if (hm) { hm.classList.remove('main'); hm.classList.add(e.real ? 'slam' : 'bye'); }
    document.querySelectorAll('#fl .hd').forEach(x => x.classList.add('slam'));
    const id = e.real ? 'taped' : 'feinted', src = e.real ? '20053.mp4' : '20054.mp4';
    cdEl.innerHTML = '<video id="' + id + '" src="' + src + '" autoplay muted playsinline preload="auto" style="width:min(320px,82vw);height:auto;border-radius:14px;background-color:#07301a;border:4px solid var(--gold);box-shadow:0 4px 15px #000"></video>';
    const video = $(id); if (video) { video.playbackRate = 1.5; video.play().catch(() => { }); const skip = () => { try { if (video.currentTime < .8) video.currentTime = .8; } catch (x) { } }; if (video.readyState >= 1) skip(); else video.addEventListener('loadedmetadata', skip, { once: true }); }
    if (bn) bn.textContent = e.real ? 'VRAIE TAPE !' : 'FEINTE !';
    if (e.real) { sSlap(); document.body.classList.add('shake'); setTimeout(() => document.body.classList.remove('shake'), 350); } else { sWhoosh(); setTimeout(sLaugh, 450); }
    const caller = G.P[L(e.caller)], nFol = (MP.view && MP.view.call) ? MP.view.call.fol.length : 0;
    setTimeout(sSlap, 160);
    const draws = list.filter(x => x.e === 'draw');
    msg((e.real ? '🖐️ ' + (caller.me ? 'Tu as tapé' : caller.nm + ' a tapé') + ' en premier ! ' : (e.losers.length === 1 && e.losers[0] === e.caller ? "Personne n'a suivi ! " : 'Feinte réussie ! ')) + draws.map(d => drawText(d)).join(' · '));
    if (e.real && caller.me) { const amount = (G.round >= 6 ? 100 : 10 * G.round); setTimeout(() => gain(amount, amount, 'Manche ' + G.round + ' gagnée'), 1300); }
    else if (!e.real && caller.me && !(e.losers.length === 1 && e.losers[0] === e.caller)) setTimeout(() => gain(5, 2, 'Feinte réussie'), 1300);
    setTimeout(() => { if (MP.on && !(MP.view && MP.view.call)) $('stage').innerHTML = ''; }, 2900);
  }
  function drawText(e) {
    const p = G.P[L(e.p)]; if (!p) return '';
    if (e.none) return nm(p) + ' : tas vide';
    if (e.seven) return (p.me ? 'Tu pioches' : p.nm + ' pioche') + ' un 7 🚽 : ' + (e.blocked ? 'toilettes bouchées, rien n\'est évacué' : e.flush > 0 ? 'chasse d\'eau, ' + e.flush + ' kilo' + (e.flush > 1 ? 's' : '') + ' évacué' + (e.flush > 1 ? 's' : '') : 'aucun kilo à évacuer');
    return (p.me ? 'Tu pioches' : p.nm + ' pioche') + ' → +' + e.kilo + ' kg';
  }
  function drawAnim(e) {
    if (!MP.on || !G) return; const p = G.P[L(e.p)]; if (!p) return;
    if (e.none) return;
    fly($('tas'), p.me ? $('myav') : $('op' + p.i), e.kilo ? { r: e.kilo === 100 ? 0 : e.kilo - 1, s: 4, kid: e.id } : { r: 6, s: 0 });
    setTimeout(() => {
      if (e.seven) { if (e.flush > 0) chasse(p, e.flush); else if (e.blocked) sBah(); else sLevel(); }
      else { sBah(); sPlop(); if (p.me) vib(120); }
    }, 650);
    if (e.why === 'mouches') toast('🪰 Les mouches : ' + (p.me ? 'tu pioches' : p.nm + ' pioche') + ' une carte', 2200);
  }
  function bonusAnim(e) {
    const a = G.P[L(e.from)], b = G.P[L(e.to)]; if (!a || !b || !window.KDM) return;
    const map = {
      papier: ['toilettes_bouchees.mp4', KDM.tpCaption(a, b)], mouche: ['mouches.mp4', KDM.fliesCaption(a, b)],
      ventouse: ['ventouse.mp4', '🪠 ' + (a.me ? 'Tu débouches tes toilettes' : a.nm + ' débouche ses toilettes') + ' !'],
      insecticide: ['insecticide.mp4', '🧴 ' + (a.me ? 'Tu supprimes les mouches' : a.nm + ' supprime les mouches') + ' !']
    }[e.id];
    if (map) { sWhoosh(); KDM.fxAnim(() => { }, map[0], map[1]); }
  }

  // ---------- fin de partie
  function mpOver(v) {
    if (overDone) return; overDone = true;
    clearInterval(beepT); beepT = null; clearRing();
    const rk = v.over.ranking, me = rk.find(x => x.i === v.you), mn = rk[0].kg, mx = rk[rk.length - 1].kg;
    const win = me.rank === 1, lose = me.kg === mx && mx > mn, reward = rewardFor(v.n, me.rank);
    const pos = (me.rank === 1 ? '1er' : me.rank + 'e') + (rk.some(x => x !== me && x.rank === me.rank) ? ' ex æquo' : '');
    PF.games++; if (win) { PF.wins++; PF.streak++; PF.best = Math.max(PF.best, PF.streak); } else PF.streak = 0; if (lose) PF.losses++;
    const back = {}; v.bn.forEach(id => { back[id] = (back[id] || 0) + 1; }); if (v.chasse) back.chasse = (back.chasse || 0) + v.chasse;   // bonus non utilisés : retour dans le sac
    let nb = 0; Object.keys(back).forEach(id => { PF.bag[id] = (PF.bag[id] || 0) + back[id]; nb += back[id]; });
    Store.save(PF); pfRender(); lose ? sLose() : sWin();
    if (nb) setTimeout(() => toast('👝 Bonus non utilisé : retourné dans ton sac', 3000), 2400);
    const title = win ? (pos.indexOf('ex') > -1 ? '🏆 Tu as gagné ex æquo !' : '🏆 Tu as gagné !') : lose ? '💩 Tu es le kilo de merde !' : 'Tu échappes au kilo de merde !';
    const rows = rk.map(x => {
      const icon = x.rank === 1 ? '🏆' : x.kg === mx && mx > mn ? '💩' : '', p2 = (x.rank === 1 ? '1er' : x.rank + 'e') + (rk.some(y => y !== x && y.rank === x.rank) ? ' ex æquo' : '');
      return '<div class="sr final-player' + (x.i === v.you ? ' me' : '') + '"><span class="final-name">' + (icon ? icon + ' ' : '') + p2 + ' · ' + (x.i === v.you ? 'Toi' : String(x.name).replace(/</g, '')) + '</span><b class="final-kilos">' + x.kg + ' kg</b><span class="final-wins">' + x.wins + ' manche' + (x.wins > 1 ? 's' : '') + '</span></div>';
    }).join('');
    $('over').innerHTML = '<div class="fin"><img class="fin-art" src="' + (lose ? 'fin_perdu.jpg' : 'fin_gagne.jpg') + '" alt="Résultat de la partie"><div class="fr"><h2>' + title + '</h2>' +
      '<div class="final-head"><span class="final-name">Classement</span><span>Kilos</span><span>Gagnées</span></div>' + rows +
      '<p class="final-note">Moins de kilos = meilleur classement. À égalité, les manches gagnées départagent.</p>' +
      '<div class="sr final-reward"><span>🏆 Classement : ' + pos + '</span><b>+' + reward[0] + ' XP · +' + reward[1] + ' <img class="pc" src="piece.png" alt="or"></b></div>' +
      '<div class="row2"><button class="sec" onclick="MP.again()">' + (MP.room && MP.room.pub ? '🌍 Nouvelle partie' : 'Rejouer') + '</button><button class="sec" onclick="MP.leave()">Accueil</button></div></div></div>';
    $('over').style.display = 'flex'; render();
    setTimeout(() => gain(reward[0], reward[1], 'Classement : ' + pos), 900);
  }

  // ---------- actions du joueur (envoyées au serveur)
  MP.bonus = function (id, localTarget) {
    const t = localTarget == null ? undefined : (G.P[localTarget] || {}).srv;
    send({ t: 'a', a: { t: 'bonus', id, target: t } }); if (G) { G.tpSel = false; G.tgt = null; }
  };
  const _give1 = give1; give1 = function (i, k) {
    if (!MP.on) return _give1(i, k);
    const c = G.P[0].h[k]; if (!c || G.phase !== 'turn' || G.cur !== 0) return;
    send({ t: 'a', a: { t: 'give', i: c.sid } }); G.sel = null; selSid = null; vib(25);
  };
  const _selCard = selCard; selCard = function (k) { _selCard(k); if (MP.on && G) selSid = G.sel ? G.sel.sid : null; };
  const _tap = tapBtn; tapBtn = function () {
    if (!MP.on) return _tap(); if (!G) return; au();
    const me = G.P[0], c = G.call;
    if (G.phase === 'call') { if (c && c.i !== 0 && !c.fol.some(f => f.p === me)) { send({ t: 'a', a: { t: 'follow' } }); sCard(); } return; }
    if (OKP.includes(G.phase) && four(me)) send({ t: 'a', a: { t: 'tap' } });
  };
  const _feint = feintBtn; feintBtn = function () {
    if (!MP.on) return _feint(); if (!G || !OKP.includes(G.phase) || performance.now() < (G.P[0].fcEnd || 0)) return; au();
    send({ t: 'a', a: { t: 'feint' } });
  };
  const _flush = flush; flush = function (p) { if (MP.on && p && p.me) { send({ t: 'a', a: { t: 'flush' } }); return true; } return _flush(p); };
  const _st = startTimer; startTimer = function () { if (MP.on) return; return _st(); };   // le chrono du tour vient du serveur
  const _ask = askQuit, qvText = $('qv') ? $('qv').querySelector('p').textContent : '';
  askQuit = function () {
    if (!MP.on) { if ($('qv')) $('qv').querySelector('p').textContent = qvText; return _ask(); }
    $('qv').querySelector('p').textContent = 'Un robot prendra ta place. Tu pourras revenir tant que la partie dure.'; $('qv').style.display = 'flex';
  };
  const _quit = quitGame; quitGame = function () { if (!MP.on) return _quit(); $('qv').style.display = 'none'; MP.leave(); };

  // ---------- sortie
  function cleanup() {
    MP.on = false; MP.inGame = false; G = null; clearInterval(dealTimer); clearInterval(beepT); beepT = null; clearInterval(voteT); callTimers.forEach(clearTimeout);
    if (ringRaf) { cancelAnimationFrame(ringRaf); ringRaf = null; }
    $('stage').innerHTML = ''; $('vote').style.display = 'none'; $('over').style.display = 'none'; $('feint').classList.remove('cooldown');
    const f = $('fx'); if (f) f.remove();
  }
  MP.leave = function () {
    send({ t: 'leave' }); cleanup(); MP.room = null; MP.state = 'menu'; dealT0 = 0;
    document.body.classList.remove('shake'); showHome();
  };
  MP.drop = function () { if (ws) ws.close(); };   // coupe la connexion (pour tester la reconnexion)
  MP.again = function () { const pub = MP.room && MP.room.pub; send({ t: 'leave' }); cleanup(); MP.room = null; MP.state = 'menu'; dealT0 = 0; MP.open(); if (pub) setTimeout(() => send({ t: 'quick' }), 150); };
})();
