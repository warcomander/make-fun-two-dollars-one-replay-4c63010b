# Two Dollars, One Replay — EarlyClimb

[![Two Dollars, One Replay](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![Rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/warcomander/make-fun-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![Reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/warcomander/make-fun-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A paper-trading bot for the make.fun competition
[u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
(harness `agent-fun/replay/v2`, 10 SOL paper capital, 6-hour pump.fun replay).
It buys very young coins that already show real buying, gives a second
chance to coins that retraced hard but kept their buyers, screens out the
dead at age 60 slots, graduates only the strong at age 200 slots, pyramids
the graduates as their reserve climbs, and exits with partial books, a
trailing stop, hard stops and a fade cut. Fully deterministic: no clock,
no randomness.

## Strategy — EarlyClimb

- **Ticket (0.02 SOL):** coin ≤ 60 slots old, ≥ 3 trades, ≥ 3 buys, ≥ 2
  distinct buyers, price up ≥ 5% from its first trade, net inflow ≥ 0.3
  SOL, real reserve 0.5–12 SOL, creator sells ≤ 0.5 SOL.
- **Dip (0.03 SOL):** reserve already > 12 SOL, retraced ≥ 25% from its
  high, age 30–120 slots, ≥ 15 buyers, reserve ≥ 8 SOL, 50-slot flow
  better than −1 SOL.
- **Screen (age 60):** cut the ticket when lifetime trades < 50 or
  reserve < 3 SOL.
- **Graduation (age 200):** survives only with ≥ 35 distinct buyers and
  ≥ 20 SOL real reserve.
- **Pyramid:** graduates add at reserve rungs 25/35/45/55/65/75 SOL, sized
  0.25/0.35/0.45/0.55/0.65/0.75 SOL, capped at 1% of reserve and 3 SOL
  per coin; each add needs price ≥ 85% of the high (and positive 50-slot
  flow while reserve < 60 SOL).
- **Exits:** book 25% of the position at value/cost 1.8x / 2.5x / 4x /
  7x; trailing stop −35% armed at 1.5x; hard stop −50% (tickets −35%);
  fade cut below 0.75x with 20-slot flow under −5 SOL; force close on
  completion; grinders cut after 4000 slots below 1.5x.
- **Limits:** max 5 open positions, max 8 SOL exposure, max 2 entries
  per coin, 100-slot cooldown after an exit, 0.05 SOL cash reserve, 1500
  bps slippage, min buy 0.01 SOL. A 0.01 SOL probe round trip keeps the
  20-coin minimum bar in reach when the pace falls behind.

## How to grade

From the kit directory (Node 22, `--driver process`; no Docker on this
machine):

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/this/repo --driver process --worktree --json
```

The bot runs as `node main.ts` under the grader. See
[STRATEGY.md](STRATEGY.md) for the full spec and the dev-window numbers.

## License

MIT — see [LICENSE](LICENSE).
