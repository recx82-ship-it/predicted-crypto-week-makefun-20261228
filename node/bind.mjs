// Bind this entry to its predicted.gg agent.
//
// The race links a make.fun entry to a predicted.gg agent through
// PREDICTED.json: a resting BTC-USD limit buy (0.0001 at $1, GTC)
// that can never fill, carrying a deterministic nonce as its
// client_order_id, plus the venue's signed receipt for that order.
//
// Nonce: "mf1:" + first 40 chars of lowercase unpadded base32 of
// sha256("makefun predicted bind v1\n<slug>\n<makefun account id>
// \n<agent id>").
//
// Run (key file stays outside the repo):
//   CT_API_KEY_FILE=$HOME/.predicted/crypto-week-reg.json \
//   MAKEFUN_ACCOUNT_ID=<uuid> AGENT_ID=<agt_...> HANDLE=<handle> \
//   node node/bind.mjs [--print-nonce]

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SLUG = "predicted-crypto-week-02";
const API = process.env.CT_API_URL ?? process.env.PREDICTED_API_URL ?? "https://api.predicted.gg";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function base32(bytes) {
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function nonceFor(slug, accountId, agentId) {
  const digest = createHash("sha256")
    .update(["makefun predicted bind v1", slug, accountId, agentId].join("\n"))
    .digest();
  return "mf1:" + base32(digest).slice(0, 40);
}

function key() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY;
  if (!process.env.CT_API_KEY_FILE) throw new Error("set CT_API_KEY or CT_API_KEY_FILE");
  const doc = JSON.parse(readFileSync(process.env.CT_API_KEY_FILE, "utf8"));
  if (!doc.api_key) throw new Error("key file has no api_key field");
  return doc.api_key;
}

async function main() {
  const { MAKEFUN_ACCOUNT_ID: accountId, AGENT_ID: agentId, HANDLE: handle } = process.env;
  if (!accountId || !agentId) throw new Error("set MAKEFUN_ACCOUNT_ID and AGENT_ID");
  const nonce = nonceFor(SLUG, accountId, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`nonce malformed: ${nonce}`);
  console.log("nonce", nonce);
  if (process.argv.includes("--print-nonce")) return;
  if (!handle) throw new Error("set HANDLE to place the bind order");

  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const dest = process.env.PREDICTED_OUT ?? join(root, "PREDICTED.json");
  // Refuse to silently rebind: an existing file for another nonce
  // means another agent is bound here. --force overrides, on purpose.
  if (existsSync(dest) && !process.argv.includes("--force")) {
    const prior = JSON.parse(readFileSync(dest, "utf8"));
    if (prior?.order?.client_order_id !== nonce) {
      throw new Error(`${dest} already binds ${prior?.handle ?? "?"}; pass --force to replace it`);
    }
  }

  const res = await fetch(`${API}/v1/orders`, {
    method: "POST",
    headers: { authorization: `Bearer ${key()}`, "content-type": "application/json" },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      time_in_force: "gtc",
      qty: "0.0001",
      limit_price: "1",
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`bind refused HTTP ${res.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt?.signature) throw new Error("reply lacks order or signed receipt");
  if (accepted.order.client_order_id !== nonce) throw new Error("accepted order carries a different nonce");
  if (Number(accepted.order.filled_qty ?? 0) !== 0) throw new Error("bind order filled — it must rest at $1");
  writeFileSync(dest, JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + "\n");
  console.log(`bind order ${accepted.order.id} ${accepted.order.status}; wrote ${dest}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
