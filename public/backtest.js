// LongTail Backtester — pure backtest engine (no DOM, no network).
// Shared by the browser UI and the Node test suite.
// Candles: [{ t: epochMs, o, h, l, c, v }] sorted ascending by t.
// Prices are in USD per base token. All money math is in USD.

export const STRATEGIES = {
  momentum: {
    id: 'momentum',
    name: 'Momentum — ride the trend',
    desc: 'Buy when close crosses above its moving average, sell when it falls below. Trend-following; whipsaws in chop.',
  },
  mean_reversion: {
    id: 'mean_reversion',
    name: 'Mean reversion — buy the dip below the average',
    desc: 'Buy when close is threshold % below its moving average, sell when it comes back above (or TP / SL hits).',
  },
  buy_dip: {
    id: 'buy_dip',
    name: 'Buy the dip — buy a pullback from the recent high',
    desc: 'Buy after price has fallen threshold % from its lookback high, sell on take-profit / stop-loss.',
  },
};

export const DEFAULT_PARAMS = {
  strategy: 'momentum',
  lookback: 10,        // candles for SMA / recent high
  thresholdPct: 2.0,   // % band around SMA, or % dip from high
  takeProfitPct: 12.0, // % gain from entry -> sell
  stopLossPct: 6.0,    // % loss from entry -> sell
  feePct: 0.25,        // % of notional, per side (DEX fee + priority fee assumption)
  slippagePct: 0.30,   // % price worsening per fill, per side
  positionPct: 100,    // % of equity deployed per trade
  initialCapital: 1000,
};

function sma(values, i, n) {
  if (i + 1 < n) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) s += values[k];
  return s / n;
}

function recentHigh(values, i, n) {
  let h = -Infinity;
  for (let k = Math.max(0, i - n + 1); k <= i; k++) h = Math.max(h, values[k]);
  return h;
}

/**
 * Run a backtest. Returns { trades, equityCurve, stats }.
 * A trade is opened at the NEXT candle open after a signal (no look-ahead),
 * filled at open * (1 + slippage) on buys and open * (1 - slippage) on sells.
 * Fees are charged on notional, per side. TP/SL are checked on each candle's
 * high/low so intra-candle exits are not silently missed.
 */
