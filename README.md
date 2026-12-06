# LongTail Backtester — Solana DEX strategy backtester without survivorship bias

**Track:** Long Tail: Trading & Financial Markets with CoinGecko Data (Superteam Earn, 1–15 Dec 2026)
**Lens:** Are the numbers right, and is the risk visible?

Test a trading rule on real Solana pool data *before* you ape it. Most backtests
quietly delete the pools that died — so the strategy only ever sees winners.
This one lists every pool CoinGecko returns for a token, flags the dead ones,
charges fees + slippage on every fill, and logs every trade with its reason.

## What it does

- **Pick a token / pool** — enter any Solana mint address; the app lists all its
  pools from CoinGecko, including dead / low-liquidity ones.
- **Pick a rule** — momentum, mean reversion, or buy-the-dip, with every
  parameter editable (lookback, threshold, take-profit, stop-loss, fee,
  slippage, position size, starting capital).
- **Run the backtest** — signals execute at the *next* candle open (no
  look-ahead); take-profit / stop-loss are checked on each candle's high/low.
- **Results, with costs attached** — total return vs buy & hold, alpha, win
  rate, max drawdown, Sharpe, final equity, **total fees and total slippage
  shown next to every result**, plus an equity-curve chart.
- **Decision log** — every trade: entry/exit time and price, quantity, reason,
  fee, slippage, P&L.
- **Survivorship-bias panel** — the full pool universe for the token, dead
  pools flagged, never silently deleted.
- **LP comparison** — for the same pair, compare 2–3 pools: estimated fee
  income (on a $1,000 stake over the window) vs impermanent loss from the
  start→end price move, net LP return, and a verdict. Dead pools earn $0.
- **Solana, for real** — connect a wallet (Phantom, read-only, never signs or
  sends anything) to see your address + SOL balance, and inspect any pool /
  token account straight from Solana mainnet RPC (owner program, lamports).

## CoinGecko API — the core data source

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/tokens/{address}/pools` | Pool universe for a token (incl. dead pools) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv?aggregate=day` | Daily OHLCV candles the backtest runs on |
| `GET /coins/{id}/market_chart?vs_currency=usd&days={n}` | Live SOL price chart — the no-key fallback |
| `GET /onchain/simple/networks/solana/token_price/{address}` | (wired in server proxy; price lookup) |

**Important, verified 6 Dec 2026:** CoinGecko's onchain endpoints now return
`401 "Requests without API key are not allowed for this endpoint"` with no key.
The public `/coins/*` endpoints still work keyless. So this app:

1. Tries the onchain endpoints first (live data when a key is configured).
2. Falls back to the live SOL market chart (real CoinGecko data, no key).
3. Falls back to clearly-labelled **SAMPLE** data (`public/sample-data.json`,
   a deterministic 90-day SOL/USDC series + 3 pools, one dead) only when the
   onchain API is unavailable. The UI badge always says **LIVE** or **SAMPLE** —
   sample data is never passed off as real.

## Solana use

- Wallet connect via Phantom (`window.solana`), read-only; balance read via
  Solana mainnet RPC `getBalance`.
- Pool/token account inspection via Solana RPC `getAccountInfo` (owner program,
  lamports) — no wallet needed.
- All pool price data is on-chain Solana DEX data from CoinGecko.

## How to run locally

```bash
cd trading-dex-backtester
npm install   # zero dependencies — installs nothing, just validates package.json
npm run dev   # or: npm start
# open http://localhost:3000
```

Node 18+ required. No build step, no bundler.

### With a CoinGecko API key (unlocks live pool OHLCV)

Claim the free Analyst key for the hackathon (form closes 12 Dec 2026, free
until 31 Dec), then:

```bash
# Pro key (pro-api host):
COINGECKO_API_KEY=your_key_here npm start
# or a demo key (public host):
COINGECKO_DEMO_API_KEY=your_key_here npm start
```

The key lives only on the server (`server.mjs` sends it as a header); it is
never sent to the browser and never printed. Without a key the app still runs
— live SOL chart + labelled sample pools.

Optional: `PORT=8080`, `SOLANA_RPC_URL=https://api.mainnet-beta.solana.com`.

### Sample token to try

- **wSOL** (default): `So11111111111111111111111111111111111111112`
- **BONK**: `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`
- Click **"Use live SOL market chart"** for a one-click live-data demo with no key.

## Verification (6 Dec 2026, local)

See `TEST_LOG.md`. Summary: `npm test` — 7/7 engine tests pass; live
CoinGecko calls verified (`/simple/price` SOL $59.07, `/coins/markets` SOL
$59.11, 7-day market chart live); onchain endpoints verified to return 401
without a key, which is exactly the case the SAMPLE fallback handles. Server
endpoints verified live via curl (see log).

## What's NOT in here

- No copied Builder Kit screener recipe — this is an original backtester built
  from scratch for this track (engine, server proxy, UI, LP math all original).
- No financial advice. Backtests are simulations; fees/slippage are
  assumptions you can edit, not guarantees.

## Project structure

```
server.mjs                 Zero-dep Node server + CoinGecko/Solana proxy
public/
  index.html               Single-page UI
  styles.css               Fierce dark theme (black/red/orange — no purple)
  app.js                   UI logic, chart, wallet connect
  backtest.js              Pure backtest engine (shared with tests)
  sample-data.json         Labelled SAMPLE fallback data
test/backtest.test.mjs     Engine unit tests (node:test, no deps)
```

Built 6 Dec 2026 by Spasysol (@solana-hits) for the Long Tail hackathon.
Market data: CoinGecko API. On-chain data: Solana.
