// cbBTC 24h race bot: slow trend following on 1-minute bars.
//
// Strategy: stay in cash unless a slow uptrend is in force, then ride it.
// A fast EMA above a slow EMA (with a small buffer) plus price above the
// slow EMA marks the uptrend. While long, exit on a trend flip, a trailing
// stop below the peak close since entry, or a hard stop below the entry
// fill. A short cooldown after each exit keeps chop from churning fees.
// Position size is a fixed share of cash; one position at a time, long
// only. The bot is a pure function of the bars it is fed: no clock, no
// randomness, no files, so two runs over the same window agree exactly.

import { createInterface } from "node:readline";

const FAST_SPAN = 16;
const SLOW_SPAN = 180;
const ENTRY_BUFFER_BPS = 2;
const TRAIL_BPS = 120;
const HARD_STOP_BPS = 150;
const COOLDOWN_BARS = 20;
const MIN_BARS_BEFORE_ENTRY = 90;
const SIZE_NUM = 92n;
const SIZE_DEN = 100n;
const MAX_SLIPPAGE_BPS = 200;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Json;
  }
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asBig(value: unknown): bigint {
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return BigInt(Math.floor(value));
  }
  return 0n;
}

class Ema {
  readonly k: number;
  value: number | null = null;
  constructor(span: number) {
    this.k = 2 / (span + 1);
  }
  push(x: number): number {
    this.value = this.value === null ? x : x * this.k + this.value * (1 - this.k);
    return this.value;
  }
}

class Bot {
  symbol = "CBBTC";
  priceScale = 5;
  quoteScale = 6;
  minNotional = 0n;
  warmupBars = 0;
  maxWeightBps = 10000n;
  equity = 0n;

  barsSeen = 0;
  fast = new Ema(FAST_SPAN);
  slow = new Ema(SLOW_SPAN);
  lastClose = 0;

  cash = 0n;
  heldQty = 0n;
  entryPrice = 0;
  peakClose = 0;
  barsSinceExit = Number.MAX_SAFE_INTEGER;
  pendingId: string | null = null;
  pendingAge = 0;
  orderCounter = 0;

  onHello(msg: Json): void {
    const symbols = asArray(msg.symbols);
    const first = symbols.length > 0 ? asRecord(symbols[0]) : null;
    if (first !== null) {
      if (typeof first.symbol === "string") this.symbol = first.symbol;
      this.priceScale = asInt(first.price_scale) || this.priceScale;
    }
    const capital = asRecord(msg.capital);
    if (capital !== null) {
      this.quoteScale = asInt(capital.quote_scale) || this.quoteScale;
      this.cash = asBig(capital.quote_units);
    }
    const fees = asRecord(msg.fees);
    if (fees !== null) this.minNotional = asBig(fees.min_notional_quote_units);
    const caps = asRecord(msg.caps);
    if (caps !== null && asInt(caps.max_weight_bps) > 0) {
      this.maxWeightBps = BigInt(asInt(caps.max_weight_bps));
    }
    this.warmupBars = asInt(msg.warmup_bars);
  }

  priceOf(raw: unknown): number {
    return Number(asBig(raw)) / 10 ** this.priceScale;
  }

  nextId(side: string): string {
    this.orderCounter += 1;
    return `${side}${this.orderCounter}`;
  }

  onBatch(msg: Json): Json[] {
    const orders: Json[] = [];
    this.barsSeen += 1;
    this.barsSinceExit += 1;

    for (const rawBar of asArray(msg.bars)) {
      const bar = asRecord(rawBar);
      if (bar === null || bar.symbol !== this.symbol) continue;
      const close = this.priceOf(bar.c);
      if (close > 0) {
        this.lastClose = close;
        this.fast.push(close);
        this.slow.push(close);
        if (this.heldQty > 0n && close > this.peakClose) this.peakClose = close;
      }
    }

    for (const rawFill of asArray(msg.fills)) {
      const fill = asRecord(rawFill);
      if (fill === null) continue;
      if (this.pendingId !== null && fill.client_id === this.pendingId) {
        this.pendingId = null;
        this.pendingAge = 0;
      }
      if (fill.status === "filled" && fill.side === "buy") {
        this.entryPrice = this.priceOf(fill.price);
        this.peakClose = this.lastClose > 0 ? this.lastClose : this.entryPrice;
      }
    }
    if (this.pendingId !== null) {
      this.pendingAge += 1;
      if (this.pendingAge > 2) {
        this.pendingId = null;
        this.pendingAge = 0;
      }
    }

    const account = asRecord(msg.account);
    if (account !== null) {
      this.cash = asBig(account.cash_quote_units);
      this.equity = asBig(account.equity_quote_units);
      let qty = 0n;
      for (const rawPos of asArray(account.positions)) {
        const pos = asRecord(rawPos);
        if (pos !== null && pos.symbol === this.symbol) qty = asBig(pos.qty);
      }
      if (qty === 0n && this.heldQty > 0n) this.barsSinceExit = 0;
      this.heldQty = qty;
    }

    const fastNow = this.fast.value;
    const slowNow = this.slow.value;
    if (fastNow === null || slowNow === null || this.lastClose <= 0) return orders;
    if (this.pendingId !== null) return orders;

    if (this.heldQty > 0n) {
      const trendDown = fastNow < slowNow;
      const trailHit =
        this.peakClose > 0 && this.lastClose < this.peakClose * (1 - TRAIL_BPS / 10000);
      const stopHit =
        this.entryPrice > 0 && this.lastClose < this.entryPrice * (1 - HARD_STOP_BPS / 10000);
      if (trendDown || trailHit || stopHit) {
        const id = this.nextId("s");
        orders.push({
          side: "sell",
          client_id: id,
          symbol: this.symbol,
          qty: this.heldQty.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        this.pendingId = id;
      }
      return orders;
    }

    const warmed = this.barsSeen > this.warmupBars && this.barsSeen >= MIN_BARS_BEFORE_ENTRY;
    const trendUp = fastNow > slowNow * (1 + ENTRY_BUFFER_BPS / 10000);
    const aboveSlow = this.lastClose > slowNow;
    if (warmed && trendUp && aboveSlow && this.barsSinceExit >= COOLDOWN_BARS) {
      const sized = (this.cash * SIZE_NUM) / SIZE_DEN;
      const weightRoom = this.equity > 0n ? (this.equity * this.maxWeightBps) / 10000n : sized;
      const notional = sized < weightRoom ? sized : weightRoom;
      if (notional > 0n && notional >= this.minNotional) {
        const id = this.nextId("b");
        orders.push({
          side: "buy",
          client_id: id,
          symbol: this.symbol,
          notional_quote_units: notional.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        this.pendingId = id;
      }
    }
    return orders;
  }
}

const bot = new Bot();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line: string) => {
  const text = line.trim();
  if (text.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  const msg = asRecord(parsed);
  if (msg === null) return;
  if (msg.type === "hello") {
    bot.onHello(msg);
    return;
  }
  if (msg.type === "batch") {
    const orders = bot.onBatch(msg);
    const reply = { type: "reply", seq: asInt(msg.seq), orders };
    process.stdout.write(`${JSON.stringify(reply)}\n`);
    return;
  }
  if (msg.type === "done") {
    rl.close();
    process.exit(0);
  }
});
