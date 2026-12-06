// LongTail Backtester — UI logic. Talks only to this server's /api/* proxy,
// so a CoinGecko key (if configured) never reaches the browser.
import { runBacktest, compareLpPools, STRATEGIES, DEFAULT_PARAMS } from './backtest.js';

const $ = (id) => document.getElementById(id);
const fmt$ = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtPct = (n) => (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
const fmtDate = (t) => new Date(t).toISOString().slice(0, 10);

let candles = [];
let pools = [];
let dataSource = 'none';
let dataNote = '';

function setBadge() {
  const b = $('dataBadge');
  if (dataSource === 'coingecko-onchain-live' || dataSource === 'coingecko-market-chart-live') {
    b.textContent = '● LIVE — CoinGecko API';
    b.className = 'badge badge-live';
  } else if (dataSource === 'sample') {
    b.textContent = '● SAMPLE DATA — no CoinGecko key';
    b.className = 'badge badge-warn';
  } else {
    b.textContent = 'CHECKING DATA SOURCE…';
    b.className = 'badge badge-warn';
  }
}

async function checkStatus() {
  try {
    const r = await fetch('/api/status');
    const s = await r.json();
    if (!s.keyConfigured) {
      $('loadStatus').textContent = 'No CoinGecko API key on this server — onchain endpoints will use labelled SAMPLE data; SOL market chart stays live.';
    }
  } catch { /* status is informational only */ }
}

function renderPools() {
  const sel = $('poolSelect');
  sel.innerHTML = '';
  pools.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} — ${p.dex} (${p.status})`;
    sel.appendChild(opt);
  });
  const tb = document.querySelector('#poolsTable tbody');
  tb.innerHTML = '';
  let dead = 0;
  pools.forEach((p) => {
    if (p.status === 'dead') dead++;
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${p.name}</td><td>${p.dex}</td>
      <td class="num">${p.reserveUsd?.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) ?? '—'}</td>
      <td class="num">${p.volumeUsd24h?.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) ?? '—'}</td>
      <td><span class="${p.status === 'dead' ? 'tag-dead' : 'tag-alive'}">${p.status.toUpperCase()}</span></td>`;
    tb.appendChild(tr);
  });
  $('survivorNote').textContent = pools.length
    ? `${pools.length} pool(s) in universe, ${dead} flagged dead / low-liquidity. Dead pools are NOT deleted from this table — a backtest that only ever sees live pools is flattered by survivorship bias.`
    : '';
}

async function loadPools() {
  const token = $('tokenInput').value.trim();
  $('loadStatus').textContent = 'Loading pools from CoinGecko…';
  const r = await fetch(`/api/pools?token=${encodeURIComponent(token)}`);
  const data = await r.json();
  pools = data.pools || [];
  dataSource = data.source;
  dataNote = data.reason || '';
  renderPools();
  $('poolHint').textContent = data.source === 'sample'
    ? `SAMPLE pools — ${dataNote}` : `Live pools from CoinGecko onchain (${pools.length} found).`;
  $('loadStatus').textContent = data.source === 'sample'
    ? `SAMPLE pools loaded. ${dataNote}` : `${pools.length} live pools loaded.`;
  setBadge();
  if (pools.length) await loadOhlcv();
}

async function loadOhlcv() {
  const poolId = $('poolSelect').value;
  const days = Number($('daysSelect').value);
  const pool = pools.find((p) => p.id === poolId);
  $('loadStatus').textContent = `Loading OHLCV for ${pool?.name || poolId}…`;
  const r = await fetch(`/api/ohlcv?pool=${encodeURIComponent(poolId)}&aggregate=day&limit=${days}`);
  const data = await r.json();
  candles = data.candles || [];
  dataSource = data.source;
  dataNote = data.reason || '';
  $('loadStatus').textContent = data.source === 'sample'
    ? `SAMPLE OHLCV: ${candles.length} daily candles. ${dataNote}`
    : `LIVE OHLCV: ${candles.length} daily candles from CoinGecko onchain.`;
  setBadge();
}

async function loadSolChart() {
  const days = Number($('daysSelect').value);
  $('loadStatus').textContent = 'Loading live SOL market chart from CoinGecko (no key needed)…';
  const r = await fetch(`/api/market-chart?coin=solana&days=${days}`);
  const data = await r.json();
  candles = data.candles || [];
  dataSource = data.source;
  dataNote = data.reason || '';
  // Show the SOL market chart as its own one-row universe so LP + pools stay coherent.
  pools = [{ id: 'sol-market-chart', name: 'SOL / USD (market chart)', dex: 'CoinGecko', feePct: 0.25, reserveUsd: null, volumeUsd24h: null, status: 'alive' }];
  renderPools();
  $('loadStatus').textContent = data.source === 'coingecko-market-chart-live'
    ? `LIVE: ${candles.length} daily candles from CoinGecko market chart (SOL).`
    : `SAMPLE fallback: ${dataNote}`;
  setBadge();
}

