// Runs the desk on real prices with practice money: reads data/pulls.jsonl, lets the agents
// decide, saves data/desk.json and serves the dashboard. Nothing here can place a real order.
'use strict';
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const D = require('./engine.js'), { debate } = require('./debate.js');

const MAX_DEBATES = +(process.env.MAX_DEBATES_PER_DAY || 20); // each one costs model money

class Runner {
  constructor(dir, ask = debate) {
    this.dir = dir; this.ask = ask; this.asked = new Map();
    this.pulls = path.join(dir, 'pulls.jsonl'); this.fills = path.join(dir, 'fills.jsonl'); this.save = path.join(dir, 'desk.json');
    fs.mkdirSync(dir, { recursive: true });
    this.state = { offset: 0, pulls: 0, day: 0, debates: 0 };
    this.desk = D.newDesk(1000, { debate: true, record: true });
    if (fs.existsSync(this.save)) { // if this fails, stop: starting over would wipe the track record
      const s = JSON.parse(fs.readFileSync(this.save, 'utf8')), d = D.restore(JSON.stringify(s.desk));
      if (!d) throw new Error(this.save + ' is from another version. Move it away to start fresh.');
      this.desk = d; this.state = s.state;
    }
  }

  take(row) {
    const byMinute = new Map(), d = this.desk;
    for (const [id, m] of Object.entries(row.markets)) {
      if (m.error) continue;
      d.funding[id] = m.funding;
      for (const b of m.bars) {
        // Only minutes read as they happened count as watched, and the buyer share needs 10 minutes behind it.
        const fresh = b.t > row.t - 4 * D.MIN && m.covered_min >= 10;
        if (!byMinute.has(b.t)) byMinute.set(b.t, {});
        byMinute.get(b.t)[id] = { ...b, b: fresh ? m.buyer_share : null };
      }
    }
    for (const [t, bars] of [...byMinute].sort((a, b) => a[0] - b[0])) D.step(d, t, bars, d.tradingFrom !== null || t > row.t - 4 * D.MIN);
    this.state.pulls++;
    this.latest = row;
  }

  read() {
    if (!fs.existsSync(this.pulls)) return;
    const size = fs.statSync(this.pulls).size;
    if (size <= this.state.offset) return;
    const fd = fs.openSync(this.pulls, 'r'), buf = Buffer.alloc(size - this.state.offset);
    fs.readSync(fd, buf, 0, buf.length, this.state.offset); fs.closeSync(fd);
    const end = buf.lastIndexOf(10) + 1; // leave a half-written line for next time
    for (const line of buf.subarray(0, end).toString().split('\n')) if (line) this.take(JSON.parse(line));
    this.state.offset += end;
    this.debates(); this.write();
  }

  debates() {
    const day = Math.floor(this.desk.t / D.DAY);
    if (day !== this.state.day) { this.state.day = day; this.state.debates = 0; }
    for (const f of Object.values(this.desk.funds)) for (const [m, idea] of Object.entries(f.debating)) {
      const key = [m, idea.side, idea.t].join();
      if (this.asked.has(f.key + key)) continue;
      this.asked.set(f.key + key, true);
      let answer = this.asked.get(key); // both funds had the same idea: one debate serves both
      if (!answer) {
        answer = this.state.debates >= MAX_DEBATES ? Promise.resolve({ pass: false, why: `already ran ${MAX_DEBATES} debates today` })
          : (this.state.debates++, this.ask(idea));
        this.asked.set(key, answer);
      }
      answer.catch(() => ({ pass: false, why: 'the debate failed' })).then(r => {
        const now = f.debating[m];
        if (now && now.t === idea.t) { D.verdict(this.desk, f.key, m, r.pass, r.why); this.write(); }
      });
    }
  }

  write() {
    const fresh = Object.values(this.desk.funds).flatMap(f => f.fills.splice(0));
    if (fresh.length) fs.appendFileSync(this.fills, fresh.map(x => JSON.stringify(x) + '\n').join(''));
    const lines = Object.values(this.desk.funds).flatMap(f => f.journal.splice(0));
    if (lines.length) fs.appendFileSync(path.join(this.dir, 'journal.jsonl'), lines.map(x => JSON.stringify({ time: new Date(x.t).toISOString(), ...x }) + '\n').join(''));
    this.morning();
    fs.writeFileSync(this.save + '.tmp', JSON.stringify({ state: this.state, desk: this.desk }));
    fs.renameSync(this.save + '.tmp', this.save);
  }

  // SCRIBE's morning report, one file a day (days are UTC), printed too.
  morning() {
    const all = Object.values(this.desk.funds), last = all[0].days[all[0].days.length - 1];
    if (!last || last.day === this.state.reported) return;
    const date = new Date(last.day * D.DAY).toISOString().slice(0, 10), usd = x => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2);
    const text = `# ${date} (practice money)\n` + all.map(f => {
      const r = f.days.find(x => x.day === last.day);
      if (!r) return '';
      const w = r.worst;
      return `\n## ${D.PROFILES[f.key].name}\nIdeas ${r.ideas}, kills ${r.kills}, trades ${r.trades}, wins ${r.wins}, losses ${r.losses}\nBalance ${usd(r.balance)}, day ${usd(r.change)}\n`
        + (w ? `Biggest loss: ${w.m} ${w.side > 0 ? 'long' : 'short'} ${usd(w.pnl)}, closed at ${w.why}\n` : 'No losing trades\n');
    }).join('');
    fs.mkdirSync(path.join(this.dir, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'reports', date + '.md'), text);
    console.log(text);
    this.state.reported = last.day;
  }

  view() {
    const { hist, ...desk } = this.desk;
    const last = Object.fromEntries(Object.entries(hist).map(([k, h]) => [k, h.slice(-1)]));
    return { state: this.state, desk: { ...desk, hist: last }, latest: this.latest && this.latest.t };
  }
}

function serve(runner, port = 8787, host = process.env.HOST || '127.0.0.1') {
  const files = { '/': ['index.html', 'text/html'], '/engine.js': ['engine.js', 'text/javascript'], '/feed.js': ['feed.js', 'text/javascript'], '/app.js': ['app.js', 'text/javascript'] };
  return http.createServer((q, r) => {
    const send = (code, type, body) => { r.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' }); r.end(body); };
    if (q.method === 'GET' && q.url === '/desk') return send(200, 'application/json', JSON.stringify(runner.view()));
    if (q.method === 'POST' && (q.url === '/stop' || q.url === '/start')) {
      if (!q.headers['x-money-bot']) return send(403, 'text/plain', 'no'); // other websites can't send this header
      D.halt(runner.desk, q.url === '/stop'); runner.write();
      return send(200, 'application/json', JSON.stringify(runner.view()));
    }
    const f = q.method === 'GET' && files[q.url];
    return f ? send(200, f[1], fs.readFileSync(path.join(__dirname, f[0]))) : send(404, 'text/plain', 'not found');
  }).listen(port, host, () => console.log(`Money Bot is at http://${host}:${port} (practice money only)`));
}

if (require.main === module) {
  const r = new Runner(path.join(__dirname, 'data'));
  r.read(); setInterval(() => r.read(), 5000);
  serve(r, +(process.env.PORT || 8787));
}
module.exports = { Runner, serve };
