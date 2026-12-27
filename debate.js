// JUDGE's outside opinion: asks TradingAgents to argue the bull and the bear case.
//
// The original bull and bear agents were removed in TradingAgents 1.0, so this asks the current
// version to argue both sides. It needs a model key (see README). TradingAgents researches; it
// has no way to place an order. No clear PASS, for any reason, is a KILL.
'use strict';
const { execFile } = require('node:child_process');
const NAMES = { BTC: 'Bitcoin (BTC-USD)', ETH: 'Ethereum (ETH-USD)', SOL: 'Solana (SOL-USD)', SP500: 'the S&P 500 index (^GSPC)', GOLD: 'gold (GC=F)' };

function question(x) {
  const long = x.side > 0;
  return `A practice trading desk wants to ${long ? 'buy' : 'short'} ${NAMES[x.m] || x.m} near ${x.price}, to hold for minutes to hours, with a tight stop. `
    + `Argue the bull case, then the bear case, from current price action and news, each in at most three sentences. Then decide whether the ${long ? 'long' : 'short'} should go ahead. `
    + `If you are unsure, kill it. End with one last line and nothing after it, in exactly this form: "VERDICT: KILL - reason" or "VERDICT: PASS - reason", with a reason of one short sentence.`;
}

function read(text) {
  const all = [...String(text).matchAll(/^[\s*_>`"]*VERDICT:?[\s*_]*(KILL|PASS)\b[\s*_]*[-–—:]*\s*(.*)$/gim)];
  if (all.length !== 1) return { pass: false, why: 'the debate gave no clear answer' };
  return { pass: all[0][1].toUpperCase() === 'PASS', why: all[0][2].replace(/["*_`]+\s*$/, '').trim().slice(0, 200) || 'no reason given' };
}

function debate(idea, bin = process.env.TRADINGAGENTS_BIN || 'tradingagents') {
  return new Promise(done => {
    execFile(bin, ['-p', question(idea), '--limit', 'question.time=5m', '--limit', 'subagentsPerQuestion=2'],
      { timeout: 360000, maxBuffer: 8e6 }, (err, out, errout) => {
        if (!err) return done(read(out));
        const why = err.code === 'ENOENT' ? 'TradingAgents is not installed' : err.code === 2 ? 'TradingAgents has no model key yet' : err.killed || err.code === 3 ? 'the debate ran out of time' : 'the debate failed';
        console.error('debate:', why, String(errout).slice(0, 300));
        done({ pass: false, why });
      });
  });
}
module.exports = { debate, question, read };