function params() {
  return {
    strategy: $('strategySelect').value,
    lookback: Number($('lookbackInput').value),
    thresholdPct: Number($('thresholdInput').value),
    takeProfitPct: Number($('tpInput').value),
    stopLossPct: Number($('slInput').value),
    feePct: Number($('feeInput').value),
    slippagePct: Number($('slipInput').value),
    positionPct: Number($('posInput').value),
    initialCapital: Number($('capitalInput').value),
  };
}

function run() {
  if (!candles.length) { $('loadStatus').textContent = 'Load pool data first.'; return; }
  const p = params();
  const { trades, equityCurve, stats } = runBacktest(candles, p);
  $('noResults').classList.add('hidden');
  $('results').classList.remove('hidden');

  const stat = (k, v, cls = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;
  $('statsGrid').innerHTML =
    stat('Total return', fmtPct(stats.totalReturnPct), stats.totalReturnPct >= 0 ? 'pos' : 'neg') +
    stat('Buy & hold', fmtPct(stats.buyHoldReturnPct), stats.buyHoldReturnPct >= 0 ? 'pos' : 'neg') +
    stat('Alpha vs buy & hold', fmtPct(stats.alphaVsBuyHoldPct), stats.alphaVsBuyHoldPct >= 0 ? 'pos' : 'neg') +
    stat('Trades', String(stats.numTrades)) +
    stat('Win rate', `${stats.winRatePct.toFixed(0)}% (${stats.wins}W / ${stats.losses}L)`) +
    stat('Max drawdown', `-${stats.maxDrawdownPct.toFixed(2)}%`, 'neg') +
    stat('Sharpe (daily, ann.)', stats.sharpe.toFixed(2)) +
    stat('Final equity', fmt$(stats.finalEquity)) +
    stat('Fees paid', fmt$(stats.totalFees), 'neg') +
    stat('Slippage paid', fmt$(stats.totalSlippage), 'neg');
  $('assumptionsLine').textContent =
    `Assumptions shown with every result — fee ${stats.feePct}% per side, slippage ${stats.slippagePct}% per fill, ` +
    `position ${p.positionPct}% of equity, starting capital ${fmt$(p.initialCapital)}. ` +
    `Total costs: ${fmt$(stats.totalFees + stats.totalSlippage)} (${fmt$(stats.totalFees)} fees + ${fmt$(stats.totalSlippage)} slippage). ` +
    `Data: ${dataSource === 'sample' ? 'SAMPLE — not real market data' : 'LIVE CoinGecko'}.`;

  drawChart(equityCurve, candles, p.initialCapital);

  const tb = document.querySelector('#tradesTable tbody');
  tb.innerHTML = '';
  trades.forEach((t) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${fmtDate(t.entryTime)}</td><td>${fmtDate(t.exitTime)}</td>
      <td class="num">$${t.entryPrice.toFixed(4)}</td><td class="num">$${t.exitPrice.toFixed(4)}</td>
      <td class="num">${t.qty.toFixed(4)}</td><td>${t.reason}</td>
      <td class="num">${fmt$(t.fee)}</td><td class="num">${fmt$(t.slippage)}</td>
      <td class="num ${t.pnl >= 0 ? 'pos' : 'neg'}">${fmt$(t.pnl)} (${fmtPct(t.pnlPct)})</td>`;
    tb.appendChild(tr);
  });
  $('noTrades').classList.toggle('hidden', trades.length > 0);

  // LP comparison over the same window.
  const lp = compareLpPools(
    pools.filter((x) => x.reserveUsd != null),
    candles[0].c, candles[candles.length - 1].c, candles.length, 1000,
  );
  const ltb = document.querySelector('#lpTable tbody');
  ltb.innerHTML = '';
  lp.forEach((x) => {
    const tr = document.createElement('tr');
    const verdict = !x.alive ? 'DEAD — earns $0 fees' : x.netLpReturnPct >= 0 ? 'Fees beat IL' : 'IL eats the fees';
    tr.innerHTML = `<td>${x.name}</td><td class="num">${x.feePct ?? '—'}%</td>
      <td class="num">${fmt$(x.feeIncomeUsd)}</td>
      <td class="num ${x.impermanentLossPct <= 0 ? 'neg' : ''}">${fmtPct(x.impermanentLossPct)} (${fmt$(x.impermanentLossUsd)})</td>
      <td class="num ${x.netLpReturnPct >= 0 ? 'pos' : 'neg'}">${fmtPct(x.netLpReturnPct)} (${fmt$(x.netLpReturnUsd)})</td>
      <td>${verdict}</td>`;
    ltb.appendChild(tr);
  });
  if (!lp.length) ltb.innerHTML = '<tr><td colspan="6" class="muted">No pools with reserve data in this universe.</td></tr>';
}

function drawChart(equityCurve, priceCandles, initialCapital) {
  const cv = $('equityChart');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (equityCurve.length < 2) return;
  // Buy-and-hold equity line, same starting capital.
  const bh = priceCandles.map((c) => (c.c / priceCandles[0].c) * initialCapital);
  const all = [...equityCurve.map((e) => e.equity), ...bh, initialCapital];
  const min = Math.min(...all), max = Math.max(...all);
  const pad = (max - min) * 0.1 || 1;
  const y = (v) => H - 20 - ((v - min + pad) / (max - min + 2 * pad)) * (H - 40);
  const x = (i, n) => 10 + (i / (n - 1)) * (W - 20);
  const line = (vals, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    vals.forEach((v, i) => { const px = x(i, vals.length), py = y(v); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    ctx.stroke();
  };
  ctx.strokeStyle = '#2c2c34'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(10, y(initialCapital)); ctx.lineTo(W - 10, y(initialCapital)); ctx.stroke();
  line(bh, '#9a978f', 1.5);
  line(equityCurve.map((e) => e.equity), '#ff7a1a', 2.5);
  ctx.fillStyle = '#9a978f'; ctx.font = '12px sans-serif';
  ctx.fillText('— buy & hold (grey)', 14, 18);
  ctx.fillStyle = '#ff7a1a';
  ctx.fillText('— strategy equity (orange)', 170, 18);
}

// --- Solana: read-only wallet connect (Phantom / window.solana) ---
async function connectWallet() {
  const provider = window.solana;
  if (!provider?.isPhantom) {
    alert('No Solana wallet detected in this browser. Install Phantom, or use the on-chain check below — it needs no wallet.');
    return;
  }
  try {
    const { publicKey } = await provider.connect({ onlyIfTrusted: false });
    const addr = publicKey.toString();
    $('walletAddr').textContent = addr;
    $('walletPanel').classList.remove('hidden');
    $('walletBtn').textContent = 'Wallet connected';
    const r = await fetch(`/api/solana/balance?address=${encodeURIComponent(addr)}`);
    const d = await r.json();
    $('walletBal').textContent = d.result?.value != null ? `${(d.result.value / 1e9).toFixed(4)} SOL` : 'unavailable';
  } catch (e) { alert(`Wallet connect failed: ${e.message}`); }
}

async function inspectAccount() {
  const addr = $('accountInput').value.trim() || $('poolSelect').value;
  if (!addr || addr.startsWith('SAMPLE')) { $('accountOut').textContent = 'Enter a real Solana account / pool address first (sample pool ids are not on-chain).'; return; }
  $('accountOut').textContent = 'Querying Solana mainnet RPC…';
  const r = await fetch(`/api/solana/account?address=${encodeURIComponent(addr)}`);
  const d = await r.json();
  const info = d.result?.value;
  $('accountOut').textContent = info
    ? `Owner program: ${info.owner}\nLamports: ${info.lamports} (${(info.lamports / 1e9).toFixed(6)} SOL)\nExecutable: ${info.executable}\nData length: ${info.data ? info.data[0]?.length ?? 'parsed' : '—'} bytes\nRPC: ${d.rpc} (${d.source})`
    : `No account found or RPC error: ${JSON.stringify(d.error || d)}`;
}

$('strategySelect').addEventListener('change', () => {
  const s = STRATEGIES[$('strategySelect').value];
  $('strategyDesc').textContent = s.desc;
});
$('loadBtn').addEventListener('click', loadPools);
$('poolSelect').addEventListener('change', loadOhlcv);
$('useSolChartBtn').addEventListener('click', loadSolChart);
$('runBtn').addEventListener('click', run);
$('walletBtn').addEventListener('click', connectWallet);
$('walletDisconnect').addEventListener('click', () => {
  window.solana?.disconnect?.(); $('walletPanel').classList.add('hidden'); $('walletBtn').textContent = 'Connect Solana wallet';
});
$('accountBtn').addEventListener('click', inspectAccount);

$('strategyDesc').textContent = STRATEGIES.momentum.desc;
checkStatus();
loadPools();
