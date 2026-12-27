#!/bin/sh
# Starts everything: prices, paper book, desk and dashboard. Ctrl+C stops it all.
# Needs Python 3.11 or newer and Node 22 or newer. Practice money only.
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi
mkdir -p data
keep() { while :; do "$@" || true; sleep 5; done; }
trap 'trap - INT TERM EXIT; kill 0' INT TERM EXIT
keep .venv/bin/python pull.py &
keep .venv/bin/python scribe.py &
node desk.js
