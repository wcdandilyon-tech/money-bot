import sys, time, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import pull


class FakeInfo:
    def __init__(self): self.asked = []
    def post(self, _, q):
        names = ["BTC", "ETH", "SOL"] if q["dex"] == "" else ["xyz:" + k for k in ("NVDA", "TSLA", "AAPL", "SP500", "GOLD")]
        return [{"universe": [{"name": n} for n in names]}, [{"midPx": None, "markPx": "10", "funding": "0.00001", "openInterest": "5"}] * len(names)]
    def candles_snapshot(self, coin, interval, start, end):
        self.asked.append((coin, start))
        first = -(-start // 60000)
        return [{"t": m * 60000, "T": m * 60000 + 59999, "o": "1", "h": "2", "l": "1", "c": "2", "v": "3", "n": 1} for m in range(first, end // 60000 + 1)]


def trade(coin, side, tid, ms, px="10", sz="1"): return {"coin": coin, "side": side, "tid": tid, "time": ms, "px": px, "sz": sz}


class Pull(unittest.TestCase):
    def test_reading(self):
        tape, now = pull.Tape(), int(time.time() * 1000)
        tape.add({"data": [trade("BTC", "B", 1, now), trade("BTC", "B", 1, now), trade("BTC", "A", 2, now, sz="3"), trade("BTC", "B", 3, now - 60000)]})
        info, last = FakeInfo(), {}
        row, newest = pull.pull(info, tape, last)
        btc = row["markets"]["BTC"]
        self.assertEqual((btc["buy_1h"], btc["sell_1h"], btc["buyer_share"], btc["mid"]), (10, 30, 0.25, 10))
        self.assertIn(btc["volume_1h"], (354, 360))
        self.assertIn(len(btc["bars"]), (299, 300))
        self.assertTrue(all(b["t"] + 60000 <= row["t"] for b in btc["bars"]))
        self.assertIn("error", row["markets"]["MU"])
        self.assertIsNone(row["markets"]["ETH"]["buyer_share"])
        last.update(newest)
        again, _ = pull.pull(info, tape, last)
        self.assertLessEqual(len(again["markets"]["BTC"]["bars"]), 1)
        last["BTC"] -= 90 * 60000  # after an outage it goes back for what it missed
        self.assertGreaterEqual(len(pull.pull(info, tape, last)[0]["markets"]["BTC"]["bars"]), 90)

    def test_old_trades_leave_the_hour(self):
        tape, now = pull.Tape(), int(time.time() * 1000)
        tape.add({"data": [trade("BTC", "B", 1, now)]})
        self.assertEqual(tape.hour("BTC", now + 2 * pull.HOUR)[0], 0)


if __name__ == "__main__":
    unittest.main()
