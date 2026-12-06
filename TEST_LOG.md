# TEST_LOG — LongTail Backtester (Trading track)
Date: 2026-12-06 ~15:00 WIB (07:58–08:05 UTC). Environment: this VM, Node v24.22.1, no CoinGecko API key configured.

## 1. Unit tests — 7/7 pass
Command: `npm test` (runs `node --test test/backtest.test.mjs`)
- sample data is well-formed (90 candles, OHLC invariants, 3 pools incl. 1 dead)
- momentum backtest on sample data: trades exist, fees + slippage charged, equity reconciles
- all three strategies run without look-ahead violations
- flat market produces zero trades (a result, not a crash)
- stop-loss caps a losing trade (losses bounded by SL + fees/slippage)
- impermanent loss math: 0% at ratio 1, ~-5.7% at 2x
- LP comparison: dead pool earns $0 fees
Result: `pass 7, fail 0`.

## 2. Live CoinGecko data (direct, no key)
- `GET /simple/price?ids=solana` → `{"solana":{"usd":59.07}}`
- `GET /coins/markets?vs_currency=usd&ids=solana` → SOL $59.11, mcap $35.05B, 24h +2.39%
- `GET /coins/solana/market_chart?vs_currency=usd&days=7` → live hourly prices
- `GET /api/market-chart?coin=solana&days=30` (via our server) → `source: coingecko-market-chart-live`, 31 daily candles, first close $89.99, last close $59.21 (SOL fell ~-34% over the window — a crash window, good stress test)

## 3. Key finding: onchain endpoints require a key (verified, not assumed)
- `GET /onchain/networks/solana/tokens/So111.../pools` (no key) → HTTP 401:
  `{"error_code":401,"error_message":"Requests without API key are not allowed for this endpoint..."}`
- Same 401 for `/onchain/.../pools/{pool}/ohlcv` and `/onchain/simple/networks/solana/token_price/...`
- Consequence: the app's fallback chain (live onchain → live market chart → labelled SAMPLE) is not hypothetical; it is the actual behaviour today without a key. The server returns `source:"sample"` with the 401 reason, and the UI badge shows "SAMPLE DATA — no CoinGecko key". Sample data is never presented as live.
- With a key, set `COINGECKO_API_KEY` (pro host) or `COINGECKO_DEMO_API_KEY` (public host) and restart; the proxy sends the key as a header and the key never reaches the browser.

## 4. Server endpoints (running on :3000, verified via curl)
- `GET /api/status` → `keyConfigured:false, keyType:"none"`, honest note about the 401/fallback
- `GET /api/pools?token=So111...` → sample fallback, 3 pools (Raydium alive, Orca alive, PumpSwap dead, reserve $120, volume $0)
- `GET /api/ohlcv?pool=SAMPLE-raydium-sol-usdc&limit=5` → 5 sample daily candles
- `GET /api/market-chart?coin=solana&days=30` → LIVE, 31 candles (see §2)
- `GET /api/solana/account?address=So111...` → LIVE Solana RPC: wSOL mint, owner `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9S...`, lamports 1,938,999,914,401, slot 478106579
- Static: `index.html` 200 (7,605 bytes), `app.js` 200, `backtest.js` 200

## 5. End-to-end backtest on LIVE SOL data (30d, $1,000 start, fee 0.25%/side, slippage 0.30%/fill)
- momentum: **0.00%**, 0 trades (stayed out of a -34% crash — correctly did nothing), buy&hold -34.20%
- mean_reversion: **-17.33%**, 4 trades, win 25%, maxDD 21.60%, fees $17.60, slippage $21.12
- buy_dip: **-33.57%**, 7 trades, win 14%, maxDD 36.42%, fees $27.66, slippage $33.19
- LP comparison (same window, $1,000 stake): Raydium net -0.22%, Orca net +0.62%, dead PumpSwap net -2.15% with $0 fee income. IL -2.15% for all (same price move).

## 6. What was NOT verified here
- No browser screenshot: no Chromium/Firefox/Playwright in this subagent environment. The UI is plain static HTML/CSS/JS served by the same server that was verified above; a screenshot needs a browser run (parent agent can open http://localhost:3000 while the server runs).
- Wallet connect (Phantom `window.solana`) not tested — no wallet in this VM. Code path is read-only `connect()` + RPC `getBalance`; the Solana RPC path it depends on was verified live (§4).
- Live onchain OHLCV with a real API key not tested — no key exists yet. Claim the free Analyst key by 12 Dec 2026, then `COINGECKO_API_KEY=... npm start` and reload; the server will switch `source` to `coingecko-onchain-live` automatically.
- Server was stopped after verification (port 3000 closed). Start it again with `npm start`.
