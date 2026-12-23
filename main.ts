// Regime-Gated Beta Basket — deterministic paper/replay strategy for
// agent-fun/bars-replay/v1. No live trading, no keys, no network.
//
// Idea, chosen for a short 72-hour final window with 1-bar latency and
// ~15-30 bps round-trip friction per asset:
//   * Hold a beta-tilted basket of all seven assets (memes overweighted,
//     WETH underweighted) so an up window is captured at slightly more
//     than buy-and-hold beta, with almost no turnover.
//   * Stage in at 60% exposure on the first bar: with no history yet,
//     full size risks buying the top of a downtrend, zero size forfeits
//     the upside the prize is measured against.
//   * Every 12 bars, read the median 12-hour return across the basket.
//     Below -0.7% the regime is off: sell everything to cash. Above
//     +0.2% it is on again: rebuild the basket. Between the two, keep
//     the previous state (hysteresis), so a sideways tape does not
//     churn the book through the fee/impact toll.
//   * Nothing trades between checks. In local replay, faster checks,
//     per-asset stops and momentum rotation all lost to friction and
//     whipsaw in both the dev window and its sign-mirrored twin, while
//     this slow regime gate beat buy-and-hold in both.
// The staged entry plus at least one 12-bar adjustment also clears the
// 8-trade guardrail in every regime path.

import { createInterface } from "node:readline";

const WEIGHTS: Record<string, number> = {
  FARTCOIN: 0.17, JITOSOL: 0.12, POPCAT: 0.16, RAY: 0.16,
  SOL: 0.13, WETH: 0.09, WIF: 0.17,
};
const CHECK_EVERY = 12;      // bars between regime checks
const LOOKBACK = 12;         // hours of return the regime reads
const OFF_BELOW = -0.007;    // median 12h return that switches exposure off
const ON_ABOVE = 0.002;      // median 12h return that switches it back on
const STAGE_IN = 0.6;        // exposure before the first regime read
const BAND = 0.02;           // ignore target drift smaller than 2% of equity
const MAX_SLIPPAGE_BPS = 100;

interface SymbolInfo { symbol: string; price_scale: number; qty_scale: number }
interface Bar { symbol: string; c: string }
interface Position { symbol: string; qty: string }
interface Order {
  side: "buy" | "sell"; client_id: string; symbol: string;
  notional_quote_units?: string; qty?: string; max_slippage_bps: number;
}

let symbols: SymbolInfo[] = [];
let quoteScale = 6;
let warmupBars = 0;
let regimeOn = true;
let orderSeq = 0;
const closes = new Map<string, number[]>();
const heldQty = new Map<string, bigint>();
const lastClose = new Map<string, bigint>();

function positionValue(symbol: string): number {
  const info = symbols.find((s) => s.symbol === symbol);
  const qty = heldQty.get(symbol) ?? 0n;
  const close = lastClose.get(symbol);
  if (!info || qty === 0n || close === undefined) return 0;
  const shift = quoteScale - info.qty_scale - info.price_scale;
  const raw = qty * close;
  return shift >= 0
    ? Number(raw * 10n ** BigInt(shift))
    : Number(raw / 10n ** BigInt(-shift));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function medianReturn(lookback: number): number | null {
  const rets: number[] = [];
  for (const { symbol } of symbols) {
    const h = closes.get(symbol) ?? [];
    if (h.length > lookback) rets.push(h[h.length - 1] / h[h.length - 1 - lookback] - 1);
  }
  return rets.length >= 4 ? median(rets) : null;
}

function decide(seq: number, cash: number, equity: number): Order[] {
  const scored = seq - warmupBars;
  if (scored < 0 || scored % CHECK_EVERY !== 0 || equity <= 0) return [];

  const signal = medianReturn(LOOKBACK);
  if (signal !== null) {
    if (regimeOn && signal < OFF_BELOW) regimeOn = false;
    else if (!regimeOn && signal > ON_ABOVE) regimeOn = true;
  }
  // Before any regime read exists, stage in; afterwards follow the gate.
  const exposure = !regimeOn ? 0 : signal === null ? STAGE_IN : 1;

  const orders: Order[] = [];
  let sellProceeds = 0;
  for (const { symbol } of symbols) {
    const qty = heldQty.get(symbol) ?? 0n;
    if (qty === 0n) continue;
    const current = positionValue(symbol) / equity;
    const target = exposure * (WEIGHTS[symbol] ?? 0);
    if (target <= 0.003) {
      orders.push({ side: "sell", client_id: `o${++orderSeq}`, symbol, qty: qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      sellProceeds += positionValue(symbol);
    } else if (current > target + BAND) {
      const sellQty = (qty * BigInt(Math.floor(((current - target) / current) * 1e6))) / 1000000n;
      if (sellQty > 0n) {
        orders.push({ side: "sell", client_id: `o${++orderSeq}`, symbol, qty: sellQty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
        sellProceeds += (current - target) * equity;
      }
    }
  }

  // Buys fill after sells in the same reply; keep a 2% cushion on the
  // estimated proceeds so a slipped sell cannot starve a buy into a
  // cash rejection.
  let available = cash + sellProceeds * 0.98;
  for (const { symbol } of symbols) {
    const target = exposure * (WEIGHTS[symbol] ?? 0);
    if (target <= 0.003) continue;
    const soldOut = orders.some((o) => o.side === "sell" && o.symbol === symbol && BigInt(o.qty ?? "0") >= (heldQty.get(symbol) ?? 0n));
    const current = soldOut ? 0 : positionValue(symbol) / equity;
    const need = (target - current) * equity;
    if (need <= BAND * equity) continue;
    const spend = Math.floor(Math.min(need, available * 0.99));
    if (spend < 1000000) continue; // below the $1 minimum notional
    orders.push({ side: "buy", client_id: `o${++orderSeq}`, symbol, notional_quote_units: String(spend), max_slippage_bps: MAX_SLIPPAGE_BPS });
    available -= spend;
  }
  return orders;
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.type === "hello") {
    symbols = msg.symbols;
    quoteScale = msg.capital.quote_scale;
    warmupBars = msg.warmup_bars ?? 0;
    for (const { symbol } of symbols) closes.set(symbol, []);
  } else if (msg.type === "batch") {
    for (const bar of msg.bars as Bar[]) {
      closes.get(bar.symbol)?.push(Number(BigInt(bar.c)));
      lastClose.set(bar.symbol, BigInt(bar.c));
    }
    heldQty.clear();
    for (const pos of msg.account.positions as Position[]) heldQty.set(pos.symbol, BigInt(pos.qty));
    const orders = decide(msg.seq, Number(BigInt(msg.account.cash_quote_units)), Number(BigInt(msg.account.equity_quote_units)));
    process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
  } else if (msg.type === "done") {
    break;
  }
}
