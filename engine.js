// The trading desk. Practice money only: nothing in this file can reach an exchange.
//
//   HUNTER / ORACLE / MINER -> GUARD -> JUDGE -> BANKER -> SNIPER -> SCRIBE
//
// Each agent is a small function with one job. One "no" anywhere kills the idea.
// The same code runs on real prices and on made-up ones, one minute at a time,
// and an agent only ever sees minutes that have already closed.
(function (root) {
  'use strict';
  const MIN = 60000, DAY = 86400000, KEEP = 300;

  // fee = share of the trade paid on each side. Hyperliquid's base rate for crypto is about
  // 0.045%. Stock and gold markets are run by a third party ("xyz") and their rate varies,
  // so this uses the higher standard rate, about 0.09%. Check the real rate before relying on it.
  const MARKETS = [
    { id: 'BTC', coin: 'BTC', scout: 'HUNTER', fee: 0.00045 },
    { id: 'ETH', coin: 'ETH', scout: 'HUNTER', fee: 0.00045 },
    { id: 'SOL', coin: 'SOL', scout: 'HUNTER', fee: 0.00045 },
    { id: 'NVDA', coin: 'xyz:NVDA', scout: 'ORACLE', fee: 0.0009 },
    { id: 'TSLA', coin: 'xyz:TSLA', scout: 'ORACLE', fee: 0.0009 },
    { id: 'AAPL', coin: 'xyz:AAPL', scout: 'ORACLE', fee: 0.0009 },
    { id: 'MU', coin: 'xyz:MU', scout: 'ORACLE', fee: 0.0009 },
    { id: 'SP500', coin: 'xyz:SP500', scout: 'ORACLE', fee: 0.0009 },
    { id: 'GOLD', coin: 'xyz:GOLD', scout: 'MINER', fee: 0.0009 },
  ];
  const SLIP = 0.0002; // each side: the price you get is a little worse than the price you see

  // Two funds trade the same prices side by side.
  const PROFILES = {
    careful: {
      name: 'Careful', stop: 0.01, targets: [0.01, 0.02, 0.03], riskPerTrade: 0.01,
      maxLeverage: 2, maxPositions: 3, dailyLoss: 0.03, maxHold: 1440,
    },
    post: { // "whole balance x 10x leverage", stop -0.3%, take profit in pieces
      name: "The post's", stop: 0.003, targets: [0.005, 0.01, 0.015], riskPerTrade: null,
      maxLeverage: 10, maxPositions: 1, dailyLoss: 0.25, maxHold: 1440,
    },
  };
  const RULES = {
    watchMinutes: 60, stopsPerDay: 2, coolDownMinutes: 30,
    send: 0.70, drop: 0.40, minSample: 20, sample: 100, judgeMargin: 2, minOrder: 10,
  };

  const ROSTER = [
    ['BOSS', 'run the loop and stop the desk when something is wrong', 'place a trade'],
    ['HUNTER', 'rate BTC, ETH and SOL every minute', 'approve my own idea'],
    ['ORACLE', 'rate NVDA, TSLA, AAPL, MU and SP500 every minute', 'approve my own idea'],
    ['MINER', 'rate GOLD every minute', 'approve my own idea'],
    ['GUARD', 'work out E = p × win − (1 − p) × loss', 'pass an idea when E is 0 or less'],
    ['JUDGE', 'try to kill the idea', 'pass an idea I am unsure about'],
    ['BANKER', 'write the ticket: market, side, size, stop', 'add to a losing trade or move a stop'],
    ['SNIPER', 'place the order on a BANKER ticket', 'order without a matching ticket'],
    ['SCRIBE', 'write every idea, kill and trade down', 'change or skip a record'],
  ];

  // ---------- helpers ----------
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const slipped = (price, side) => price * (1 + side * SLIP); // side: +1 buying, -1 selling
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const pct = (x, d = 2) => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(d) + '%';

  function openTrade(cfg, side, price) {
    const entry = slipped(price, side);
    return Object.freeze({
      side, entry, stop: entry * (1 - side * cfg.stop), // rule 2: frozen, so it can never move
      targets: Object.freeze(cfg.targets.map(x => entry * (1 + side * x))),
    });
  }

  // What one minute does to a trade. If the stop and a target are both touched inside the
  // same minute we can't know which came first, so assume the bad one.
  function exits(plan, st, bar, cfg, t) {
    const out = [], s = plan.side, piece = 1 / plan.targets.length;
    const worst = s > 0 ? bar.l : bar.h, best = s > 0 ? bar.h : bar.l;
    if (s * (worst - plan.stop) <= 0) {
      const gapped = s * (bar.o - plan.stop) < 0; // opened beyond the stop: you get the worse price
      out.push({ price: slipped(gapped ? bar.o : plan.stop, -s), part: st.left, why: 'stop' });
      st.left = 0;
      return out;
    }
    while (st.hit < plan.targets.length && s * (best - plan.targets[st.hit]) >= 0) {
      const last = st.hit === plan.targets.length - 1, part = last ? st.left : piece;
      out.push({ price: slipped(plan.targets[st.hit], -s), part, why: 'target ' + (st.hit + 1) });
      st.left = last ? 0 : st.left - part;
      st.hit++;
    }
    if (st.left > 0 && t - st.t >= cfg.maxHold * MIN) {
      out.push({ price: slipped(bar.c, -s), part: st.left, why: 'time limit' });
      st.left = 0;
    }
    return out;
  }

  // ---------- the agents ----------
  // Scouts rate every market every minute: S = (volume z + buyer share + trend) / 3.
  // The three parts have to be on one 0-to-1 scale for 0.70 and 0.40 to mean anything:
  //   volume z     last minute's volume against the past hour, 2 standard deviations or more = 1
  //   buyer share  share of the last hour's volume that was buying
  //   trend        the last hour's move against its usual size: 0.5 = flat, 1 = strongly up
  // That rates a buy. A short is rated the same way with seller share and a falling trend.
  function rate(h) {
    const n = h.length, last = h[n - 1];
    if (n < 241 || last.b == null) return null;
    const hour = h.slice(n - 61, n - 1), v = hour.map(b => b.v), mv = mean(v);
    const sv = Math.sqrt(mean(v.map(x => (x - mv) ** 2)));
    const z = sv ? clamp((last.v - mv) / sv / 2) : 0;
    let sq = 0;
    for (let i = n - 60; i < n; i++) sq += (h[i].c / h[i - 1].c - 1) ** 2;
    const usual = Math.sqrt(sq), trend = usual ? clamp(0.5 + (last.c / h[n - 61].c - 1) / usual / 2) : 0.5;
    const long = (z + last.b + trend) / 3, short = (z + 1 - last.b + 1 - trend) / 3;
    return long >= short ? { side: 1, S: long } : { side: -1, S: short };
  }

  // GUARD: E = p x win - (1 - p) x loss, after costs. Every idea is followed on paper whether or
  // not it is traded, so p, win and loss come from results already known at the time.
  function guard(fund, idea) {
    const r = fund.record[idea.by];
    if (r.length < RULES.minSample) return { ok: false, why: `only ${r.length} finished ideas to judge by, needs ${RULES.minSample}` };
    const won = r.filter(x => x > 0), lost = r.filter(x => x <= 0), p = won.length / r.length;
    const win = won.length ? mean(won) : 0, loss = lost.length ? -mean(lost) : 0, e = p * win - (1 - p) * loss;
    return { ok: e > 0, why: `E = ${p.toFixed(2)} × ${(win * 100).toFixed(2)}% − ${(1 - p).toFixed(2)} × ${(loss * 100).toFixed(2)}% = ${pct(e, 3)}` };
  }

  // JUDGE: count the case for and the case against. When unsure, kill.
  function judge(idea, h, funding) {
    const s = idea.side, n = h.length, last = h[n - 1], pro = [], con = [];
    const hour = h.slice(n - 61, n - 1);
    const trend = s * (last.c / h[n - 241].c - 1);
    (trend > 0 ? pro : con).push(trend > 0 ? 'with the 4-hour trend' : 'against the 4-hour trend');
    const vol = last.v / (mean(hour.map(b => b.v)) || 1);
    if (vol >= 1.5) pro.push('strong volume'); else if (vol < 1) con.push('weak volume');
    let path = 0;
    for (let i = n - 30; i < n; i++) path += Math.abs(h[i].c - h[i - 1].c);
    const clean = path ? Math.abs(last.c - h[n - 31].c) / path : 0;
    if (clean > 0.35) pro.push('clean move'); else if (clean < 0.15) con.push('choppy');
    const closes = hour.map(b => b.c), mid = mean(closes);
    const sd = Math.sqrt(mean(closes.map(c => (c - mid) ** 2)));
    if (sd && s * (last.c - mid) / sd > 3.5) con.push('already stretched');
    if (s * (funding || 0) > 0.0001) con.push('crowded side');
    const score = pro.length - con.length;
    return { ok: score >= RULES.judgeMargin, why: `for: ${pro.join(', ') || 'nothing'}. Against: ${con.join(', ') || 'nothing'}` };
  }

  // BANKER: enforces the money rules and decides the size and the stop.
  function banker(fund, cfg, idea, market, watched, t) {
    const no = why => ({ ok: false, why });
    if (fund.halted) return no('desk is stopped');
    if (t < fund.pausedUntil) return no('daily loss limit reached, waiting for the next day');
    if (watched < RULES.watchMinutes * MIN) return no(`watched for only ${Math.floor(watched / MIN)} of 60 minutes`); // rule 4
    const taken = m => fund.positions[m] || fund.pending.some(x => x.m === m);
    if (taken(idea.m)) return no('already in this market'); // rules 1 and 3
    if (Object.keys(fund.positions).length + fund.pending.length >= cfg.maxPositions) return no(`already holding ${cfg.maxPositions}`);
    const mem = fund.memory[idea.m];
    if (mem && mem.day === Math.floor(t / DAY) && mem.stops >= RULES.stopsPerDay) return no(`stopped out ${mem.stops} times here today`);
    if (mem && t - mem.lossAt < RULES.coolDownMinutes * MIN) return no('cooling off after a loss here'); // rule 6
    const eq = equity(fund), cost = 2 * (market.fee + SLIP);
    let size = cfg.riskPerTrade ? eq * cfg.riskPerTrade / (cfg.stop + cost) : eq * cfg.maxLeverage;
    const used = Object.values(fund.positions).reduce((s, p) => s + p.size * p.st.left, 0) + fund.pending.reduce((s, x) => s + x.size, 0);
    size = Math.min(size, eq * cfg.maxLeverage - used);
    if (fund.afterLoss) size = Math.min(size, fund.afterLoss); // rule 6: never bigger straight after a loss
    if (size < RULES.minOrder) return no('no room left for a trade');
    return { ok: true, size, stop: cfg.stop, why: `$${size.toFixed(0)} (${(size / eq).toFixed(1)}x the balance), stop ${(cfg.stop * 100).toFixed(1)}% away` };
  }

  // SNIPER: the only agent that places a (practice) order, and only from a complete ticket.
  function sniper(fund, cfg, ticket, market, bar) {
    const signed = ['GUARD', 'JUDGE', 'BANKER'].every(a => ticket.signed.includes(a));
    if (!signed || ticket.signed.includes(ticket.by)) return { ok: false, why: 'ticket is not properly signed', boss: true }; // rule 5
    const own = fund.tickets[ticket.m]; // BANKER's own copy
    if (!own || ['m', 'side', 'size', 'stop'].some(k => own[k] !== ticket[k]) || ticket.stop !== cfg.stop || !(ticket.size > 0)) return { ok: false, why: "order doesn't match BANKER's ticket", boss: true };
    if (fund.positions[ticket.m]) return { ok: false, why: 'already in this market' };
    if (Math.abs(bar.o / ticket.price - 1) > cfg.stop / 2) return { ok: false, why: 'price moved before the order' };
    const plan = openTrade(cfg, ticket.side, bar.o), fee = ticket.size * market.fee;
    fund.cash -= fee;
    send(fund, bar.t, ticket.m, ticket.side, ticket.size / plan.entry, plan.entry, market.fee);
    fund.positions[ticket.m] = { plan, size: ticket.size, qty: ticket.size / plan.entry, st: { left: 1, hit: 0, t: bar.t }, pnl: -fee, last: bar.o, by: ticket.by };
    return { ok: true, why: `${ticket.side > 0 ? 'bought' : 'shorted'} $${ticket.size.toFixed(0)}` };
  }

  // Every practice fill, for the ai-hedge-fund paper book (see scribe.py).
  function send(fund, t, m, side, qty, price, fee) {
    if (fund.fills) fund.fills.push({ n: ++fund.sent, fund: fund.key, t, m, side: side > 0 ? 'buy' : 'sell', qty, price, fee });
  }

  // SCRIBE: writes everything down.
  function scribe(fund, t, who, m, kind, text) {
    const line = { t, who, m, kind, text };
    fund.log.push(line);
    if (fund.journal) fund.journal.push({ fund: fund.key, ...line });
    if (fund.log.length > 400) fund.log.shift();
  }

  // ---------- the books ----------
  const unrealised = p => p.plan.side * (p.last - p.plan.entry) * p.qty * p.st.left;
  const equity = f => f.cash + Object.values(f.positions).reduce((s, p) => s + unrealised(p), 0);

  function newFund(key, start) {
    return { key, start, cash: start, positions: {}, pending: [], tickets: {}, debating: {}, shadows: {}, sent: 0, fills: null, journal: null, days: [], record: { HUNTER: [], ORACLE: [], MINER: [] },
      memory: {}, afterLoss: 0, halted: false, pausedUntil: 0, day: null, dayStart: start,
      counts: { dropped: 0, waiting: 0, ideas: 0, GUARD: 0, JUDGE: 0, BANKER: 0, SNIPER: 0, trades: 0 }, trades: [], log: [], low: 0, peak: start };
  }
  // opts.debate: JUDGE also needs an outside bull v bear debate (see verdict).
  // opts.record: keep a list of fills for the paper book.
  function newDesk(start = 1000, opts = {}) {
    const d = blank(start);
    d.debate = !!opts.debate;
    if (opts.record) for (const f of Object.values(d.funds)) { f.fills = []; f.journal = []; }
    return d;
  }
  function blank(start) {
    return { v: 2, t: 0, rates: {}, tradingFrom: null, start, hist: {}, since: {}, funding: {}, base: {}, curve: [],
      funds: { careful: newFund('careful', start), post: newFund('post', start) } };
  }

  function settle(fund, m, p, market, bar) {
    for (const x of exits(p.plan, p.st, bar, PROFILES[fund.key], bar.t)) {
      const got = p.plan.side * (x.price - p.plan.entry) * p.qty * x.part - x.price * p.qty * x.part * market.fee;
      fund.cash += got; p.pnl += got;
      send(fund, bar.t, m, -p.plan.side, p.qty * x.part, x.price, market.fee);
      if (x.why === 'stop') {
        const day = Math.floor(bar.t / DAY), mem = fund.memory[m];
        fund.memory[m] = { day, stops: (mem && mem.day === day ? mem.stops : 0) + 1, lossAt: mem ? mem.lossAt : 0 };
      }
      if (p.st.left > 1e-9) scribe(fund, bar.t, 'SNIPER', m, 'piece', `took a piece off at ${x.why}`);
      else {
        delete fund.positions[m];
        if (p.pnl < 0) {
          fund.memory[m] = { day: Math.floor(bar.t / DAY), stops: 0, ...fund.memory[m], lossAt: bar.t };
          fund.afterLoss = p.size;
        } else fund.afterLoss = 0;
        fund.trades.push({ t: bar.t, opened: p.st.t, m, side: p.plan.side, size: p.size, pnl: p.pnl, why: x.why, by: p.by });
        if (fund.trades.length > 1000) fund.trades.shift();
        scribe(fund, bar.t, 'SNIPER', m, p.pnl >= 0 ? 'win' : 'loss', `closed at ${x.why}: ${p.pnl >= 0 ? '+' : '−'}$${Math.abs(p.pnl).toFixed(2)}`);
      }
    }
    p.last = bar.c;
  }

  function follow(fund, market, bar) { // finish the paper copy of an idea, for GUARD's records
    const s = fund.shadows[market.id];
    if (!s) return;
    const cfg = PROFILES[fund.key];
    if (!s.plan) { s.plan = openTrade(cfg, s.side, bar.o); s.st = { left: 1, hit: 0, t: bar.t }; s.net = -market.fee; }
    for (const x of exits(s.plan, s.st, bar, cfg, bar.t)) s.net += x.part * (s.side * (x.price / s.plan.entry - 1) - market.fee * x.price / s.plan.entry);
    if (s.st.left <= 1e-9) {
      const r = fund.record[market.scout];
      r.push(s.net); if (r.length > RULES.sample) r.shift();
      delete fund.shadows[market.id];
    }
  }

  function ticketFor(desk, fund, idea, market, signed, t) {
    const seen = desk.since[idea.m], r = banker(fund, PROFILES[fund.key], idea, market, seen == null ? 0 : t - seen, t);
    if (!r.ok) { fund.counts.BANKER++; scribe(fund, t, 'BANKER', idea.m, 'veto', r.why); return; }
    const ticket = { ...idea, size: r.size, stop: r.stop, signed: [...signed, 'BANKER'] };
    fund.tickets[idea.m] = { m: idea.m, side: idea.side, size: r.size, stop: r.stop };
    fund.pending.push(ticket);
    scribe(fund, t, 'BANKER', idea.m, 'ticket', r.why);
  }

  // The answer from the outside debate. Anything but a clear PASS is a KILL.
  function verdict(desk, key, m, pass, why) {
    const fund = desk.funds[key], idea = fund.debating[m];
    if (!idea) return;
    delete fund.debating[m];
    if (pass !== true) { fund.counts.JUDGE++; scribe(fund, desk.t, 'JUDGE', m, 'veto', 'KILL: ' + why); return; }
    scribe(fund, desk.t, 'JUDGE', m, 'pass', 'PASS: ' + why);
    ticketFor(desk, fund, idea, MARKETS.find(x => x.id === m), ['GUARD', 'JUDGE'], desk.t);
  }

  // BOSS: runs the loop for one closed minute. bars = { BTC: {t,o,h,l,c,v}, ... }
  function step(desk, t, bars, trading) {
    if (t <= desk.t) return; // never process a minute twice
    desk.t = t;
    if (trading && desk.tradingFrom === null) desk.tradingFrom = t;
    const live = MARKETS.filter(m => bars[m.id]);
    for (const m of live) {
      const h = desk.hist[m.id] || (desk.hist[m.id] = []), prev = h[h.length - 1];
      if (!prev || t - prev.t > 10 * MIN) { desk.since[m.id] = null; h.length = 0; } // lost sight of it: start watching again
      if (bars[m.id].b == null) desk.since[m.id] = null; // a minute filled in later was not watched
      else if (desk.since[m.id] == null) desk.since[m.id] = t;
      h.push(bars[m.id]);
      if (h.length > KEEP) h.shift();
      desk.rates[m.id] = rate(h);
      if (trading && !desk.base[m.id]) desk.base[m.id] = bars[m.id].o;
    }
    for (const fund of Object.values(desk.funds)) {
      const cfg = PROFILES[fund.key], day = Math.floor(t / DAY);
      if (fund.day !== day) { closeDay(fund); fund.day = day; fund.dayStart = equity(fund); fund.dayCounts = { ...fund.counts }; }
      for (const m of live) {
        const bar = bars[m.id];
        const i = fund.pending.findIndex(x => x.m === m.id);
        if (i >= 0) { // orders fill at the next minute's opening price
          const ticket = fund.pending.splice(i, 1)[0];
          const r = fund.halted ? { ok: false, why: 'desk is stopped' } : sniper(fund, cfg, ticket, m, bar);
          fund.counts[r.ok ? 'trades' : 'SNIPER']++;
          delete fund.tickets[m.id];
          scribe(fund, t, 'SNIPER', m.id, r.ok ? 'open' : 'veto', r.why);
          if (r.boss) scribe(fund, t, 'BOSS', m.id, 'stop', 'SNIPER reports a bad ticket, nothing was ordered');
        }
        const p = fund.positions[m.id];
        if (p) {
          if (t % (60 * MIN) === 0) { // hourly holding charge
            const f = p.plan.side * (desk.funding[m.id] || 0) * p.qty * p.st.left * bar.o;
            fund.cash -= f; p.pnl -= f;
          }
          settle(fund, m.id, p, m, bar);
        }
        follow(fund, m, bar);
      }
      const eq = equity(fund);
      if (eq <= 1 && !fund.halted) { fund.halted = true; fund.busted = true; fund.cash = Math.max(0, eq); fund.positions = {}; fund.pending = []; fund.debating = {}; scribe(fund, t, 'BOSS', '', 'stop', 'balance is gone, desk closed'); }
      if (t >= fund.pausedUntil && eq < fund.dayStart * (1 - cfg.dailyLoss)) {
        fund.pausedUntil = (day + 1) * DAY;
        scribe(fund, t, 'BOSS', '', 'stop', `down ${Math.round(cfg.dailyLoss * 100)}% today, no new trades until tomorrow (UTC)`);
      }
      fund.peak = Math.max(fund.peak, eq); fund.low = Math.min(fund.low, eq / fund.peak - 1);
      for (const m of live) {
        const h = desk.hist[m.id], now = desk.rates[m.id];
        if (!now) continue;
        if (now.S <= RULES.send) { if (trading) fund.counts[now.S < RULES.drop ? 'dropped' : 'waiting']++; continue; }
        if (fund.shadows[m.id] || fund.debating[m.id]) continue; // still following the last idea here
        const idea = { m: m.id, side: now.side, S: now.S, price: h[h.length - 1].c, t, by: m.scout };
        if (trading) {
          fund.counts.ideas++;
          scribe(fund, t, idea.by, m.id, 'idea', `${idea.side > 0 ? 'buy' : 'short'}, S = ${idea.S.toFixed(2)}`);
          const signed = [];
          for (const [who, ask] of [['GUARD', () => guard(fund, idea)], ['JUDGE', () => judge(idea, h, desk.funding[m.id])]]) {
            const r = ask();
            if (!r.ok) { fund.counts[who]++; scribe(fund, t, who, m.id, 'veto', r.why); break; }
            signed.push(who);
          }
          if (signed.length === 2) {
            if (desk.debate) { fund.debating[m.id] = idea; scribe(fund, t, 'JUDGE', m.id, 'wait', 'sent to the bull v bear debate'); }
            else ticketFor(desk, fund, idea, m, signed, t);
          }
        }
        fund.shadows[m.id] = { side: idea.side };
      }
    }
    if (trading && (t % (15 * MIN) === 0 || !desk.curve.length)) {
      desk.curve.push([t, equity(desk.funds.careful), equity(desk.funds.post), holding(desk)]);
      if (desk.curve.length > 1500) desk.curve = desk.curve.filter((_, i) => i % 2 === 0);
    }
  }

  // The yardstick: split the same money evenly across every market and do nothing.
  function holding(desk) {
    const ids = Object.keys(desk.base);
    return ids.length ? desk.start * mean(ids.map(m => desk.hist[m][desk.hist[m].length - 1].c / desk.base[m])) : desk.start;
  }

  // The morning report: ideas, kills, trades, wins, losses and the biggest loss with its reason.
  function today(fund) {
    const c = fund.counts, b = fund.dayCounts || {}, d = k => c[k] - (b[k] || 0);
    const done = fund.trades.filter(x => Math.floor(x.t / DAY) === fund.day), wins = done.filter(x => x.pnl > 0).length;
    const worst = done.filter(x => x.pnl <= 0).sort((a, z) => a.pnl - z.pnl)[0] || null;
    return { day: fund.day, ideas: d('ideas'), kills: d('GUARD') + d('JUDGE') + d('BANKER') + d('SNIPER'), trades: d('trades'),
      wins, losses: done.length - wins, change: equity(fund) - fund.dayStart, balance: equity(fund), worst };
  }
  function closeDay(fund) {
    if (fund.day === null || !fund.dayCounts || !fund.counts.waiting && !fund.counts.dropped) return; // nothing watched yet
    fund.days.push(today(fund));
    if (fund.days.length > 60) fund.days.shift();
  }

  function halt(desk, on) {
    for (const f of Object.values(desk.funds)) {
      if (f.busted || f.halted === on) continue;
      f.halted = on;
      if (on) { f.pending = []; f.tickets = {}; f.counts.JUDGE += Object.keys(f.debating).length; f.debating = {}; }
      scribe(f, desk.t, 'BOSS', '', 'stop', on ? 'you stopped the desk: no new trades, open ones keep their stops' : 'you restarted the desk');
    }
  }

  // Saved desks come back as plain objects, so freeze the stops again.
  function restore(json) {
    const d = JSON.parse(json);
    if (!d || d.v !== 2) return null;
    for (const f of Object.values(d.funds)) for (const p of [...Object.values(f.positions), ...Object.values(f.shadows)]) if (p.plan) { Object.freeze(p.plan.targets); Object.freeze(p.plan); }
    return d;
  }

  const api = { MARKETS, PROFILES, RULES, SLIP, MIN, DAY, ROSTER, newDesk, step, verdict, equity, unrealised, holding, today, halt, restore, _: { rate, guard, judge, banker, sniper, exits, openTrade } };
  root.Desk = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
