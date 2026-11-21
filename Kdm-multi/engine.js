'use strict';
/* Kilo de merde - moteur de règles (sans affichage, sans dépendance).
   Le serveur décide de tout : les joueurs envoient des actions, le moteur les vérifie.
   Le temps est passé en paramètre (now, en ms) : on peut donc simuler des milliers de parties sans attendre. */

const KILO = [[2, 4], [3, 6], [4, 6], [5, 6], [6, 6], [8, 6], [9, 6], [10, 6], [11, 3], [12, 3], [13, 3], [100, 4]]; // [poids, exemplaires]
const SEVENS_PER_SUIT = 3;
const BONUS_IDS = ['papier', 'mouche', 'ventouse', 'insecticide'];
const DEFAULT_T = { vote: 5000, deal: 2200, wait: 800, tapw: 3000, turn: 10000, call: 3000, between: 3500, feint: 60000 };
const OKP = ['turn', 'wait', 'tapw'];   // phases où l'on peut taper ou feinter

function rngFrom(seed) {                // générateur reproductible (pour rejouer un bug)
  let a = seed >>> 0;
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const shuf = (a, rng) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const ranksFor = n => [12, 11, 10, 1, 2, 3, 4, 5].slice(0, Math.ceil(5 * n / 4));   // R, D, V, 2, puis 3, 4-5, 6 selon le nombre de joueurs
const kg = p => p.k.reduce((s, c) => s + c.v, 0);

function four(h) {
  if (h.length < 4) return false;
  const a = {}, b = {};
  h.forEach(c => { a[c.r] = (a[c.r] || 0) + 1; b[c.s] = (b[c.s] || 0) + 1; });
  return Math.max(...Object.values(a), ...Object.values(b)) >= 4;
}

function createGame(players, opts = {}) {
  const rng = opts.rng || Math.random, T = Object.assign({}, DEFAULT_T, opts.T || {}), n = players.length;
  if (n < 3 || n > 6) throw new Error('3 à 6 joueurs');
  const tas = [];
  for (let s = 0; s < 4; s++) for (let j = 0; j < SEVENS_PER_SUIT; j++) tas.push({ k: '7', s });
  KILO.forEach(([v, c]) => { for (let i = 1; i <= c; i++) tas.push({ k: 'kilo', v, id: 'kilo_' + v + '_' + i }); });
  shuf(tas, rng);
  const G = {
    n, rng, T, ranks: ranksFor(n), tas, total: tas.length, phase: 'lobby', deadline: 0, votes: {}, rounds: 0, round: 0, cur: 0, tc: 0,
    call: null, next: 'turn', over: null, ver: 0,
    players: players.map((p, i) => ({
      id: p.id, name: p.name, av: p.av | 0, lvl: p.lvl | 0 || 1, i, h: [], k: [], chasse: 0, bn: [], tp: null, fl: null, flk: '', roundWins: 0, fcEnd: 0, auto: !!p.bot, bot: !!p.bot
    }))
  };
  players.forEach((p, i) => {   // bonus choisis au départ (3 emplacements maximum), comme dans le jeu solo
    const me = G.players[i];
    (p.bonus || []).slice(0, 3).forEach(id => { if (id === 'chasse') me.chasse++; else if (BONUS_IDS.includes(id)) me.bn.push(id); });
  });
  return G;
}

function start(G, now) { G.phase = 'vote'; G.votes = {}; G.deadline = now + G.T.vote; G.ver++; return [{ e: 'vote' }]; }

// ---------- étapes de la partie
function endVote(G, now, ev) {
  const c = {}; Object.values(G.votes).forEach(k => { c[k] = (c[k] || 0) + 1; });
  const mx = Math.max(0, ...Object.values(c));
  const top = mx ? Object.keys(c).filter(k => c[k] === mx).map(Number) : [2, 3, 4, 5, 6];
  G.rounds = top[Math.floor(G.rng() * top.length)];
  ev.push({ e: 'rounds', rounds: G.rounds, tie: top.length > 1 });
  startRound(G, now, ev);
}
function startRound(G, now, ev) {
  G.round++;
  G.players.forEach(p => { p.tp = null; p.fl = null; p.h = []; });
  const deck = []; G.ranks.forEach(r => { for (let s = 0; s < 4; s++) deck.push({ r, s }); });
  shuf(deck, G.rng);
  const need = 5 * G.n, qi = deck.findIndex(c => c.r === 11 && c.s === 1);   // la dame de coeur doit être distribuée : elle commence
  if (qi >= need) { const k = Math.floor(G.rng() * need);[deck[qi], deck[k]] = [deck[k], deck[qi]]; }
  G.players.forEach(p => { p.h = deck.splice(0, 5); });
  G.cur = G.players.findIndex(p => p.h.some(c => c.r === 11 && c.s === 1)); if (G.cur < 0) G.cur = 0;
  G.tc = 0; G.phase = 'deal'; G.deadline = now + G.T.deal;
  ev.push({ e: 'round', round: G.round, rounds: G.rounds, starter: G.cur });
}
function tapWindow(G, now, ev, next) {   // fenêtre où ceux qui ont un carré peuvent taper
  G.next = next;
  if (G.players.some(p => four(p.h))) { G.phase = 'tapw'; G.deadline = now + G.T.tapw; }
  else proceed(G, now, ev, next);
}
function proceed(G, now, ev, next) {
  if (next === 'turn') beginTurn(G, now, ev);
  else { G.cur = (G.cur + 1) % G.n; beginTurn(G, now, ev); }
}
function beginTurn(G, now, ev) {
  G.phase = 'turn'; G.deadline = now + G.T.turn;
  const p = G.players[G.cur], key = G.round + ':' + G.tc + ':' + G.cur;
  if (p.fl && p.flk !== key) { p.flk = key; drawFor(G, p, ev, 'mouches'); }   // les mouches : une pioche au début de chaque tour
  ev.push({ e: 'turn', cur: G.cur });
}
function give1(G, i, idx, now, ev) {
  const g = G.players[i], t = G.players[(i + 1) % G.n], c = g.h.splice(idx, 1)[0];
  t.h.push(c); G.tc++;
  ev.push({ e: 'give', from: i, to: t.i, card: c });
  G.phase = 'wait'; G.next = 'adv'; G.deadline = now + G.T.wait;
}
function startCall(G, i, real, now, ev) {
  G.call = { i, real, t0: now, fol: [], from: G.phase };
  G.phase = 'call'; G.deadline = now + G.T.call;
  ev.push({ e: 'call', i, real });
}
function drawFor(G, p, ev, why) {
  const c = G.tas.shift();
  if (!c) { ev.push({ e: 'draw', p: p.i, none: 1, why }); return; }
  if (c.k === '7') {
    if (p.tp) { G.tas.push(c); ev.push({ e: 'draw', p: p.i, seven: 1, blocked: 1, why }); }   // toilettes bouchées : le 7 repart sous le tas
    else { const n = p.k.length; G.tas.push(c); G.tas.push(...p.k); p.k = []; ev.push({ e: 'draw', p: p.i, seven: 1, flush: n, why }); }   // chasse d'eau immédiate
  } else { p.k.push(c); ev.push({ e: 'draw', p: p.i, kilo: c.v, id: c.id, why }); }
}
function resolveCall(G, now, ev) {
  const c = G.call; G.call = null;
  const cl = G.players[c.i];
  let losers;
  if (c.real) {
    cl.roundWins++;
    losers = G.players.filter(p => p !== cl && !c.fol.some(f => f.i === p.i));
    if (!losers.length) { const last = c.fol.slice().sort((a, b) => b.t - a.t)[0]; losers = [G.players[last.i]]; }   // tout le monde a suivi : le dernier pioche
  } else losers = c.fol.length ? c.fol.map(f => G.players[f.i]) : [cl];   // feinte : ceux qui suivent piochent, sinon c'est le tricheur
  losers.forEach(p => drawFor(G, p, ev, c.real ? 'tape' : 'feinte'));
  ev.push({ e: 'callEnd', real: c.real, caller: c.i, losers: losers.map(p => p.i) });
  if (c.real) { G.phase = 'between'; G.deadline = now + G.T.between; }
  else if (c.from === 'turn') beginTurn(G, now, ev);
  else proceed(G, now, ev, G.next || 'adv');
}
function nextRoundOrFinish(G, now, ev) {
  if (G.round < G.rounds) startRound(G, now, ev); else finish(G, ev);
}
function ranking(G) {
  const t = G.players.map(p => ({ i: p.i, id: p.id, name: p.name, kg: kg(p), wins: p.roundWins })).sort((a, b) => a.kg - b.kg || b.wins - a.wins);
  t.forEach((x, i) => { x.rank = i && x.kg === t[i - 1].kg && x.wins === t[i - 1].wins ? t[i - 1].rank : i + 1; });
  return t;
}
function finish(G, ev) {
  G.phase = 'over'; G.deadline = 0; G.over = { ranking: ranking(G) };
  ev.push({ e: 'over', ranking: G.over.ranking });
}

// ---------- avancement du temps
function tick(G, now) {
  const ev = []; let guard = 0;
  while (G.phase !== 'over' && G.phase !== 'lobby' && G.deadline && now >= G.deadline && guard++ < 30) {
    const t = G.deadline;
    switch (G.phase) {
      case 'vote': endVote(G, t, ev); break;
      case 'deal': tapWindow(G, t, ev, 'turn'); break;
      case 'turn': give1(G, G.cur, Math.floor(G.rng() * G.players[G.cur].h.length), t, ev); break;   // temps écoulé : carte au hasard
      case 'wait': tapWindow(G, t, ev, 'adv'); break;
      case 'tapw': proceed(G, t, ev, G.next); break;
      case 'call': resolveCall(G, t, ev); break;
      case 'between': nextRoundOrFinish(G, t, ev); break;
    }
  }
  if (ev.length) G.ver++;
  return ev;
}

// ---------- actions des joueurs (toutes vérifiées ici)
const fail = err => ({ ok: false, err, ev: [] });
function act(G, pid, a, now) {
  const p = G.players.find(x => x.id === pid);
  if (!p) return fail('joueur inconnu');
  if (!a || typeof a.t !== 'string') return fail('action invalide');
  const ev = [];
  switch (a.t) {
    case 'vote': {
      if (G.phase !== 'vote') return fail('pas le moment de voter');
      if (!Number.isInteger(a.k) || a.k < 2 || a.k > 6) return fail('vote invalide');
      G.votes[p.i] = a.k; break;
    }
    case 'give': {
      if (G.phase !== 'turn' || G.cur !== p.i) return fail("ce n'est pas ton tour");
      if (!Number.isInteger(a.i) || a.i < 0 || a.i >= p.h.length) return fail('carte invalide');
      give1(G, p.i, a.i, now, ev); break;
    }
    case 'tap': {
      if (!OKP.includes(G.phase)) return fail('impossible de taper maintenant');
      if (!four(p.h)) return fail("tu n'as pas quatre cartes identiques");
      startCall(G, p.i, true, now, ev); break;
    }
    case 'feint': {
      if (!OKP.includes(G.phase)) return fail('impossible de feinter maintenant');
      if (now < p.fcEnd) return fail('feinte pas encore disponible');
      p.fcEnd = now + G.T.feint; startCall(G, p.i, false, now, ev); break;
    }
    case 'follow': {
      if (G.phase !== 'call' || !G.call) return fail('personne ne tape');
      if (G.call.i === p.i) return fail('tu ne peux pas te suivre toi-même');
      if (G.call.fol.some(f => f.i === p.i)) return fail('déjà suivi');
      G.call.fol.push({ i: p.i, t: now }); ev.push({ e: 'follow', i: p.i }); break;
    }
    case 'flush': {   // 7 chasse d'eau bonus gardé en réserve
      if (!OKP.includes(G.phase)) return fail('impossible maintenant');
      if (p.chasse < 1) return fail("tu n'as pas de 7 chasse d'eau bonus");
      if (p.tp) return fail('toilettes bouchées');
      if (!p.k.length) return fail('aucun kilo à évacuer');
      p.chasse--; const n = p.k.length; G.tas.push(...p.k); p.k = []; ev.push({ e: 'flush', p: p.i, n }); break;
    }
    case 'bonus': {
      if (G.phase !== 'turn' || G.cur !== p.i) return fail("un bonus s'utilise pendant ton tour");
      const k = p.bn.indexOf(a.id); if (k < 0) return fail("tu n'as pas ce bonus");
      if (a.id === 'papier' || a.id === 'mouche') {
        const t = G.players[a.target];
        if (!t || t === p) return fail('cible invalide');
        if (a.id === 'papier' ? t.tp : t.fl) return fail('déjà touché');
        if (a.id === 'papier') t.tp = { round: G.round }; else t.fl = { round: G.round };
        ev.push({ e: 'bonus', id: a.id, from: p.i, to: t.i });
      } else if (a.id === 'ventouse') {
        if (!p.tp) return fail('pas de papier toilette à retirer'); p.tp = null; ev.push({ e: 'bonus', id: a.id, from: p.i, to: p.i });
      } else if (a.id === 'insecticide') {
        if (!p.fl) return fail('pas de mouches à supprimer'); p.fl = null; ev.push({ e: 'bonus', id: a.id, from: p.i, to: p.i });
      } else return fail('bonus inconnu');
      p.bn.splice(k, 1); G.deadline = now + G.T.turn; break;   // le chrono du tour repart après un bonus
    }
    default: return fail('action inconnue');
  }
  G.ver++;
  return { ok: true, ev };
}

// ---------- ce que chaque joueur a le droit de voir
function view(G, pid, now) {
  const me = G.players.find(x => x.id === pid);
  return {
    now, T: G.T, phase: G.phase, deadline: G.deadline, round: G.round, rounds: G.rounds, cur: G.cur, n: G.n, tc: G.tc, ver: G.ver,
    you: me ? me.i : -1, tasN: G.tas.length,
    players: G.players.map(p => ({
      i: p.i, name: p.name, av: p.av, lvl: p.lvl, n: p.h.length, kilos: p.k.map(c => c.id), kg: kg(p), wins: p.roundWins,
      tp: !!p.tp, fl: !!p.fl, fcLeft: Math.max(0, p.fcEnd - now), auto: !!p.auto
    })),
    hand: me ? me.h.map(c => ({ r: c.r, s: c.s })) : [], bn: me ? me.bn.slice() : [], chasse: me ? me.chasse : 0,
    four: me ? four(me.h) : false,
    call: G.call ? { i: G.call.i, real: G.call.real, fol: G.call.fol.map(f => f.i) } : null,
    votes: G.phase === 'vote' ? Object.keys(G.votes).length : 0, over: G.over
  };
}
// les événements : la carte donnée n'est visible que par celui qui la reçoit
function eventFor(e, i) {
  if (e.e === 'give' && e.to !== i) { const c = Object.assign({}, e); delete c.card; return c; }
  return e;
}

module.exports = { createGame, start, tick, act, view, eventFor, four, kg, ranksFor, rngFrom, shuf, DEFAULT_T, KILO, OKP, BONUS_IDS, SEVENS_PER_SUIT };
