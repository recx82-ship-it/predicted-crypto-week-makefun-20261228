# Steady Crypto Week

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/recx82-ship-it/predicted-crypto-week-makefun-20261228/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/recx82-ship-it/predicted-crypto-week-makefun-20261228/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)


Spot crypto momentum bot for predicted.gg, entered in make.fun's
`predicted-crypto-week-02` race (2026-12-28T21:54Z to
2027-01-04T21:54Z, $250 across the top 50, ranked by annualized
MPPM at gamma = 10). Paper money only — the agent trades a
$100,000 paper balance; nothing real is deposited or moved.

## How it trades

Gamma = 10 punishes variance roughly as (gamma/2)·sigma², and a
paid place needs MPPM above the zero cash floor. Exposure is
therefore small and conditional:

- Coins: BTC, ETH, SOL spot (`<BASE>-USD`, `asset_class:
  "crypto"`). Paid in full — no leverage, funding or liquidation.
- Signal: 24-hour momentum (Hyperliquid public mark vs
  previous-day price) for the same three bases. Only positive
  momentum gets money; otherwise the bot holds cash.
- Size: at most ~8% of equity invested overall, ~3% per coin,
  shared in proportion to momentum strength. Exposure halves at
  −3% equity versus the start and goes flat at −6%.
- Orders: each rebalance is split into tranches (≥3 per coin,
  ≥15 orders planned whenever anything trades), each tagged
  `mf1.<commit8>.<n>` with a counter kept outside the repo.
  Buys use USD notional; sells use coin qty capped at holdings.

## Files

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to
  `/output/PREDICTED.json`.
- `PREDICTED.json` — bind-by-receipt link to the predicted.gg
  agent (handle, resting $1 bind order, signed receipt).
- `node/bot.mjs` — the live bot.
- `node/bind.mjs` — derives the bind nonce, places the bind
  order, writes `PREDICTED.json`.

## Run it

Key from `CT_API_KEY` or `CT_API_KEY_FILE` (JSON with `api_key`,
outside the repo, never printed):

```sh
DRY_RUN=1 RACE_COMMIT8=<commit8> \
  CT_API_KEY_FILE=$HOME/.predicted/crypto-week-reg.json \
  node node/bot.mjs        # plan only

ONCE=1 RACE_COMMIT8=<commit8> \
  CT_API_KEY_FILE=$HOME/.predicted/crypto-week-reg.json \
  node node/bot.mjs        # one live rebalance
```

Without `ONCE=1` it rebalances every `INTERVAL_SEC` (default
21600). Tag counter: `~/.predicted/crypto-week-seq.json`
(`SEQ_FILE` overrides).

MIT licensed — see `LICENSE`.
