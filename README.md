# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Arkanjak/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Arkanjak/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A paper-trading bot for the make.fun cbBTC 24-hour race. It reads
1-minute cbBTC bars over the bars-replay protocol and trades $1,000 of
paper USDC, long only, one position at a time. The strategy is slow
trend following: it buys only while a fast EMA sits above a slow EMA
with price above the slow EMA, then rides the trend and exits on a
trend flip, a trailing stop, or a hard stop. A short cooldown after
each exit keeps sideways chop from churning fees. The bot is a pure
function of the bars it is fed — no clock, no randomness, no files —
so repeated runs over the same window produce identical orders.

## Run it

```sh
node main.ts
```

The bot speaks newline-delimited JSON on stdin and stdout: it consumes
the harness hello and per-minute batches and replies with buy and sell
orders for each batch.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
