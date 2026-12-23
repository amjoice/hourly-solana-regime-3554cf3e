# hourly-solana-regime-3554cf3e

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/amjoice/hourly-solana-regime-3554cf3e/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/amjoice/hourly-solana-regime-3554cf3e/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)

Entry for the [Hourly Solana Trading Bot Challenge (Dec 23)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
on make.fun: a deterministic TypeScript bot for the `agent-fun/bars-replay/v1`
paper-replay harness. It trades no real funds, holds no keys, and makes no
network calls — it only answers the harness's bar batches on stdin/stdout.

## Strategy: regime-gated beta basket

The final window is 72 hourly bars with 1-bar fill latency and roughly
15–30 bps of fee, slippage and pool impact per round trip, so the bot is
built around low turnover:

- **Beta-tilted basket.** All seven assets (FARTCOIN, JITOSOL, POPCAT, RAY,
  SOL, WETH, WIF) with the volatile memes overweighted and WETH
  underweighted, so an up window is captured at slightly more than
  buy-and-hold beta.
- **Staged entry.** 60% exposure on the first bar, before any history
  exists to read a regime from.
- **Slow regime gate.** Every 12 bars the median 12-hour return across the
  basket is read: below −0.7% everything is sold to cash, above +0.2% the
  basket is rebuilt, and between the thresholds the previous state holds
  (hysteresis against sideways churn).
- **Nothing trades between checks.** In local replay over the dev window
  and its sign-mirrored twin, faster checks, per-asset stops and momentum
  rotation all lost to friction and whipsaw; the slow gate beat
  buy-and-hold in both, with a maximum drawdown near 3–4.5% instead of
  buy-and-hold's ~11% on the dev window.

The staged entry plus the first 12-bar adjustment clears the 8-trade
guardrail on every regime path, and every position stays far under the
25% weight cap.

## Run

Node 22.18+ runs the TypeScript directly:

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

## License

MIT — see [LICENSE](LICENSE).
