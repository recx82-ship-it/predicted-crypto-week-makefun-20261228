// Steady Crypto Week — spot momentum, mostly cash.
//
// Race context: predicted-crypto-week-02 on make.fun, scored on
// predicted.gg by annualized MPPM(gamma=10). That score rewards a
// small steady gain and punishes variance, and a paid place needs
// MPPM above the cash floor of zero. So the exposure here is tiny
// on purpose: never more than about 8% of the $100k paper equity
// in the market, never more than about 3% in one coin, and only in
// coins whose last 24 hours were positive. Everything else sits
// in cash. Spot only (BTC-USD, ETH-USD, SOL-USD): paid in full,
// no leverage, no funding, nothing that can liquidate.
//
// Orders: each rebalance splits the needed change per coin into
// tranches so at least 15 tagged orders are planned whenever the
// bot trades at all (race gates: 10+ window fills, 80%+ tagged).
// Tags look like mf1.<commit8>.<n>; the counter is stored outside
// the repo so tags never repeat between runs. Buys carry a USD
// notional, sells carry a coin quantity capped at what is held.
//
// Env: CT_API_KEY or CT_API_KEY_FILE (JSON file with api_key, kept
// outside the repo, never printed), RACE_COMMIT8 (first 8 hex of
// the submitted commit), DRY_RUN=1 to plan only, ONCE=1 for a
// single rebalance, INTERVAL_SEC between rebalances otherwise,
// SEQ_FILE to move the tag counter.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const CFG = {
  api: process.env.CT_API_URL ?? process.env.PREDICTED_API_URL ?? "https://api.predicted.gg",
  feed: process.env.HYPERLIQUID_API_URL ?? "https://api.hyperliquid.xyz/info",
  coins: ["BTC", "ETH", "SOL"],
  grossCap: 0.08,
  coinCap: 0.03,
  startEquity: 100000,
  minTrancheUsd: 25,
  minMoveUsd: 50, // skip rebalances smaller than this
  dry: process.env.DRY_RUN === "1",
  once: process.env.ONCE === "1",
  everySec: Number(process.env.INTERVAL_SEC ?? 21600),
  seqPath: process.env.SEQ_FILE ?? join(homedir(), ".predicted", "crypto-week-seq.json"),
};

function key() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY;
  if (!process.env.CT_API_KEY_FILE) return null;
  const doc = JSON.parse(readFileSync(process.env.CT_API_KEY_FILE, "utf8"));
  if (!doc.api_key) throw new Error("CT_API_KEY_FILE has no api_key field");
  return doc.api_key;
}

