/**
 * ACF price signer.
 *
 * Runs on its own machine with its own signing key and its own Twelve Data key. It fetches prices
 * itself and signs only what it observed. It has no endpoint that accepts a price: the backend can
 * ask "what is XAU now?" but can never tell it what to sign.
 *
 *   GET /health            liveness
 *   GET /v1/info           signer address, chain, engine, assets
 *   GET /v1/price/:asset   a signed report of this signer's own latest price
 *   GET /v1/prices?assets=XAU,BTC   signed reports for up to 100 assets in one request
 *   Both accept ?maxAge=N (2-60 s): fetch a fresher quote if the cached one is older.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { privateKeyToAccount } from 'viem/accounts';
import { ASSETS } from './assets.ts';
import { loadConfig } from './config.ts';
import { Feed, Refusal, checkSignable } from './feed.ts';
import { signReport, type SignedReport } from './report.ts';
import { applyShock, shockPercent } from './sim.ts';

const cfg = loadConfig();
const account = privateKeyToAccount(cfg.signerKey);
const assets = cfg.assets.map((c) => ASSETS[c]);
const log = (msg: string) => console.log(`${new Date().toISOString()} [signer ${account.address.slice(0, 8)}] ${msg}`);
if (cfg.simShockFile) log(`SIMULATION: price shocks from ${cfg.simShockFile} are applied (local chain only)`);

const feed = new Feed({
  apiKey: cfg.tdApiKey,
  baseUrl: cfg.tdBaseUrl,
  wsUrl: cfg.tdWsUrl,
  wsEnabled: cfg.tdWsEnabled,
  creditsPerMin: cfg.creditsPerMin,
  freshSec: cfg.freshSec,
  assets,
  log,
});

// simple per-IP limit; signed reports are not secret, this only protects our provider credits
const hits = new Map<string, number[]>();
/** `cost`: 1 per request, or 1 per asset when the caller forces fresh quotes (they can cost credits). */
function allowed(ip: string, cost = 1): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length + cost > cfg.requestsPerMin) return false;
  for (let i = 0; i < cost; i++) recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.clear();
  return true;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  if (path === '/health') return send(res, 200, { ok: true }); // not rate limited
  // a batch that forces fresh quotes is charged per asset: it can make up to 100 provider calls
  const forced = path === '/v1/prices' && url.searchParams.has('maxAge');
  const cost = forced ? Math.max(1, (url.searchParams.get('assets') ?? '').split(',').filter(Boolean).length) : 1;
  if (!allowed(req.socket.remoteAddress ?? '?', cost)) return send(res, 429, { error: 'too many requests' });
  if (path === '/v1/info') {
    return send(res, 200, {
      signer: account.address,
      chainId: cfg.chainId,
      engine: cfg.engine,
      assets: cfg.assets,
      feed: cfg.tdWsEnabled ? 'twelvedata ws + rest' : 'twelvedata rest',
    });
  }

  const q = url.searchParams;
  const maxAgeRaw = q.get('maxAge');
  const maxAge = maxAgeRaw === null ? undefined : Number(maxAgeRaw);
  if (maxAge !== undefined && !(Number.isInteger(maxAge) && maxAge >= 2 && maxAge <= 60)) {
    return send(res, 400, { error: 'maxAge must be a whole number of seconds from 2 to 60' });
  }

  if (path === '/v1/prices') {
    const codes = [...new Set((q.get('assets') ?? '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))];
    if (!codes.length || codes.length > 100) return send(res, 400, { error: 'assets: 1 to 100 codes, comma separated' });
    const reports: SignedReport[] = [];
    const errors: Record<string, string> = {};
    await Promise.all(
      codes.map(async (code) => {
        try {
          reports.push(await signFor(code, maxAge));
        } catch (e) {
          errors[code] = e instanceof Refusal ? e.message : 'internal error';
          if (!(e instanceof Refusal)) log(`error for ${code}: ${(e as Error).message}`);
        }
      }),
    );
    return send(res, 200, { reports, errors });
  }

  const m = /^\/v1\/price\/([A-Za-z]{2,10})$/.exec(path);
  if (!m) return send(res, 404, { error: 'not found' });
  try {
    return send(res, 200, await signFor(m[1].toUpperCase(), maxAge));
  } catch (e) {
    if (e instanceof Refusal) return send(res, e.status, { error: e.message });
    log(`error for ${m[1]}: ${(e as Error).message}`);
    return send(res, 500, { error: 'internal error' });
  }
}

const shockLogged = new Map<string, number>();

/** This signer's own latest price for `code`, signed. Throws Refusal when it will not sign. */
async function signFor(code: string, maxAge?: number): Promise<SignedReport> {
  const asset = cfg.assets.includes(code) ? ASSETS[code] : undefined;
  if (!asset) throw new Refusal(`asset ${code} not served by this signer`, 404);
  const q = await feed.quote(asset, maxAge);
  checkSignable(q, Date.now(), cfg.maxTickAgeSec, maxAge ?? cfg.freshSec);
  const shock = shockPercent(cfg.simShockFile, code, cfg.simName);
  if (shock && Date.now() - (shockLogged.get(code) ?? 0) > 60_000) {
    shockLogged.set(code, Date.now());
    log(`SIMULATION: ${code} is being signed ${shock > 0 ? '+' : ''}${shock}% off the market price`);
  }
  return signReport(account, cfg.chainId, cfg.engine, {
    asset: code,
    assetId: asset.id,
    usdPrice: applyShock(q.usdPrice, shock),
    observedAt: Math.floor(q.receivedAt / 1000),
    tickAt: Math.floor(q.tickAt / 1000),
    source: q.source,
  });
}

const server = createServer((req, res) => {
  handle(req, res).catch(() => send(res, 500, { error: 'internal error' }));
});
server.listen(cfg.port, cfg.host, () => {
  log(`listening on ${cfg.host}:${cfg.port} · chain ${cfg.chainId} · engine ${cfg.engine} · ${cfg.assets.length} assets`);
  feed.start();
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    feed.stop();
    server.close(() => process.exit(0));
  });
}
