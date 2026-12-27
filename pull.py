"""Eyes: every 60 seconds, write what Hyperliquid shows for each market to data/pulls.jsonl.

Read only. It uses the SDK's Info class alone: no account, no key, and it never imports the part
of the SDK that can place orders.

Hyperliquid does not publish an hour of buy and sell volume, so this listens to every trade as
it happens and adds them up. `covered_min` says how many minutes that covers so far (60 = full).
"""
import json, os, sys, threading, time
from collections import deque

from hyperliquid.info import Info

MARKETS = {
    "HUNTER": {"BTC": "BTC", "ETH": "ETH", "SOL": "SOL"},
    "ORACLE": {k: "xyz:" + k for k in ("NVDA", "TSLA", "AAPL", "MU", "SP500")},
    "MINER": {"GOLD": "xyz:GOLD"},
}
COINS = {name: coin for group in MARKETS.values() for name, coin in group.items()}
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "pulls.jsonl")
MINUTE, HOUR = 60_000, 3_600_000


class Tape:
    """The last hour of trades per coin, kept as one buy and one sell total per minute."""

    def __init__(self):
        self.lock = threading.Lock()
        self.start = {}  # coin -> when we began seeing every trade
        self.rows = {coin: deque() for coin in COINS.values()}
        self.seen = {coin: deque(maxlen=2000) for coin in COINS.values()}

    def restart(self):
        with self.lock:
            self.start = {}
            for q in (*self.rows.values(), *self.seen.values()):
                q.clear()

    def add(self, msg):
        with self.lock:
            for x in msg.get("data", []):
                coin = x["coin"]
                if coin not in self.rows:
                    continue
                now = int(time.time() * 1000)
                began = self.start.setdefault(coin, now)
                # On connecting, Hyperliquid first resends some older trades. Skip those and repeats.
                if x["time"] < began - 5000 or x["tid"] in self.seen[coin]:
                    continue
                self.seen[coin].append(x["tid"])
                minute, usd = x["time"] // MINUTE, float(x["px"]) * float(x["sz"])
                rows = self.rows[coin]
                if not rows or rows[-1][0] < minute:
                    rows.append([minute, 0.0, 0.0])
                rows[-1][1 if x["side"] == "B" else 2] += usd  # B: the buyer was the one in a hurry

    def hour(self, coin, now):
        with self.lock:
            rows = self.rows[coin]
            while rows and rows[0][0] * MINUTE < now - HOUR:
                rows.popleft()
            began = self.start.get(coin)
            return sum(r[1] for r in rows), sum(r[2] for r in rows), min(60.0, (now - began) / MINUTE) if began else 0.0


def connect(tape):
    tape.restart()
    info = Info(perp_dexs=["", "xyz"], timeout=15)
    for coin in COINS.values():
        if coin in info.name_to_coin:
            info.subscribe({"type": "trades", "coin": coin}, tape.add)
    return info


def close(info):
    try:
        info.disconnect_websocket()
    except Exception:  # already gone
        pass


def bars(info, coin, start, now):
    raw = info.candles_snapshot(coin, "1m", start, now)
    return [{"t": k["t"], **{f: float(k[f]) for f in "ohlcv"}} for k in raw if k["T"] < now]


def pull(info, tape, last):
    """One reading of every market. `last` remembers the newest finished minute already written."""
    now = int(time.time() * 1000)
    ctx = {}
    for dex in ("", "xyz"):
        meta, values = info.post("/info", {"type": "metaAndAssetCtxs", "dex": dex})
        ctx.update({u["name"]: v for u, v in zip(meta["universe"], values)})
    out, newest = {}, {}
    for scout, group in MARKETS.items():
        for name, coin in group.items():
            if coin not in ctx:
                out[name] = {"scout": scout, "error": "Hyperliquid does not list this market"}
                continue
            # first time: 5 hours of history. After that the past hour, or further back after an outage.
            start = min(now - HOUR, last[name] + MINUTE) if name in last else now - 5 * HOUR
            got, c = bars(info, coin, start, now), ctx[coin]
            buy, sell, covered = tape.hour(coin, now)
            out[name] = {
                "scout": scout,
                "mid": float(c["midPx"] or c["markPx"]),
                "volume_1h": round(sum(b["v"] * b["c"] for b in got if b["t"] >= now - HOUR)),
                "buy_1h": round(buy), "sell_1h": round(sell),
                "buyer_share": round(buy / (buy + sell), 4) if buy + sell else None,
                "covered_min": round(covered, 1),
                "funding": float(c["funding"] or 0),
                "open_interest": float(c["openInterest"]),  # in coins or shares, not dollars
                "bars": [b for b in got if b["t"] > last.get(name, 0)],
            }
            if got:
                newest[name] = got[-1]["t"]
    return {"t": now, "markets": out}, newest


def main(limit=0):
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tape, info, last, count, due = Tape(), None, {}, 0, time.time()
    while not limit or count < limit:
        try:
            if info is None or not info.ws_manager.is_alive():
                if info is not None:
                    print("trade stream dropped, reconnecting", flush=True)
                    close(info)
                info = connect(tape)
                time.sleep(3)
            row, newest = pull(info, tape, last)
            with open(OUT, "a") as f:
                f.write(json.dumps(row, separators=(",", ":")) + "\n")
            last.update(newest)  # only once it is safely written
            count += 1
            good = [n for n, m in row["markets"].items() if "error" not in m]
            print(f"pull {count}: {len(good)} of {len(COINS)} markets", flush=True)
        except Exception as e:  # keep going: the next pull asks again for what this one missed
            print(f"pull failed, trying again in a minute: {type(e).__name__}: {str(e)[:200]}", flush=True)
        due = max(due + 60, time.time() + 1)
        if not limit or count < limit:
            time.sleep(max(0, due - time.time()))
    close(info)


if __name__ == "__main__":
    try:
        main(int(sys.argv[1]) if len(sys.argv) > 1 else 0)
    except KeyboardInterrupt:
        pass
    os._exit(0)  # the SDK's stream threads would otherwise keep the program open
