'use strict';
/* Robot joueur : il ne voit que ce qu'un vrai joueur voit (la "vue"), comme un client réseau.
   Il sert aux tests, à remplir les places vides, et à reprendre la main d'un joueur déconnecté. */
function score(h) {
  const a = {}, b = {};
  h.forEach(c => { a[c.r] = (a[c.r] || 0) + 1; b[c.s] = (b[c.s] || 0) + 1; });
  const va = Object.values(a), vb = Object.values(b);
  return Math.max(...va, ...vb) * 100 + va.reduce((s, v) => s + v * v, 0) + vb.reduce((s, v) => s + v * v, 0);
}
function createBot(rng, opts = {}) {
  const sc = opts.scale || 1;                 // tests accélérés : tous les délais sont divisés
  const gull = .5 + rng() * .4, USE = opts.use == null ? .6 : opts.use;
  const rnd = (a, b) => (a + rng() * (b - a)) / sc;
  let plan = null;
  const memo = { n0: null, used: 0, ou: 0, round: -1, tr: 0, trKey: '' };

  function decide(v) {
    const me = v.players[v.you], has = id => v.bn.includes(id);
    if (memo.n0 === null) memo.n0 = v.bn.filter(b => b === 'papier' || b === 'mouche').length;
    if (v.round !== memo.round) { memo.round = v.round; memo.ou = 0; memo.tr = 0; memo.trKey = ''; }
    if (v.phase === 'vote') return { key: 'vote', delay: rnd(500, 4300), action: { t: 'vote', k: 2 + Math.floor(rng() * 5) } };
    if (v.phase === 'call' && v.call && v.call.i !== v.you && !v.call.fol.includes(v.you))
      return { key: 'call:' + v.round + ':' + v.tc + ':' + v.call.i + ':' + v.call.real, delay: rnd(400, 2700), action: rng() < Math.min(.95, gull + .15) ? { t: 'follow' } : null };
    const okp = v.phase === 'turn' || v.phase === 'wait' || v.phase === 'tapw';
    if (okp && v.four) return { key: 'tap:' + v.round + ':' + v.tc + ':' + v.phase, delay: v.phase === 'turn' && v.cur === v.you ? rnd(300, 1200) : rnd(600, 2000), action: { t: 'tap' } };
    if (v.phase === 'turn' && v.cur === v.you) {
      const base = v.round + ':' + v.tc;
      if (memo.trKey !== base) { memo.trKey = base; memo.tr++; }
      const key = 'turn:' + base + ':' + v.bn.length + ':' + v.chasse, d = { key, delay: rnd(2000, 8000), after: null };
      // 1) se défendre quand on est touché
      if (me.tp && has('ventouse') && rng() < .9) { d.action = { t: 'bonus', id: 'ventouse' }; return d; }
      if (me.fl && has('insecticide') && rng() < .9) { d.action = { t: 'bonus', id: 'insecticide' }; return d; }
      // 2) 7 chasse d'eau en réserve : quand on a pas mal de kilos
      if (v.chasse > 0 && !me.tp && me.kg >= 8 && rng() < .5) { d.action = { t: 'flush' }; return d; }
      // 3) attaquer progressivement : au plus un bonus par manche, pas avant son 2e tour, réparti sur toutes les manches
      const allowed = Math.ceil((memo.n0 || 0) * v.round / (v.rounds || 1));
      if (memo.ou < 1 && memo.used < allowed && memo.tr >= 2 && rng() < USE) {
        const others = v.players.filter(p => p.i !== v.you);
        if (has('papier')) {
          const c = others.filter(p => !p.tp && p.kg >= 3).sort((x, y) => y.kg - x.kg || rng() - .5);
          if (c.length) { d.action = { t: 'bonus', id: 'papier', target: c[0].i }; d.after = () => { memo.ou = 1; memo.used++; }; return d; }
        }
        if (has('mouche')) {
          const c = others.filter(p => !p.fl).sort((x, y) => x.kg - y.kg || rng() - .5);
          if (c.length) { d.action = { t: 'bonus', id: 'mouche', target: c[0].i }; d.after = () => { memo.ou = 1; memo.used++; }; return d; }
        }
      }
      // 4) donner une carte : celle qui garde la meilleure main (parfois au hasard)
      let best = -1, idx = [];
      v.hand.forEach((c, k) => { const s = score(v.hand.filter((_, j) => j !== k)); if (s > best) { best = s; idx = [k]; } else if (s === best) idx.push(k); });
      if (rng() < Math.min(.7, .15 + v.tc * .01)) idx = v.hand.map((_, k) => k);
      d.action = { t: 'give', i: idx[Math.floor(rng() * idx.length)] };
      return d;
    }
    // feinte : de temps en temps, juste après qu'une carte a été donnée
    if (v.phase === 'wait' && me.fcLeft === 0)
      return { key: 'feint:' + v.round + ':' + v.tc, delay: rnd(100, 600), action: rng() < .1 ? { t: 'feint' } : null };
    return null;
  }
  return {
    step(v, now) {
      if (v.you < 0 || v.phase === 'over' || v.phase === 'lobby') return null;
      const w = decide(v);
      if (!w) { plan = null; return null; }
      if (!plan || plan.key !== w.key) plan = { key: w.key, at: now + w.delay, action: w.action, after: w.after, done: false };
      if (!plan.done && now >= plan.at) { plan.done = true; if (plan.action && plan.after) plan.after(); return plan.action; }
      return null;
    }
  };
}
module.exports = { createBot, score };
