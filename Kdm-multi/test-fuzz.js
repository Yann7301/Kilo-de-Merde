'use strict';
/* Test de robustesse : en plus des robots, des joueurs "tricheurs" envoient des actions absurdes ou interdites à tout moment.
   Le moteur doit les refuser sans planter, et la partie doit rester cohérente. */
const E = require('./engine'), { createBot } = require('./bot');
const N = +process.argv[2] || 200;
const junk = [undefined, null, 0, 1, -1, 99, 1.5, NaN, '', 'x', [], {}, true, 'give', 'tap', { t: 5 }];
const types = ['vote', 'give', 'tap', 'follow', 'feint', 'bonus', 'flush', 'nimporte', 'tap ', '', 'GIVE', '__proto__', 'constructor'];
const ids = ['papier', 'mouche', 'ventouse', 'insecticide', 'chasse', 'x', null, 3, '__proto__'];
let accepted = {}, refused = 0, sent = 0;
function rndAct(rng, G) {
  const pick = a => a[Math.floor(rng() * a.length)];
  const a = { t: rng() < .85 ? pick(types) : pick(junk) };
  if (rng() < .8) a.i = rng() < .5 ? Math.floor(rng() * 8) - 1 : pick(junk);
  if (rng() < .5) a.k = rng() < .5 ? 2 + Math.floor(rng() * 6) : pick(junk);
  if (rng() < .6) a.id = pick(ids);
  if (rng() < .6) a.target = rng() < .6 ? Math.floor(rng() * (G.n + 2)) - 1 : pick(junk);
  return rng() < .05 ? pick(junk) : a;
}
function check(G, tag) {
  const inK = G.players.reduce((s, p) => s + p.k.length, 0);
  if (G.tas.length + inK !== G.total) throw new Error(tag + ' : cartes du tas incohérentes');
  if (G.round >= 1 && G.players.reduce((s, p) => s + p.h.length, 0) !== 5 * G.n) throw new Error(tag + ' : cartes en main incohérentes');
  G.players.forEach(p => { if (p.tp && typeof p.tp !== 'object') throw new Error('tp corrompu'); });
}
for (let g = 0; g < N; g++) {
  const seed = 5000 + g, rng = E.rngFrom(seed), n = 3 + Math.floor(rng() * 4);
  const players = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'J' + i, bot: true, bonus: ['papier', 'mouche', 'ventouse', 'insecticide', 'chasse'].filter(() => rng() < .6) }));
  const G = E.createGame(players, { rng }), bots = players.map(() => createBot(rng));
  let now = 0, ticks = 0; E.start(G, now);
  while (G.phase !== 'over') {
    now += 100; ticks++; E.tick(G, now);
    for (const p of G.players) { const a = bots[p.i].step(E.view(G, p.id, now), now); if (a) E.act(G, p.id, a, now); }
    for (let k = 0; k < 3; k++) {            // 3 actions truquées par tick, d'un joueur au hasard (ou d'un inconnu)
      const pid = rng() < .1 ? 'inconnu' : 'p' + Math.floor(rng() * n), a = rndAct(rng, G); sent++;
      let r; try { r = E.act(G, pid, a, now); } catch (e) { throw new Error('graine ' + seed + ' : le moteur a planté sur ' + JSON.stringify(a) + ' : ' + e.message); }
      if (r.ok) accepted[a.t] = (accepted[a.t] || 0) + 1; else refused++;
    }
    check(G, 'graine ' + seed);
    if (ticks > 3e5) throw new Error('graine ' + seed + ' : partie sans fin');
  }
}
console.log('PARTIES :', N, '| actions truquées envoyées :', sent, '| refusées :', refused, '| acceptées (légitimes par hasard) :', JSON.stringify(accepted));
console.log('Aucun plantage, tas et mains toujours cohérents.');
