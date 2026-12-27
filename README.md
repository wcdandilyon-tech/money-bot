# Money bot

A practice trading desk. Nine small bots watch crypto, stocks and gold on Hyperliquid, argue
ideas down, and trade **pretend money** on real prices. Nothing in this app can place a real
order: there is no wallet, no key and no order code.

    HUNTER / ORACLE / MINER -> GUARD -> JUDGE -> BANKER -> SNIPER -> SCRIBE

| Bot | Rule | Where |
|---|---|---|
| Scouts | S = (volume z + buyer share + trend) / 3. Above 0.70 send, below 0.40 drop, otherwise wait | `rate` in `engine.js` |
| GUARD | E = p × win − (1 − p) × loss, after costs. 0 or less is a kill. Needs 20 finished ideas first | `guard` |
| JUDGE | A quick checklist, then a bull v bear debate by TradingAgents. Unsure is a kill | `judge`, `debate.js` |
| BANKER | Whole balance × 10, stop 0.3% from entry, one trade per market, writes the ticket | `banker` |
| SNIPER | Orders only when market, side, size and stop match the ticket, else tells BOSS | `sniper` |
| SCRIBE | Logs everything, copies fills to ai-hedge-fund's paper broker, writes a daily report | `scribe.py`, `desk.js` |
| BOSS | Runs the loop, stops the desk | `step`, `desk.js` |

A second fund, "Careful", trades the same prices with about 1% at risk per trade, for comparison.

## Run it

It needs a computer that stays on, with Python 3.11+ and Node 22+.

    ./start.sh

Then open http://127.0.0.1:8787. Ctrl+C stops everything. Opening `index.html` directly shows a
demo with made-up prices.

**JUDGE needs a model key, and until it has one it kills every idea.** Install TradingAgents
(`npm i -g @tauric/tradingagents`), run `tradingagents` once and connect a provider. Each debate
costs model money. The limit is 20 a day; change it with `MAX_DEBATES_PER_DAY`.

## Files it writes, in `data/`

- `pulls.jsonl`: every reading, one line a minute
- `journal.jsonl`: every idea, kill and trade, with time and reason
- `fills.jsonl` and `paper/`: practice fills, and ai-hedge-fund's copy of the books
- `reports/`: one report a day (UTC)
- `desk.json`: where the desk left off

## Good to know

- Buy and sell volume is added up live from the trade stream, so it takes an hour to cover a full hour.
- The score's three parts are squeezed onto a 0 to 1 scale, and shorts use the mirror image. Both are this app's reading of the formula.
- Fees are assumptions, at the top of `engine.js`. Check them against the exchange's real ones.
- Trading at 10x can lose most of a balance quickly. A good practice week does not show that real money would do the same.

## Checks

    node --test
    .venv/bin/python test/test_pull.py
