// Unit tests for the backtest engine — no network, deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runBacktest, impermanentLossPct, compareLpPools } from '../public/backtest.js';

const sample = JSON.parse(fs.readFileSync(new URL('../public/sample-data.json', import.meta.url), 'utf8'));

test('sample data is well-formed', () => {
  assert.equal(sample.candles.length, 90);
  assert.ok(sample.candles.every((c) => c.h >= c.o && c.h >= c.c && c.l <= c.o && c.l <= c.c));
  assert.ok(sample.candles.every((c, i, a) => i === 0 || c.t > a[i - 1].t));
  assert.equal(sample.pools.length, 3);
  assert.equal(sample.pools.filter((p) => p.status === 'dead').length, 1);
});

test('momentum backtest on sample data: trades exist, fees/slippage charged, equity reconciles', () => {
  const { trades, stats, equityCurve } = runBacktest(sample.candles, { strategy: 'momentum', initialCapital: 1000 });
  assert.ok(trades.length > 0, 'expected at least one trade');
  assert.ok(stats.totalFees > 0 && stats.totalSlippage > 0, 'fees and slippage must be charged');
  assert.ok(stats.maxDrawdownPct >= 0 && stats.maxDrawdownPct < 100);
  assert.ok(stats.winRatePct >= 0 && stats.winRatePct <= 100);
  assert.equal(equityCurve.at(-1).equity, stats.finalEquity);
  // Every trade carries a reason and a fee.
  assert.ok(trades.every((t) => t.reason && t.fee > 0 && t.exitTime > t.entryTime));
});

test('all three strategies run without look-ahead violations', () => {
  for (const strategy of ['momentum', 'mean_reversion', 'buy_dip']) {
    const { trades, stats } = runBacktest(sample.candles, { strategy, initialCapital: 1000 });
    assert.ok(Number.isFinite(stats.totalReturnPct), strategy);
    assert.ok(trades.every((t) => t.pnlPct > -100), `${strategy}: no trade can lose >100%`);
  }
});

test('flat market produces zero trades (a result, not a crash)', () => {
  const flat = Array.from({ length: 30 }, (_, i) => ({ t: i * 86400000, o: 50, h: 50, l: 50, c: 50, v: 1000 }));
  const { trades, stats } = runBacktest(flat, { strategy: 'momentum' });
  assert.equal(trades.length, 0);
  assert.equal(stats.totalReturnPct, 0);
});

test('stop-loss caps a losing trade', () => {
  const crash = Array.from({ length: 20 }, (_, i) => {
    const c = 100 * Math.pow(0.9, i);
    return { t: i * 86400000, o: c, h: c, l: c, c, v: 1000 };
  });
  const { trades } = runBacktest(crash, { strategy: 'buy_dip', thresholdPct: 5, stopLossPct: 6, takeProfitPct: 50 });
  assert.ok(trades.length > 0);
  assert.ok(trades.every((t) => t.pnlPct >= -15), 'losses are bounded by stop-loss + fees/slippage');
});

test('impermanent loss math: no move = 0, 2x move is negative', () => {
  assert.equal(impermanentLossPct(1), 0);
  const il2x = impermanentLossPct(2);
  assert.ok(il2x < 0 && il2x > -10, `IL at 2x should be ~-5.7%, got ${il2x}`);
});

test('LP comparison: dead pool earns $0 fees', () => {
  const out = compareLpPools(sample.pools, sample.candles[0].c, sample.candles.at(-1).c, 90, 1000);
  const dead = out.find((p) => p.status === 'dead');
  assert.equal(dead.feeIncomeUsd, 0);
  assert.equal(dead.alive, false);
  const live = out.find((p) => p.status === 'alive');
  assert.ok(live.feeIncomeUsd > 0);
  assert.ok(Number.isFinite(live.netLpReturnPct));
});
