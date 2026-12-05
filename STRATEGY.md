# EarlyClimb — strategy notes

## What it does

EarlyClimb trades the first minutes of pump.fun bonding curves. Most new
coins die within an hour; the edge is to pay a small ticket only when a
coin already proves real demand, then let the rare survivors run with a
pyramid while cutting everything else fast.

## Entries

| Rule | Size | Conditions |
| --- | --- | --- |
| Ticket | 0.02 SOL | age ≤ 60 slots; ≥ 3 trades; ≥ 3 buys; ≥ 2 buyers; price ≥ +5% vs first trade; net inflow ≥ 0.3 SOL; reserve 0.5–12 SOL; creator sells ≤ 0.5 SOL |
| Dip | 0.03 SOL | reserve > 12 SOL; retrace ≥ 25% from high; age 30–120 slots; ≥ 15 buyers; reserve ≥ 8 SOL; 50-slot flow > −1 SOL |
| Probe | 0.01 SOL | only when the round-trip pace trails 30 coins / 14400 s; max 1 active |

## Lifecycle

- **Age 60 screen:** ticket cut when lifetime trades < 50 or reserve < 3 SOL.
- **Age 200 graduation:** survives only with ≥ 35 distinct buyers and
  ≥ 20 SOL reserve.
- **Pyramid (graduates only):** reserve rungs 25/35/45/55/65/75 SOL,
  adds 0.25/0.35/0.45/0.55/0.65/0.75 SOL, each capped at 1% of reserve
  and 3 SOL total per coin; add needs price ≥ 85% of high and (while
  reserve < 60 SOL) positive 50-slot flow.
- **Books:** sell 25% at value/cost 1.8x, 2.5x, 4x, 7x (peak resets to
  the post-sale ratio after each book).
- **Stops:** trailing −35% armed at 1.5x; hard stop −50% (tickets −35%);
  fade cut below 0.75x with 20-slot flow under −5 SOL; force close on
  completion; grinders cut after 4000 slots below 1.5x.

## Limits

Max 5 open positions, max 8 SOL exposure, max 2 entries per coin,
100-slot cooldown after an exit, 0.05 SOL cash reserve (a sell always
needs its tx fee), 1500 bps slippage, min buy 0.01 SOL, max 16 orders
per batch. Deterministic: no clock, no randomness, insertion-ordered
iteration only.

## Dev-window validation

Reference numbers for this strategy on the kit's new dev window
(verified 3x before the bounty opened): net **+1.110358371 SOL**, max
drawdown **0.316**, **500** round trips, **1046** fills, **500** coins,
win rate **0.22**, `l1.reproduced: true`.

This rebuild re-implements the same spec from scratch in a fresh
post-open session; its own 3-round grade numbers are recorded in
REBUILD-LOG.md in the workspace (not in this repo).
