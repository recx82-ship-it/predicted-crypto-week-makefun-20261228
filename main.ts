// Grader entrypoint for predicted-crypto-week-02.
//
// Offline sandbox, no secrets, no network: copy PREDICTED.json
// from beside this file to /output/PREDICTED.json, byte for byte.
// The trading bot (node/bot.mjs) runs on the entrant's machine,
// not here. OUTPUT_DIR overrides the destination for local tests.

import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "PREDICTED.json");
const outDir = process.env.OUTPUT_DIR ?? "/output";
const dest = join(outDir, "PREDICTED.json");

if (!existsSync(src)) throw new Error(`PREDICTED.json missing beside main.ts (${src})`);
const raw = readFileSync(src, "utf8");
if (Buffer.byteLength(raw, "utf8") > 16384) throw new Error("PREDICTED.json over the 16,384-byte cap");
const doc = JSON.parse(raw);
const nonce = doc?.order?.client_order_id ?? "";
if (!doc?.handle || !/^mf1:[a-z2-7]{40}$/.test(nonce) || !doc?.receipt?.signature) {
  throw new Error("PREDICTED.json needs handle, mf1: nonce and signed receipt");
}
mkdirSync(outDir, { recursive: true });
copyFileSync(src, dest);
if (statSync(dest).size !== statSync(src).size) throw new Error("copy size mismatch");
console.log(`PREDICTED.json -> ${dest} (${statSync(src).size} bytes, ${doc.handle})`);
