// The dashboard. On the desk's own address it shows the live desk; elsewhere it runs a demo.
{
  const $ = id => document.getElementById(id), D = Desk, MIN = D.MIN;
  const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const usd = (x, d = 2) => (x < 0 ? '−$' : '$') + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const plus = x => (x > 0 ? '+' : '') + usd(x);
  const price = x => x.toLocaleString('en-US', { maximumFractionDigits: x > 1000 ? 0 : 2 });
  const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const when = t => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + clock(t);
  const row = (cells, tag = 'td') => '<tr>' + cells.map(c => Array.isArray(c) ? `<${tag} class="n">${c[0]}</${tag}>` : `<${tag}>${c}</${tag}>`).join('') + '</tr>';
  const table = (id, head, rows, none) => { $(id).innerHTML = rows.length ? '<thead>' + row(head, 'th') + '</thead><tbody>' + rows.join('') + '</tbody>' : `<tbody><tr><td>${none}</td></tr></tbody>`; };
  let desk = null, live = null, pick = 'post', only = 'all', next = null, playing = true, speed = 1, seed = 9;

  function draw() {
    if (!desk) return;
    const f = desk.funds[pick], cfg = D.PROFILES[pick], bal = D.equity(f), c = f.counts, hold = D.holding(desk);
    const stopped = Object.values(desk.funds).every(x => x.halted);
    $('stop').textContent = stopped ? 'Start trading' : 'Stop trading';
    $('balance').textContent = usd(bal, bal < 10000 ? 2 : 0);
    $('change').textContent = desk.tradingFrom ? `${plus(bal - f.start)} since ${when(desk.tradingFrom)}. Just holding everything: ${plus(hold - desk.start)}.` : 'Waiting for the first prices.';
    $('about').textContent = f.busted ? 'This fund lost its whole balance and is closed.' : pick === 'post'
      ? 'Whole balance at 10x, stop 0.3% from entry, profit taken in three pieces. One trade at a time.'
      : 'Risks about 1% of the balance per trade, at most 2x, stop 1% from entry. For comparison.';
    const waiting = Object.keys(f.debating).length, gone = [c.GUARD, c.JUDGE, c.BANKER, c.SNIPER];
    const steps = [['Scouts', c.ideas, `${c.ideas.toLocaleString()} ideas scored above 0.70`]];
    let left = c.ideas;
    for (const [i, who, verb] of [[0, 'GUARD', 'killed: E was 0 or less, or too little evidence'], [1, 'JUDGE', 'killed'], [2, 'BANKER', 'refused under the money rules'], [3, 'SNIPER', '']]) {
      left -= gone[i];
      steps.push([who, i === 3 ? c.trades : left - (i ? waiting : 0), i === 3 ? `${c.trades} orders placed` : `${gone[i].toLocaleString()} ${verb}` + (i === 1 && waiting ? `, ${waiting} being debated` : '')]);
    }
    $('steps').innerHTML = steps.map(([a, n, t]) => `<div><b>${a}</b><i style="width:${c.ideas ? Math.max(0, n) / c.ideas * 100 : 0}%"></i><span>${t}</span></div>`).join('');

    table('markets', ['Market', 'Price', 'Score', '', 'Now'], D.MARKETS.map(m => {
      const h = desk.hist[m.id], r = desk.rates[m.id];
      if (!h || !h.length) return row([m.id, ['–'], ['–'], '', 'no prices']);
      if (!r) return row([m.id, [price(h[h.length - 1].c)], ['–'], '', 'gathering data']);
      return row([m.id, [price(h[h.length - 1].c)], [r.S.toFixed(2)], `<div class="meter"><i style="width:${r.S * 100}%"></i><u style="left:40%"></u><u style="left:70%"></u></div>`,
        r.S > D.RULES.send ? (r.side > 0 ? 'buy idea' : 'short idea') : r.S < D.RULES.drop ? 'dropped' : 'wait']);
    }));
    const open = Object.entries(f.positions);
    $('open').innerHTML = open.length ? '<div class="scroll"><table><thead>' + row(['Market', 'Side', ['Size'], ['Stop'], ['Now']], 'th') + '</thead><tbody>' + open.map(([m, p]) =>
      row([m, p.plan.side > 0 ? 'long' : 'short', [usd(p.size * p.st.left, 0)], [price(p.plan.stop)], [plus(p.pnl + D.unrealised(p))]])).join('') + '</tbody></table></div>' : '<p style="margin:0">None right now.</p>';
    const d = D.today(f);
    $('today').innerHTML = [['Ideas', d.ideas], ['Kills', d.kills], ['Trades', d.trades], ['Wins', d.wins], ['Losses', d.losses], ['Change', plus(d.change)]].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
    const loss = w => w ? `${esc(w.m)} ${w.side > 0 ? 'long' : 'short'} ${usd(w.pnl)}, ${esc(w.why)}` : 'none';
    $('worst').textContent = 'Biggest loss today: ' + (d.worst ? `${d.worst.m} ${d.worst.side > 0 ? 'long' : 'short'}, ${usd(d.worst.pnl)}, closed at ${d.worst.why}` : 'none');
    const log = f.log.filter(x => only === 'all' || ['open', 'piece', 'win', 'loss', 'stop', 'ticket'].includes(x.kind)).slice(-120).reverse();
    $('log').innerHTML = log.map(x => `<div><time>${clock(x.t)}</time><b>${esc(x.who)}</b><span>${x.m ? esc(x.m) + ': ' : ''}${esc(x.text)}</span></div>`).join('') || '<p>Nothing yet.</p>';
    table('trades', ['Closed', 'Trade', ['Size'], 'Ended by', ['Result']], f.trades.slice(-40).reverse().map(x => row([when(x.t), `${esc(x.m)} ${x.side > 0 ? 'long' : 'short'}`, [usd(x.size, 0)], esc(x.why), [plus(x.pnl)]])), 'No closed trades yet.');
    table('days', ['Day', ['Ideas'], ['Kills'], ['Trades'], ['Won / lost'], 'Biggest loss'], f.days.slice(-14).reverse().map(x => row([new Date(x.day * D.DAY).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }), [x.ideas], [x.kills], [x.trades], [`${x.wins} / ${x.losses}`], loss(x.worst)])), 'The first report appears after the first full day.');
    chart();
  }

  const LINES = [[2, '--red', "The post's"], [1, '--blue', 'Careful'], [3, '--grey', 'Holding']];
  function chart(at) {
    const svg = $('chart'), pts = desk.curve, W = svg.clientWidth, H = svg.clientHeight, L = 58, R = 10, T = 10, B = 24;
    if (pts.length < 2 || !W) { svg.innerHTML = `<text x="0" y="24">The lines start once there is more to show.</text>`; return; }
    const all = pts.flatMap(p => p.slice(1)), lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo || 10) * 0.08;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0], x = t => L + (t - t0) / (t1 - t0) * (W - L - R), y = v => T + (hi + pad - v) / (hi - lo + 2 * pad) * (H - T - B);
    let out = '';
    for (let i = 0; i < 4; i++) { const v = lo + (hi - lo) * i / 3; out += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="0" y="${y(v) + 4}">${usd(v, 0)}</text>`; }
    out += `<text x="${L}" y="${H - 4}">${when(t0)}</text><text x="${W - R}" y="${H - 4}" text-anchor="end">${when(t1)}</text>`;
    for (const [k, col] of [...LINES].reverse()) out += `<path fill="none" stroke="var(${col})" stroke-width="2" d="M${pts.map(p => x(p[0]).toFixed(1) + ' ' + y(p[k]).toFixed(1)).join('L')}"/>`;
    if (at !== undefined) {
      const t = t0 + (at - L) / (W - L - R) * (t1 - t0), p = pts.reduce((a, b) => Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a);
      out += `<line x1="${x(p[0])}" x2="${x(p[0])}" y1="${T}" y2="${H - B}" stroke="var(--soft)"/>` + LINES.map(([k, col]) => `<circle cx="${x(p[0])}" cy="${y(p[k])}" r="5" fill="var(${col})" stroke="var(--panel)" stroke-width="2"/>`).join('');
      $('tip').textContent = when(p[0]) + ': ' + LINES.map(([k, , n]) => `${n} ${usd(p[k], 0)}`).join(', ');
    }
    svg.innerHTML = out;
    if ($('ctable').closest('details').open) { const step = Math.ceil(pts.length / 24); table('ctable', ['Time', ["The post's"], ['Careful'], ['Holding']], pts.filter((_, i) => i % step === 0).reverse().map(p => row([when(p[0]), [usd(p[2])], [usd(p[1])], [usd(p[3])]]))); }
  }

  function press(group, id) { for (const b of group) $(b).setAttribute('aria-pressed', b === id); }
  for (const k of ['post', 'careful']) $('f-' + k).onclick = () => { pick = k; press(['f-post', 'f-careful'], 'f-' + k); draw(); };
  for (const k of ['all', 'trades']) $('l-' + k).onclick = () => { only = k; press(['l-all', 'l-trades'], 'l-' + k); draw(); };
  const hover = e => { if (desk) chart(e.clientX - $('chart').getBoundingClientRect().left); };
  $('chart').onpointermove = hover; $('chart').onpointerdown = hover;
  $('chart').onpointerleave = () => { $('tip').textContent = ''; if (desk) chart(); };
  $('ctable').closest('details').ontoggle = () => desk && chart();
  const ro = new ResizeObserver(() => desk && chart()); ro.observe($('chart'));
  table('team', ['Bot', 'One job', 'Never'], D.ROSTER.map(([a, b, c]) => row([`<b>${a}</b>`, b, c])));

  // ---------- live ----------
  async function load(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) throw new Error(r.status);
    const v = await r.json(); desk = v.desk;
    const age = v.desk.t ? Math.round((Date.now() - v.desk.t) / MIN) : null, day = desk.tradingFrom ? Math.floor((Date.now() - desk.tradingFrom) / D.DAY) + 1 : 1;
    $('mode').textContent = `Practice money, real prices. ${age === null ? 'Waiting for the first pull.' : age > 5 ? `No new prices for ${age} minutes: check that pull.py is running.` : `Day ${day} on paper.`}`;
    draw();
  }

  // ---------- demo ----------
  function demo() {
    const now = Math.floor(Date.now() / MIN) * MIN;
    next = Feed.madeUp(seed, now - 5760 * MIN); desk = D.newDesk();
    for (let i = 0; i < 5760; i++) { const [t, b] = next(); D.step(desk, t, b, i >= 1440); }
    $('mode').textContent = `Demo: made-up prices and pretend money. ${speed > 1 ? 'An hour' : 'A minute'} passes every second.`;
    draw();
  }
  $('pause').onclick = () => { playing = !playing; $('pause').textContent = playing ? 'Pause' : 'Play'; };
  $('fast').onclick = () => { speed = speed > 1 ? 1 : 60; $('fast').setAttribute('aria-pressed', speed > 1); $('mode').textContent = `Demo: made-up prices and pretend money. ${speed > 1 ? 'An hour' : 'A minute'} passes every second.`; };
  $('again').onclick = () => { seed = Math.floor(Math.random() * 1e9); demo(); };
  $('stop').onclick = () => {
    if (!desk) return;
    const on = !Object.values(desk.funds).every(x => x.halted);
    if (live) load(on ? 'stop' : 'start', { method: 'POST', headers: { 'x-money-bot': '1' } }).catch(() => { $('mode').textContent = 'The desk did not answer. Stop it with Ctrl+C where it is running.'; });
    else { D.halt(desk, on); draw(); }
  };

  (async () => {
    try { if (window.BOT_DEMO) throw 0; await load('desk'); live = true; } catch { live = false; }
    if (live) return setInterval(() => load('desk').catch(() => { $('mode').textContent = 'Lost touch with the desk. What you see is old.'; }), 10000);
    $('demo').hidden = false; demo();
    setInterval(() => { if (playing) { for (let i = 0; i < speed; i++) { const [t, b] = next(); D.step(desk, t, b, true); } draw(); } }, 1000);
  })();
}
