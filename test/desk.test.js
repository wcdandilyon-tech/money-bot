const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const D = require('../engine.js'), F = require('../feed.js'), { Runner, serve } = require('../desk.js'), { read, debate } = require('../debate.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bot-'));
const settle = () => new Promise(r => setImmediate(r));

test('only one clear PASS passes', () => {
  assert.deepEqual(read('bull..\nVERDICT: PASS - trend is up'), { pass: true, why: 'trend is up' });
  assert.equal(read('**VERDICT: KILL** - no').pass, false);
  for (const x of ['', 'I would PASS on this', 'VERDICT: PASSABLE', 'VERDICT: PASS - a\nVERDICT: KILL - b']) assert.equal(read(x).pass, false, x);
});
test('no TradingAgents, or no key, is a KILL', async () => {
  assert.equal((await debate({ m: 'BTC', side: 1, price: 1 }, '/nope/none')).pass, false);
});

// Turns made-up minutes into the file pull.py writes.
function pulls(dir, n, seed = 5) {
  const next = F.madeUp(seed, D.DAY * 20000), rows = [];
  let first = [];
  for (let i = 0; i < n; i++) {
    const [t, b] = next();
    if (i < 300) { first.push(b); if (i < 299) continue; } else first = [b];
    const markets = {};
    for (const id of Object.keys(b)) markets[id] = { funding: 0, covered_min: Math.min(60, i - 299 + 10), buyer_share: b[id].b, bars: first.map(x => { const { b: _, ...k } = x[id]; return k; }) };
    rows.push(JSON.stringify({ t: t + D.MIN + 2000, markets }));
  }
  fs.writeFileSync(path.join(dir, 'pulls.jsonl'), rows.join('\n') + '\n');
}
async function play(dir, ask, n = 4800) {
  pulls(dir, n);
  const all = fs.readFileSync(path.join(dir, 'pulls.jsonl'), 'utf8').split('\n').filter(Boolean);
  let r = new Runner(dir, ask), i = 0;
  fs.writeFileSync(path.join(dir, 'pulls.jsonl'), '');
  for (const line of all) {
    fs.appendFileSync(path.join(dir, 'pulls.jsonl'), line.slice(0, 40)); r.read(); // half a line must wait
    fs.appendFileSync(path.join(dir, 'pulls.jsonl'), line.slice(40) + '\n'); r.read(); await settle(); await settle();
    for (const f of Object.values(r.desk.funds)) { f.record.HUNTER = Array(20).fill(0.001); f.record.ORACLE = Array(20).fill(0.001); }
    if (++i % 1500 === 0) r = new Runner(dir, ask); // restart
  }
  return r;
}
test('whole chain: pulls, debate, trades, restart, and both books agree', async () => {
  const dir = tmp(), r = await play(dir, async () => ({ pass: true, why: 'ok' }));
  assert.equal(r.state.pulls, 4800 - 299);
  const report = fs.readdirSync(path.join(dir, 'reports'));
  assert.ok(report.length >= 3); assert.match(fs.readFileSync(path.join(dir, 'reports', report[1]), 'utf8'), /Ideas \d+, kills \d+, trades \d+, wins \d+, losses \d+/);
  assert.ok(fs.statSync(path.join(dir, 'journal.jsonl')).size > 0);
  const fills = fs.readFileSync(path.join(dir, 'fills.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(fills.length > 4, 'some trades happened');
  fs.appendFileSync(path.join(dir, 'fills.jsonl'), JSON.stringify(fills[fills.length - 1]) + '\n'); // a repeated line changes nothing
  execFileSync(path.join(__dirname, '../.venv/bin/python'), ['-c', `
import sys; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..'))})
from pathlib import Path; from scribe import Books
b = Books(${JSON.stringify(dir)} + "/paper"); b.read(Path(${JSON.stringify(dir)}) / "fills.jsonl")`]);
  for (const f of Object.values(r.desk.funds)) {
    const file = path.join(dir, 'paper', f.key + '.json');
    if (!f.sent) continue;
    const book = JSON.parse(fs.readFileSync(file, 'utf8'));
    const worth = book.cash + Object.entries(book.shares).reduce((s, [m, n]) => s + n / 1e6 * f.positions[m].last, 0);
    assert.ok(Math.abs(worth - D.equity(f)) < 0.05, `${f.key}: ${worth} vs ${D.equity(f)}`);
  }
});
test('a failing debate means no trades', async () => {
  const r = await play(tmp(), async () => { throw new Error('down'); }, 2500);
  assert.ok(r.state.debates > 0);
  for (const f of Object.values(r.desk.funds)) assert.equal(f.counts.trades, 0);
});
test('stop button works, and other websites cannot press it', async () => {
  const r = new Runner(tmp()), s = serve(r, 0); await new Promise(ok => s.once('listening', ok));
  const u = 'http://127.0.0.1:' + s.address().port;
  assert.equal((await fetch(u + '/stop', { method: 'POST' })).status, 403); assert.equal(r.desk.funds.post.halted, false);
  assert.equal((await fetch(u + '/stop', { method: 'POST', headers: { 'x-money-bot': '1' } })).status, 200); assert.equal(r.desk.funds.post.halted, true);
  assert.equal((await fetch(u + '/../data/desk.json')).status, 404); s.close(); s.closeAllConnections();
});
test('nothing in this app can place a real order', () => {
  for (const f of ['engine.js', 'feed.js', 'desk.js', 'debate.js', 'app.js', 'pull.py', 'scribe.py']) {
    const p = path.join(__dirname, '..', f); if (!fs.existsSync(p)) continue;
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /hyperliquid\.exchange|eth_account|secret_key|private_key|\/exchange/i, f);
  }
});
