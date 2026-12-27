const test = require('node:test'), assert = require('node:assert');
const D = require('../engine.js'), F = require('../feed.js');
const { exits, openTrade, sniper, banker, guard, judge } = D._;
const M = D.MIN, cfg = D.PROFILES.post, btc = D.MARKETS[0];
const bar = (o, h, l, c, t = M) => ({ t, o, h, l, c, v: 1 });
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
const run = (seed, days, watch = 1440) => {
  const next = F.madeUp(seed, D.DAY * 20000), d = D.newDesk();
  for (let i = 0; i < days * 1440; i++) { const [t, b] = next(); D.step(d, t, b, i >= watch); }
  return d;
};

test('stop wins when a minute touches both stop and target', () => {
  const p = openTrade(cfg, 1, 100), st = { left: 1, hit: 0, t: 0 };
  const x = exits(p, st, bar(100, 105, 95, 100), cfg, M);
  assert.equal(x.length, 1); assert.equal(x[0].why, 'stop'); near(x[0].price, p.stop * (1 - D.SLIP));
});
test('a gap past the stop fills at the worse opening price', () => {
  const p = openTrade(cfg, 1, 100), x = exits(p, { left: 1, hit: 0, t: 0 }, bar(95, 96, 94, 95), cfg, M);
  near(x[0].price, 95 * (1 - D.SLIP));
});
test('shorts mirror longs and pieces add up to the whole', () => {
  const p = openTrade(cfg, -1, 100), st = { left: 1, hit: 0, t: 0 };
  const x = exits(p, st, bar(100, 100, 90, 91), cfg, M);
  assert.equal(x.length, 3); near(x.reduce((s, y) => s + y.part, 0), 1); near(st.left, 0);
  assert.ok(p.stop > p.entry);
});
test('rule 2: a stop cannot be moved, also after a save and reload', () => {
  'use strict';
  const d = D.newDesk(), plan = openTrade(cfg, 1, 100);
  assert.throws(() => { 'use strict'; plan.stop = 1; });
  d.funds.post.positions.BTC = { plan, size: 1, qty: 1, st: { left: 1, hit: 0, t: 0 }, pnl: 0, last: 100 };
  const back = D.restore(JSON.stringify(d));
  assert.ok(Object.isFrozen(back.funds.post.positions.BTC.plan));
});
test('rule 5: SNIPER refuses unsigned or self-approved tickets', () => {
  const f = D.newDesk().funds.post, t = { m: 'BTC', side: 1, price: 100, size: 100, stop: cfg.stop, by: 'HUNTER', signed: ['GUARD', 'JUDGE'] };
  f.tickets.BTC = { m: 'BTC', side: 1, size: 100, stop: cfg.stop };
  assert.equal(sniper(f, cfg, t, btc, bar(100, 100, 100, 100)).ok, false);
  assert.equal(sniper(f, cfg, { ...t, signed: ['GUARD', 'JUDGE', 'BANKER', 'HUNTER'] }, btc, bar(100, 100, 100, 100)).ok, false);
  assert.equal(sniper(f, cfg, { ...t, signed: ['GUARD', 'JUDGE', 'BANKER'] }, btc, bar(100, 100, 100, 100)).ok, true);
});
test('SNIPER does nothing when the order differs from the BANKER ticket', () => {
  const ok = { m: 'BTC', side: 1, price: 100, size: 100, stop: cfg.stop, by: 'HUNTER', signed: ['GUARD', 'JUDGE', 'BANKER'] };
  for (const change of [{ side: -1 }, { size: 101 }, { stop: 0.01 }, null]) {
    const f = D.newDesk().funds.post;
    if (change) f.tickets.BTC = { m: 'BTC', side: 1, size: 100, stop: cfg.stop };
    const r = sniper(f, cfg, { ...ok, ...change }, btc, bar(100, 100, 100, 100));
    assert.equal(r.ok, false); assert.equal(r.boss, true); assert.equal(f.cash, f.start); assert.deepEqual(f.positions, {});
  }
});
test('score: S = (volume z + buyer share + trend) / 3, mirrored for shorts', () => {
  const h = (dir, b) => Array.from({ length: 300 }, (_, i) => { const c = 100 * (1 + dir * 0.0001 * i); return { t: i * M, o: c, h: c, l: c, c, v: i === 299 ? 99 : 1 + (i % 2), b }; });
  const up = D._.rate(h(1, 0.8)); assert.equal(up.side, 1); near(up.S, (1 + 0.8 + 1) / 3);
  const down = D._.rate(h(-1, 0.2)); assert.equal(down.side, -1); near(down.S, (1 + 0.8 + 1) / 3);
  assert.equal(D._.rate(h(1, null)), null);
});
test('debate mode: nothing trades without a PASS', () => {
  const play = answer => {
    const next = F.madeUp(3, D.DAY * 20000), d = D.newDesk(1000, { debate: true, record: true }); let asked = 0;
    for (let i = 0; i < 8000; i++) { const [t, b] = next(); D.step(d, t, b, i >= 1440);
      for (const f of Object.values(d.funds)) { f.record.HUNTER = f.record.ORACLE = Array(20).fill(0.001); for (const m of Object.keys(f.debating)) { asked++; if (answer !== undefined) D.verdict(d, f.key, m, answer, 'test'); } } }
    return { d, asked, trades: d.funds.careful.counts.trades + d.funds.post.counts.trades };
  };
  const kill = play(false), pass = play(true), silent = play(undefined);
  assert.ok(kill.asked > 0); assert.equal(kill.trades, 0); assert.equal(silent.trades, 0); assert.ok(pass.trades > 0);
  assert.equal(play('PASS').trades, 0);
  for (const f of Object.values(pass.d.funds)) { // the list of fills rebuilds the same cash
    const cash = f.fills.reduce((c, x) => c + (x.side === 'buy' ? -1 : 1) * x.qty * x.price - x.qty * x.price * x.fee, f.start);
    const held = Object.values(f.positions).reduce((c, p) => c + p.plan.side * p.qty * p.st.left * p.plan.entry, 0);
    near(cash + held, f.cash, 1e-6); assert.equal(f.fills.length, f.sent);
  }
});
test('BANKER: rules 1, 3, 4, 6, stops per day, daily limit and off switch', () => {
  const idea = { m: 'BTC', side: 1 }, t = D.DAY * 10 + 600 * M, hour = 60 * M;
  const ask = (change, watched = hour) => { const f = D.newDesk().funds.careful; change(f); return banker(f, D.PROFILES.careful, idea, btc, watched, t); };
  assert.equal(ask(() => {}).ok, true);
  assert.equal(ask(() => {}, hour - M).ok, false);
  assert.equal(ask(f => { f.halted = true; }).ok, false);
  assert.equal(ask(f => { f.pausedUntil = t + 1; }).ok, false);
  assert.equal(ask(f => { f.pending.push({ m: 'BTC', size: 1 }); }).ok, false);
  assert.equal(ask(f => { f.memory.BTC = { day: 10, stops: 2, lossAt: 0 }; }).ok, false);
  assert.equal(ask(f => { f.memory.BTC = { day: 9, stops: 2, lossAt: 0 }; }).ok, true);
  assert.equal(ask(f => { f.memory.BTC = { day: 10, stops: 1, lossAt: t - 10 * M }; }).ok, false);
  assert.equal(ask(f => { f.afterLoss = 50; }).size, 50);
});
test('BANKER sizes a careful stop-out to about 1% of the balance, costs included', () => {
  const f = D.newDesk().funds.careful, c = D.PROFILES.careful;
  const r = banker(f, c, { m: 'BTC', side: 1 }, btc, D.DAY, D.DAY);
  near(r.size * (c.stop + 2 * (btc.fee + D.SLIP)), 10, 0.01);
});
test('GUARD needs evidence and a profit after costs', () => {
  const f = D.newDesk().funds.post, i = { by: 'HUNTER' };
  assert.equal(guard(f, i).ok, false);
  f.record.HUNTER = Array(30).fill(0.001); assert.equal(guard(f, i).ok, true);
  f.record.HUNTER = Array(30).fill(-0.001); assert.equal(guard(f, i).ok, false);
});
test('money adds up: final balance = start + every closed trade + open trades', () => {
  for (const seed of [1, 2, 3, 4]) for (const f of Object.values(run(seed, 6).funds)) {
    const open = Object.values(f.positions).reduce((s, p) => s + p.pnl + D.unrealised(p), 0);
    near(D.equity(f), f.start + f.trades.reduce((s, x) => s + x.pnl, 0) + open, 1e-6);
    assert.equal(f.counts.ideas, f.counts.GUARD + f.counts.JUDGE + f.counts.BANKER + f.counts.SNIPER + f.counts.trades + f.pending.length);
  }
});
test('closing the app and coming back gives exactly the same result', () => {
  const go = split => {
    const next = F.madeUp(7, D.DAY * 20000); let d = D.newDesk();
    for (let i = 0; i < 6000; i++) { const [t, b] = next(); D.step(d, t, b, i >= 1440); if (i % split === 0) d = D.restore(JSON.stringify(d)); }
    return JSON.stringify(d);
  };
  assert.equal(go(1e9), go(777));
});
test('a minute is never counted twice', () => {
  const next = F.madeUp(7, D.DAY * 20000), d = D.newDesk(), [t, b] = next();
  D.step(d, t, b, true); const a = JSON.stringify(d); D.step(d, t, b, true); assert.equal(JSON.stringify(d), a);
});
test('losing sight of a market restarts the 60-minute watch', () => {
  const d = D.newDesk(); D.step(d, M, { BTC: { ...bar(1, 1, 1, 1), b: 0.5 } }, true); assert.equal(d.since.BTC, M); D.step(d, 20 * M, { BTC: { ...bar(1, 1, 1, 1, 20 * M), b: 0.5 } }, true);
  assert.equal(d.since.BTC, 20 * M); assert.equal(d.hist.BTC.length, 1);
});
