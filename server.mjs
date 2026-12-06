// LongTail Backtester — tiny zero-dependency Node server.
// Serves the static UI and proxies CoinGecko + Solana RPC so an API key
// (when present) never leaves the server. No key is required to run:
// without a key the public /coins/* endpoints still work live, and the
// onchain endpoints fall back to clearly-labelled SAMPLE data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const SAMPLE = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'sample-data.json'), 'utf8'));

const DEMO_KEY = process.env.COINGECKO_DEMO_API_KEY || '';
const PRO_KEY = process.env.COINGECKO_API_KEY || '';
// Pro key -> pro-api host. Demo key -> public host with demo header. No key -> public host, no header.
const CG_BASE = PRO_KEY
  ? 'https://pro-api.coingecko.com/api/v3'
  : 'https://api.coingecko.com/api/v3';
const CG_HEADERS = PRO_KEY
  ? { 'x-cg-pro-api-key': PRO_KEY }
  : DEMO_KEY
    ? { 'x-cg-demo-api-key': DEMO_KEY }
    : {};
const KEY_CONFIGURED = Boolean(PRO_KEY || DEMO_KEY);
const SOLANA_RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';

const cache = new Map(); // url -> { at, body, status }
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  return fn().then((v) => { cache.set(key, { at: Date.now(), value: v }); return v; });
}

async function cg(path) {
  const res = await fetch(`${CG_BASE}${path}`, { headers: { accept: 'application/json', ...CG_HEADERS } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* upstream returned non-JSON */ }
  return { status: res.status, json, raw: text };
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (url.pathname === '/api/status') {
      return sendJson(res, 200, {
        keyConfigured: KEY_CONFIGURED,
        keyType: PRO_KEY ? 'pro' : DEMO_KEY ? 'demo' : 'none',
        cgBase: CG_BASE.replace('https://', ''),
        note: KEY_CONFIGURED
          ? 'CoinGecko API key configured on the server (never sent to the browser).'
          : 'No CoinGecko API key. Public /coins/* endpoints work live; onchain endpoints return 401 without a key and the app falls back to labelled SAMPLE data. Claim the free Analyst key by 12 Dec 2026.',
      });
    }

    // --- CoinGecko: pools for a Solana token ---
    if (url.pathname === '/api/pools') {
      const token = url.searchParams.get('token');
      if (!token) return sendJson(res, 400, { error: 'missing ?token=<solana mint address>' });
      const data = await cached(`pools:${token}`, 60_000, async () => {
        const r = await cg(`/onchain/networks/solana/tokens/${encodeURIComponent(token)}/pools?include=base_token,quote_token`);
        if (r.status === 200 && Array.isArray(r.json?.data)) {
          return {
            source: 'coingecko-onchain-live',
            pools: r.json.data.map((d) => {
              const a = d.attributes || {};
              const reserve = Number(a.reserve_in_usd ?? 0);
              const vol = Number(a.volume_usd?.h24 ?? 0);
              return {
                id: d.id, name: a.name, dex: d.relationships?.dex?.data?.id || 'unknown',
                feePct: null, reserveUsd: reserve, volumeUsd24h: vol,
                status: reserve < 1000 || vol <= 0 ? 'dead' : 'alive',
                poolAddress: a.address,
              };
            }),
          };
        }
        // 401 (no key) / 429 / any upstream failure -> honest labelled fallback.
        return {
          source: 'sample',
          reason: r.status === 401
            ? 'CoinGecko onchain endpoints require an API key (401 without one). Set COINGECKO_API_KEY or COINGECKO_DEMO_API_KEY and restart.'
            : `CoinGecko onchain request failed (HTTP ${r.status}).`,
          pools: SAMPLE.pools,
        };
      });
      return sendJson(res, 200, data);
    }

    // --- CoinGecko: pool OHLCV ---
    if (url.pathname === '/api/ohlcv') {
      const pool = url.searchParams.get('pool');
      const aggregate = url.searchParams.get('aggregate') || 'day';
      const limit = Number(url.searchParams.get('limit') || 90);
      if (!pool) return sendJson(res, 400, { error: 'missing ?pool=<pool address>' });
      if (pool.startsWith('SAMPLE-')) {
        return sendJson(res, 200, { source: 'sample', candles: SAMPLE.candles.slice(-limit), pool });
      }
      const data = await cached(`ohlcv:${pool}:${aggregate}:${limit}`, 60_000, async () => {
        const r = await cg(`/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv?aggregate=${aggregate}&limit=${limit}`);
        const list = r.json?.data?.attributes?.ohlcv_list;
        if (r.status === 200 && Array.isArray(list)) {
          return {
            source: 'coingecko-onchain-live',
            candles: list.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })),
          };
        }
        return {
          source: 'sample',
          reason: r.status === 401
            ? 'CoinGecko onchain endpoints require an API key (401 without one).'
            : `CoinGecko OHLCV request failed (HTTP ${r.status}).`,
          candles: SAMPLE.candles.slice(-limit),
        };
      });
      return sendJson(res, 200, data);
    }

    // --- CoinGecko: live market chart, works WITHOUT a key (public endpoint) ---
    if (url.pathname === '/api/market-chart') {
      const coin = url.searchParams.get('coin') || 'solana';
      const days = Number(url.searchParams.get('days') || 30);
      const data = await cached(`chart:${coin}:${days}`, 60_000, async () => {
        const r = await cg(`/coins/${encodeURIComponent(coin)}/market_chart?vs_currency=usd&days=${days}`);
        if (r.status === 200 && Array.isArray(r.json?.prices)) {
          const prices = r.json.prices;
          // Convert hourly price points into daily candles.
          const byDay = new Map();
          for (const [t, price] of prices) {
            const day = new Date(t).toISOString().slice(0, 10);
            const d = byDay.get(day) || { t, o: price, h: price, l: price, c: price, v: 0 };
            d.h = Math.max(d.h, price); d.l = Math.min(d.l, price); d.c = price;
            byDay.set(day, d);
          }
          return { source: 'coingecko-market-chart-live', coin, candles: [...byDay.values()] };
        }
        return { source: 'sample', reason: `CoinGecko market_chart failed (HTTP ${r.status}).`, candles: SAMPLE.candles.slice(-days) };
      });
      return sendJson(res, 200, data);
    }

    // --- Solana RPC passthrough (public RPC, no key) ---
    if (url.pathname === '/api/solana/account' || url.pathname === '/api/solana/balance') {
      const address = url.searchParams.get('address');
      if (!address) return sendJson(res, 400, { error: 'missing ?address=' });
      const method = url.pathname.endsWith('/balance') ? 'getBalance' : 'getAccountInfo';
      const params = method === 'getBalance' ? [address] : [address, { encoding: 'jsonParsed' }];
      const r = await fetch(SOLANA_RPC, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const json = await r.json();
      return sendJson(res, 200, { source: 'solana-rpc-live', rpc: SOLANA_RPC, result: json.result ?? null, error: json.error ?? null });
    }

    // --- Static files ---
    let file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const filePath = path.join(PUBLIC, file);
    if (!filePath.startsWith(PUBLIC) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, () => {
  console.log(`LongTail Backtester running at http://localhost:${PORT}`);
  console.log(`CoinGecko base: ${CG_BASE} | key configured: ${KEY_CONFIGURED}`);
});
