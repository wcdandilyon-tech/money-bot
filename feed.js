// Made-up prices for the demo and the tests. Real prices come from pull.py.
(function (root) {
  'use strict';
  const D = root.Desk || require('./engine.js'), MIN = D.MIN;

  // Made-up prices: a random walk with calm and wild spells and no hidden pattern,
  // so a strategy that seems to "win" here is only lucky.
  function madeUp(seed, startT) {
    let s = seed >>> 0;
    const rnd = () => { s = (s + 0x6D2B79F5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    const px = { BTC: 60000, ETH: 1800, SOL: 80, NVDA: 140, TSLA: 400, AAPL: 260, MU: 250, SP500: 7000, GOLD: 3700 };
    const vol = { BTC: 5, ETH: 6, SOL: 7, NVDA: 6, TSLA: 7, AAPL: 4, MU: 7, SP500: 2.5, GOLD: 2.5 }; // per minute, in 0.01%
    const mood = {}, flow = {}; let t = startT;
    return () => {
      const bars = {}, all = gauss();
      for (const m of D.MARKETS) {
        mood[m.id] = 0.985 * (mood[m.id] || 0) + 0.09 * gauss();
        const o = px[m.id], sd = vol[m.id] * 1e-4 * Math.exp(mood[m.id]);
        let c = o, h = o, l = o;
        for (let i = 0; i < 4; i++) { c *= Math.exp(sd / 2 * (0.5 * all + 0.866 * gauss()) - sd * sd / 8); h = Math.max(h, c); l = Math.min(l, c); }
        px[m.id] = c;
        flow[m.id] = 0.97 * (flow[m.id] || 0) + 0.03 * ((c / o - 1) / sd * 0.15 + 0.25 * gauss()); // buying follows price, loosely
        bars[m.id] = { t, o, h, l, c, b: Math.max(0.05, Math.min(0.95, 0.5 + flow[m.id])), v: Math.exp(0.5 * gauss() + mood[m.id]) * (1 + Math.abs(c / o - 1) / sd) };
      }
      const out = [t, bars]; t += MIN;
      return out;
    };
  }

  const api = { madeUp };
  root.Feed = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