export function runBacktest(candles, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const closes = candles.map((c) => c.c);
  const trades = [];
  const equityCurve = [];
  let cash = p.initialCapital;
  let position = null; // { qty, entryPrice, entryTime, entryReason, entryFee, entrySlippage }
  let equity = p.initialCapital;
  let peak = p.initialCapital;
  let maxDrawdownPct = 0;

  const openTrade = (candle, price, reason) => {
    const deploy = (cash * p.positionPct) / 100;
    if (deploy <= 0) return;
    const fee = (deploy * p.feePct) / 100;
    const slippageCost = (deploy * p.slippagePct) / 100;
    const qty = (deploy - fee - slippageCost) / price;
    position = { qty, entryPrice: price, entryTime: candle.t, entryReason: reason, entryFee: fee, entrySlippage: slippageCost };
    cash -= deploy;
  };

  const closeTrade = (candle, price, reason) => {
    if (!position) return;
    const gross = position.qty * price;
    const fee = (gross * p.feePct) / 100;
    const slippageCost = (gross * p.slippagePct) / 100;
    const net = gross - fee - slippageCost;
    cash += net;
    const pnl = net - (position.qty * position.entryPrice + position.entryFee + position.entrySlippage);
    trades.push({
      entryTime: position.entryTime,
      exitTime: candle.t,
      entryPrice: position.entryPrice,
      exitPrice: price,
      qty: position.qty,
      reason: `${position.entryReason} -> ${reason}`,
      entryReason: position.entryReason,
      exitReason: reason,
      fee: position.entryFee + fee,
      slippage: position.entrySlippage + slippageCost,
      pnl,
      pnlPct: (pnl / (position.qty * position.entryPrice)) * 100,
    });
    position = null;
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const avg = sma(closes, i, p.lookback);
    const high = recentHigh(closes, i, p.lookback);

    // 1) TP / SL check first, using this candle's range (intra-candle exit).
    if (position) {
      const tpPrice = position.entryPrice * (1 + p.takeProfitPct / 100);
      const slPrice = position.entryPrice * (1 - p.stopLossPct / 100);
      if (c.h >= tpPrice) closeTrade(c, tpPrice, `take-profit +${p.takeProfitPct}%`);
      else if (c.l <= slPrice) closeTrade(c, slPrice, `stop-loss -${p.stopLossPct}%`);
    }

    // 2) Strategy signal, executed at NEXT candle open (no look-ahead).
    // We decide here but fill at i+1 open; if this is the last candle, no fill.
    if (i + 1 < candles.length) {
      const next = candles[i + 1];
      let signal = null;
      if (avg !== null) {
        if (p.strategy === 'momentum') {
          if (!position && c.c > avg * (1 + p.thresholdPct / 100)) signal = 'buy';
          else if (position && c.c < avg * (1 - p.thresholdPct / 100)) signal = 'sell';
        } else if (p.strategy === 'mean_reversion') {
          if (!position && c.c < avg * (1 - p.thresholdPct / 100)) signal = 'buy';
          else if (position && c.c > avg * (1 + p.thresholdPct / 100)) signal = 'sell';
        }
      }
      if (p.strategy === 'buy_dip') {
        const dipPct = ((high - c.c) / high) * 100;
        if (!position && dipPct >= p.thresholdPct) signal = 'buy';
        else if (position && c.c >= position.entryPrice * (1 + p.takeProfitPct / 100)) signal = 'sell';
      }
      if (signal === 'buy' && !position) {
        const fill = next.o * (1 + p.slippagePct / 100);
        openTrade(next, fill, signalReason(p, c, avg, high));
      } else if (signal === 'sell' && position) {
        const fill = next.o * (1 - p.slippagePct / 100);
        closeTrade(next, fill, signalReason(p, c, avg, high));
      }
    }

    // 3) Mark-to-market equity + drawdown.
    const positionValue = position ? position.qty * c.c : 0;
    equity = cash + positionValue;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    equityCurve.push({ t: c.t, equity, price: c.c });
  }

  // Close any open position at the last close (marked as forced exit).
  if (position) {
    const last = candles[candles.length - 1];
    closeTrade(last, last.c * (1 - p.slippagePct / 100), 'end of data — forced exit');
    equity = cash;
    equityCurve.push({ t: last.t, equity, price: last.c });
  }

  const buyHoldReturn = candles.length > 1
    ? ((candles[candles.length - 1].c - candles[0].c) / candles[0].c) * 100 : 0;
  const totalReturn = ((equity - p.initialCapital) / p.initialCapital) * 100;
  const wins = trades.filter((t) => t.pnl > 0);
  const totalFees = trades.reduce((s, t) => s + t.fee, 0);
  const totalSlippage = trades.reduce((s, t) => s + t.slippage, 0);
  const grossWins = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLosses = Math.abs(trades.filter((t) => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0));

  // Daily-return Sharpe (risk-free 0), annualised on daily candles.
  const rets = [];
  for (let i = 1; i < equityCurve.length; i++) {
    if (equityCurve[i - 1].equity > 0) rets.push(equityCurve[i].equity / equityCurve[i - 1].equity - 1);
  }
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const sd = rets.length > 1
    ? Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1)) : 0;
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(365) : 0;

  return {
    trades,
    equityCurve,
    stats: {
      initialCapital: p.initialCapital,
      finalEquity: equity,
      totalReturnPct: totalReturn,
      buyHoldReturnPct: buyHoldReturn,
      alphaVsBuyHoldPct: totalReturn - buyHoldReturn,
      numTrades: trades.length,
      winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
      wins: wins.length,
      losses: trades.length - wins.length,
      maxDrawdownPct,
      sharpe,
      totalFees,
      totalSlippage,
      avgTradePnl: trades.length ? trades.reduce((s, t) => s + t.pnl, 0) / trades.length : 0,
      profitFactor: grossLosses > 0 ? grossWins / grossLosses : (grossWins > 0 ? Infinity : 0),
      feePct: p.feePct,
      slippagePct: p.slippagePct,
    },
  };
}

function signalReason(p, candle, avg, high) {
  if (p.strategy === 'momentum') return `close $${candle.c.toFixed(4)} above SMA(${p.lookback}) $${avg?.toFixed(4)}`;
  if (p.strategy === 'mean_reversion') return `close $${candle.c.toFixed(4)} below SMA(${p.lookback}) $${avg?.toFixed(4)} by ${p.thresholdPct}%`;
  const dip = ((high - candle.c) / high) * 100;
  return `dip ${dip.toFixed(1)}% from recent high $${high.toFixed(4)}`;
}

/** Impermanent loss for a 2-asset 50/50 pool, price ratio r = end/start. */
export function impermanentLossPct(priceRatio) {
  if (priceRatio <= 0) return 0;
  return (2 * Math.sqrt(priceRatio) / (1 + priceRatio) - 1) * 100;
}

/** Compare pools for LP: fee income estimate vs IL, for a fixed LP stake. */
export function compareLpPools(pools, startPrice, endPrice, days, lpStakeUsd = 1000) {
  const r = endPrice / startPrice;
  const ilPct = impermanentLossPct(r);
  return pools.map((pool) => {
    const volume24h = pool.volumeUsd24h ?? 0;
    const feeRate = (pool.feePct ?? 0.25) / 100;
    const liquidity = pool.reserveUsd ?? 0;
    const share = liquidity > 0 ? lpStakeUsd / liquidity : 0;
    const feeIncome = volume24h * feeRate * share * days;
    const ilUsd = (lpStakeUsd * ilPct) / 100;
    return {
      ...pool,
      feeIncomeUsd: feeIncome,
      impermanentLossPct: ilPct,
      impermanentLossUsd: ilUsd,
      netLpReturnUsd: feeIncome + ilUsd,
      netLpReturnPct: ((feeIncome + ilUsd) / lpStakeUsd) * 100,
      alive: (pool.reserveUsd ?? 0) > 1000 && (pool.volumeUsd24h ?? 0) > 0,
    };
  });
}