async function venue(path, init = {}) {
  const k = key();
  const res = await fetch(CFG.api + path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(k ? { authorization: `Bearer ${k}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}: ${body.slice(0, 240)}`);
  return JSON.parse(body);
}

// 24h momentum per coin from Hyperliquid's public context feed.
// The feed quotes perpetuals; it is only a momentum thermometer
// here — every order this bot sends is a spot order.
async function momentum() {
  const res = await fetch(CFG.feed, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs" }),
  });
  if (!res.ok) throw new Error(`momentum feed HTTP ${res.status}`);
  const [meta, ctxs] = await res.json();
  const out = [];
  meta.universe.forEach((asset, idx) => {
    if (!CFG.coins.includes(asset.name)) return;
    const now = Number(ctxs[idx]?.markPx);
    const dayAgo = Number(ctxs[idx]?.prevDayPx);
    if (now > 0 && dayAgo > 0) {
      out.push({ coin: asset.name, symbol: `${asset.name}-USD`, price: now, day: now / dayAgo - 1 });
    }
  });
  if (!out.length) throw new Error("momentum feed returned none of BTC/ETH/SOL");
  return out;
}

// If equity has slipped, shrink: half size at -3% from the start,
// fully flat at -6%. Deep drawdowns cost more than they earn at
// gamma=10, so the brake is deliberately crude and early.
export function brake(equity) {
  const r = equity / CFG.startEquity;
  if (r <= 0.94) return 0;
  if (r <= 0.97) return 0.5;
  return 1;
}

// Target weights: share the gross cap between coins with positive
// momentum, in proportion to that momentum, each capped. Capped
// coins return their unused share to the others (water-filling).
export function weightsFor(coins, scale = 1) {
  const w = new Map(coins.map((c) => [c.symbol, 0]));
  let budget = CFG.grossCap * scale;
  const cap = CFG.coinCap * scale;
  let pool = coins.filter((c) => c.day > 0);
  while (pool.length && budget > 1e-9) {
    const total = pool.reduce((s, c) => s + c.day, 0);
    const over = pool.filter((c) => (budget * c.day) / total >= cap);
    if (!over.length) {
      for (const c of pool) w.set(c.symbol, (budget * c.day) / total);
      break;
    }
    for (const c of over) {
      w.set(c.symbol, cap);
      budget -= cap;
    }
    pool = pool.filter((c) => !over.includes(c));
  }
  return w;
}

function readSeq() {
  if (!existsSync(CFG.seqPath)) return 0;
  const n = Number(JSON.parse(readFileSync(CFG.seqPath, "utf8")).seq ?? 0);
  if (!Number.isInteger(n) || n < 0) throw new Error(`bad counter in ${CFG.seqPath}`);
  return n;
}

function writeSeq(n) {
  mkdirSync(dirname(CFG.seqPath), { recursive: true });
  writeFileSync(CFG.seqPath, JSON.stringify({ seq: n }) + "\n", { mode: 0o600 });
}

// Turn targets into tranche orders. At least 3 tranches per coin
// that moves, at least 15 orders overall when anything moves, and
// no tranche under the dust floor.
export function buildOrders({ equity, positions, coins, commit8, seq0 }) {
  const scale = brake(equity);
  const targets = weightsFor(coins, scale);
  const heldUsd = new Map();
  const heldQty = new Map();
  for (const p of positions) {
    heldUsd.set(p.symbol, (heldUsd.get(p.symbol) ?? 0) + Number(p.market_value ?? p.cost_basis ?? 0));
    heldQty.set(p.symbol, (heldQty.get(p.symbol) ?? 0) + Number(p.qty ?? 0));
  }
  const moves = [];
  for (const c of coins) {
    const want = (targets.get(c.symbol) ?? 0) * equity;
    const have = heldUsd.get(c.symbol) ?? 0;
    const delta = want - have;
    if (Math.abs(delta) >= Math.max(CFG.minTrancheUsd, CFG.minMoveUsd)) {
      moves.push({ ...c, want, have, delta, qty: heldQty.get(c.symbol) ?? 0 });
    }
  }
  const orders = [];
  let seq = seq0;
  if (moves.length) {
    const each = Math.max(3, Math.ceil(15 / moves.length));
    for (const m of moves) {
      const parts = Math.max(1, Math.min(each, Math.floor(Math.abs(m.delta) / CFG.minTrancheUsd)));
      const usdPart = Math.abs(m.delta) / parts;
      const qtyPart = Math.floor((Math.min(m.qty, Math.abs(m.delta) / m.price) / parts) * 1e8) / 1e8;
      for (let i = 0; i < parts; i++) {
        if (m.delta < 0 && !(qtyPart > 0)) continue;
        seq += 1;
        const head = {
          client_order_id: `mf1.${commit8}.${seq}`,
          symbol: m.symbol,
          asset_class: "crypto",
          side: m.delta > 0 ? "buy" : "sell",
          type: "market",
          time_in_force: "gtc",
        };
        orders.push(m.delta > 0 ? { ...head, notional: usdPart.toFixed(2) } : { ...head, qty: qtyPart.toFixed(8) });
      }
    }
  }
  return { scale, targets, moves, orders, seqEnd: seq };
}

async function rebalance() {
  const commit8 = process.env.RACE_COMMIT8 ?? (CFG.dry ? "dryrun00" : "");
  const ok = CFG.dry ? /^[0-9a-z]{8}$/.test(commit8) : /^[0-9a-f]{8}$/.test(commit8);
  if (!ok) throw new Error("RACE_COMMIT8 must be the first 8 hex chars of the submitted commit");
  const coins = await momentum();
  let equity = CFG.startEquity;
  let positions = [];
  if (key()) {
    equity = Number((await venue("/v1/account")).equity);
    const held = await venue("/v1/positions");
    positions = held.items ?? held.positions ?? [];
  } else if (!CFG.dry) {
    throw new Error("set CT_API_KEY or CT_API_KEY_FILE");
  }
  const seq0 = readSeq();
  const plan = buildOrders({ equity, positions, coins, commit8, seq0 });
  console.log(`equity $${equity.toFixed(2)} brake x${plan.scale}${CFG.dry ? " (dry run)" : ""}`);
  for (const c of coins) {
    console.log(
      `${c.symbol} ~$${c.price} 24h ${(c.day * 100).toFixed(2)}% target ${((plan.targets.get(c.symbol) ?? 0) * 100).toFixed(2)}%`,
    );
  }
  const invested = [...plan.targets.values()].reduce((a, b) => a + b, 0);
  console.log(`invested target ${(invested * 100).toFixed(2)}%, cash ${((1 - invested) * 100).toFixed(2)}%`);
  for (const m of plan.moves) {
    console.log(`${m.symbol} $${m.have.toFixed(2)} -> $${m.want.toFixed(2)} (${m.delta > 0 ? "buy" : "sell"} $${Math.abs(m.delta).toFixed(2)})`);
  }
  console.log(`orders planned: ${plan.orders.length} (tags mf1.${commit8}.${seq0 + 1}..${plan.seqEnd})`);
  if (CFG.dry) {
    for (const o of plan.orders) console.log("  would send", JSON.stringify(o));
    return;
  }
  for (const o of plan.orders) {
    const accepted = await venue("/v1/orders", { method: "POST", body: JSON.stringify(o) });
    const rec = accepted.order ?? {};
    console.log(`sent ${o.client_order_id} ${o.side} ${o.symbol} ${o.notional ? "$" + o.notional : o.qty} -> ${rec.id ?? "?"} ${rec.status ?? ""}`);
    writeSeq(Number(o.client_order_id.split(".").at(-1)));
  }
  if (!plan.orders.length) console.log("no move needed; holding");
}

async function run() {
  for (;;) {
    await rebalance();
    if (CFG.once || CFG.dry) return;
    console.log(`next rebalance in ${CFG.everySec}s`);
    await new Promise((r) => setTimeout(r, CFG.everySec * 1000));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
