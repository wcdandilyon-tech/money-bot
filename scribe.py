"""SCRIBE's second book: copies every practice fill into ai-hedge-fund's paper broker.

ai-hedge-fund deals in whole shares, and these trades are often a fraction of one, so one
"share" in its book is a millionth of a coin or share, priced to match.
The book is rebuilt from data/fills.jsonl on every start, so a crash can't count a fill twice.
"""
import json, os, sys, time
from pathlib import Path

from hedge_fund.brokers import Order, PaperBroker

DATA = Path(__file__).resolve().parent / "data"
UNIT = 1_000_000


class Books:
    def __init__(self, folder, start=1000.0):
        self.folder, self.start, self.brokers, self.seen, self.offset = Path(folder), start, {}, {}, 0

    def broker(self, fund):
        if fund not in self.brokers:
            path = self.folder / f"{fund}.json"
            path.unlink(missing_ok=True)
            self.brokers[fund] = PaperBroker.create(path, self.start)
        return self.brokers[fund]

    def add(self, x):
        b = self.broker(x["fund"])
        if x["n"] <= self.seen.get(x["fund"], 0):
            return
        self.seen[x["fund"]] = x["n"]
        qty = round(x["qty"] * UNIT)
        pos = b.positions().get(x["m"])
        held = pos.shares if pos else 0
        if held and abs(held + (qty if x["side"] == "buy" else -qty)) <= 5:
            qty = abs(held)  # the last piece closes the lot, with no rounding crumbs left behind
        if qty:
            fee = 1 + x["fee"] if x["side"] == "buy" else 1 - x["fee"]
            b.place_order(Order(ticker=x["m"], side=x["side"], quantity=qty, price=x["price"] * fee / UNIT))

    def read(self, path):
        if not path.exists():
            return
        with open(path, "rb") as f:
            f.seek(self.offset)
            for line in f:
                if not line.endswith(b"\n"):
                    break  # still being written
                self.offset += len(line)
                self.add(json.loads(line))


if __name__ == "__main__":
    books = Books(DATA / "paper")
    for fund in ("careful", "post"):
        books.broker(fund)
    while True:
        books.read(DATA / "fills.jsonl")
        if "--once" in sys.argv:
            break
        time.sleep(5)
