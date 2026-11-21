'use strict';
/* Joue des centaines de parties entre robots avec une horloge simulée et vérifie les invariants du moteur. */
const E = require('./engine'), { createBot } = require('./bot');
const N = +process.argv[2] || 300, seed0 = +process.argv[3] || 1;
const stats = { games: 0, rounds: 0, real: 0, feint: 0, flush: 0, blocked: 0, bonus: {}, rejected: {}, ticks: 0, maxTicks: 0, byN: {} };
function randomBonuses(rng) {
  const out = [], ids = ['papier', 'mouche', 'chasse', 'ventouse', 'insecticide'];
  for (let i = 0; i < 3; i++) if (rng() < .75) out.push(ids[Math.floor(rng() * ids.length)]);
  return out;
}
function check(G, tag) {
  const inKilos = G.players.reduce((s, p) => s + p.k.length, 0);
  if (G.tas.length + inKilos !== G.total) throw new Error(tag + ' : cartes du tas perdues ou dupliquées (' + (G.tas.length + inKilos) + ' au lieu de ' + G.total + ')');
  const ids = [...G.tas, ...G.players.flatMap(p => p.k)].filter(c => c.k === 'kilo').map(c => c.id);
  if (new Set(ids).size !== ids.length) throw new Error(tag + ' : carte kilo en double');
  if (G.round >= 1) {
    const inHands = G.players.reduce((s, p) => s + p.h.length, 0);
    if (inHands !== 5 * G.n) throw new Error(tag + ' : cartes en main ' + inHands + ' au lieu de ' + 5 * G.n);
    G.players.forEach(p => { if (p.h.length < 4 || p.h.length > 6) throw new Error(tag + ' : main de taille ' + p.h.length); });
    const all = G.players.flatMap(p => p.h).map(c => c.r + '/' + c.s);
    if (new Set(all).size !== all.length) throw new Error(tag + ' : carte de jeu en double');
  }
  if (!['lobby', 'vote', 'deal', 'turn', 'wait', 'tapw', 'call', 'between', 'over'].includes(G.phase)) throw new Error(tag + ' : phase inconnue ' + G.phase);
}
function record(ev) {
  ev.forEach(e => {
    if (e.e === 'call') e.real ? stats.real++ : stats.feint++;
    if (e.e === 'draw' && e.seven) { if (e.blocked) stats.blocked++; else if (e.flush > 0) stats.flush++; }
    if (e.e === 'flush') stats.flush++;
    if (e.e === 'bonus') stats.bonus[e.id] = (stats.bonus[e.id] || 0) + 1;
  });
}
function playGame(seed) {
  const rng = E.rngFrom(seed), n = 3 + Math.floor(rng() * 4);
  const players = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'J' + i, bot: true, bonus: randomBonuses(rng) }));
  const G = E.createGame(players, { rng }), bots = players.map(() => createBot(rng));
  let now = 0, ticks = 0; record(E.start(G, now));
  while (G.phase !== 'over') {
    now += 100; ticks++;
    record(E.tick(G, now)); check(G, 'graine ' + seed + ' tick');
    for (const p of G.players) {
      const a = bots[p.i].step(E.view(G, p.id, now), now);
      if (a) { const r = E.act(G, p.id, a, now); if (!r.ok) stats.rejected[r.err] = (stats.rejected[r.err] || 0) + 1; else record(r.ev); check(G, 'graine ' + seed + ' action ' + a.t); }
    }
    if (ticks > 3e5) throw new Error('graine ' + seed + ' : partie sans fin (phase ' + G.phase + ', manche ' + G.round + '/' + G.rounds + ')');
  }
  const rk = G.over.ranking;
  if (rk.length !== n || rk[0].rank !== 1) throw new Error('classement invalide');
  for (let i = 1; i < rk.length; i++) if (rk[i].kg < rk[i - 1].kg) throw new Error('classement mal trié');
  stats.games++; stats.rounds += G.rounds; stats.ticks += ticks; stats.maxTicks = Math.max(stats.maxTicks, ticks); stats.byN[n] = (stats.byN[n] || 0) + 1;
  return G;
}
const t0 = Date.now();
for (let g = 0; g < N; g++) playGame(seed0 + g);
const mins = (stats.ticks / stats.games * 100 / 60000).toFixed(1);
console.log('PARTIES :', stats.games, '| par nombre de joueurs :', JSON.stringify(stats.byN));
console.log('manches par partie :', (stats.rounds / stats.games).toFixed(1), '| durée moyenne simulée :', mins, 'min | plus longue :', (stats.maxTicks * 100 / 60000).toFixed(1), 'min');
console.log('vraies tapes :', stats.real, '| feintes :', stats.feint, '| chasses d\'eau :', stats.flush, '| 7 bloqués par le papier :', stats.blocked);
console.log('bonus utilisés :', JSON.stringify(stats.bonus));
console.log('actions refusées par le moteur :', JSON.stringify(stats.rejected));
console.log('temps de calcul :', ((Date.now() - t0) / 1000).toFixed(1), 's pour', N, 'parties');
