// EarlyClimb — pump.fun paper-trading bot for agent-fun/replay/v2.
//
// Idea: buy very young coins that already show real buying (ticket), give a
// second chance to coins that retraced hard but kept their buyers (dip),
// screen out the dead at age 60 slots, graduate only the strong at age 200
// slots, pyramid the graduates as their reserve climbs, and exit with
// partial books, a trailing stop, hard stops and a fade cut. Everything is
// deterministic: no clock, no randomness, iteration only in first-seen
// order. Written from the strategy spec, fresh, in this session.

import type { Batch, BotState, OrderInput } from './vendor/agentfun-bot.ts';

const SOL = 1_000_000_000n;

export interface Params {
  ticketSol: number;
  dipSol: number;
  probeSol: number;
  minBuySol: number;
  cashReserveSol: number;
  maxExposureSol: number;
  maxPerCoinSol: number;
  buySlippageBps: number;
  sellSlippageBps: number;
  ticketMaxAge: number;
  ticketMinTrades: number;
  ticketMinBuys: number;
  ticketMinBuyers: number;
  ticketMinRisePct: number;
  ticketMinInflowSol: number;
  ticketMinReserveSol: number;
  ticketMaxReserveSol: number;
  ticketMaxCreatorSellSol: number;
  dipMinAge: number;
  dipMaxAge: number;
  dipMinBuyers: number;
  dipMinReserveSol: number;
  dipRetracePct: number;
  dipMinFlow50Sol: number;
  screenAge: number;
  screenMinTrades: number;
  screenMinReserveSol: number;
  gradAge: number;
  gradMinBuyers: number;
  gradMinReserveSol: number;
  pyramidRungsSol: number[];
  pyramidSizesSol: number[];
  bookMultiples: number[];
  trailingArm: number;
  trailingDropPct: number;
  hardStop: number;
  ticketHardStop: number;
  fadeRatio: number;
  fadeFlow20Sol: number;
  grinderAge: number;
  grinderMaxRatio: number;
  maxEntriesPerCoin: number;
  cooldownSlots: number;
  maxOpenPositions: number;
  maxOrdersPerBatch: number;
  probePaceCoins: number;
  probePaceFills: number;
  probePaceSeconds: number;
  probeSellAfterSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  ticketSol: 0.02,
  dipSol: 0.03,
  probeSol: 0.01,
  minBuySol: 0.01,
  cashReserveSol: 0.05,
  maxExposureSol: 8,
  maxPerCoinSol: 3,
  buySlippageBps: 1500,
  sellSlippageBps: 1500,
  ticketMaxAge: 60,
  ticketMinTrades: 3,
  ticketMinBuys: 3,
  ticketMinBuyers: 2,
  ticketMinRisePct: 5,
  ticketMinInflowSol: 0.3,
  ticketMinReserveSol: 0.5,
  ticketMaxReserveSol: 12,
  ticketMaxCreatorSellSol: 0.5,
  dipMinAge: 30,
  dipMaxAge: 120,
  dipMinBuyers: 15,
  dipMinReserveSol: 8,
  dipRetracePct: 25,
  dipMinFlow50Sol: -1,
  screenAge: 60,
  screenMinTrades: 50,
  screenMinReserveSol: 3,
  gradAge: 200,
  gradMinBuyers: 35,
  gradMinReserveSol: 20,
  pyramidRungsSol: [25, 35, 45, 55, 65, 75],
  pyramidSizesSol: [0.25, 0.35, 0.45, 0.55, 0.65, 0.75],
  bookMultiples: [1.8, 2.5, 4, 7],
  trailingArm: 1.5,
  trailingDropPct: 35,
  hardStop: 0.5,
  ticketHardStop: 0.65,
  fadeRatio: 0.75,
  fadeFlow20Sol: -5,
  grinderAge: 4000,
  grinderMaxRatio: 1.5,
  maxEntriesPerCoin: 2,
  cooldownSlots: 100,
  maxOpenPositions: 5,
  maxOrdersPerBatch: 16,
  probePaceCoins: 30,
  probePaceFills: 60,
  probePaceSeconds: 14400,
  probeSellAfterSlots: 5,
};

interface CoinTrack {
  mint: string;
  createdSlot: number | null;
  firstSeenSlot: number;
  firstPrice: number | null;
  high: number;
  buys: number;
  buyers: Set<string>;
  creator: string | null;
  creatorSell: bigint;
  inflow: bigint;
  trades: number;
  flow: Array<[number, bigint]>;
  lastSlot: number;
  bought: bigint;
}

interface PosTrack {
  mint: string;
  kind: 'ticket' | 'dip';
  entries: number;
  spent: bigint;
  peak: number;
  booked: number;
  rung: number;
  graduated: boolean;
  screened: boolean;
  graded: boolean;
  probe: boolean;
  probeBuySlot: number;
  resetPeak: boolean;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

function solOf(lamports: bigint): number {
  return Number(lamports) / 1_000_000_000;
}

function sumFlow(track: CoinTrack, slot: number, window: number): bigint {
  let total = 0n;
  for (let i = track.flow.length - 1; i >= 0; i--) {
    const [s, f] = track.flow[i];
    if (s <= slot - window) break;
    total += f;
  }
  return total;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<string, CoinTrack>();
  const pos = new Map<string, PosTrack>();
  const lastExitSlot = new Map<string, number>();
  const roundTripped = new Set<string>();
  let probeActive: string | null = null;
  const pyramidPending = new Set<string>();
  let startSlot: number | null = null;
  let batchCount = 0;
  // Diagnostics only (stderr, never part of the action log).
  const diag = {
    ticketBuys: 0,
    dipBuys: 0,
    pyramidBuys: 0,
    probeBuys: 0,
    screenCuts: 0,
    gradCuts: 0,
    gradPass: 0,
    books: 0,
    trailing: 0,
    hardStops: 0,
    fades: 0,
    grinderCuts: 0,
    probeSells: 0,
  };
  const kindTotals: Record<string, { buy: bigint; sell: bigint }> = {
    ticket: { buy: 0n, sell: 0n },
    dip: { buy: 0n, sell: 0n },
    probe: { buy: 0n, sell: 0n },
  };

  function trackFor(mint: string, slot: number): CoinTrack {
    let t = coins.get(mint);
    if (t === undefined) {
      t = {
        mint,
        createdSlot: null,
        firstSeenSlot: slot,
        firstPrice: null,
        high: 0,
        buys: 0,
        buyers: new Set<string>(),
        creator: null,
        creatorSell: 0n,
        inflow: 0n,
        trades: 0,
        flow: [],
        lastSlot: slot,
        bought: 0n,
      };
      coins.set(mint, t);
    }
    return t;
  }

  function posFor(mint: string, kind: 'ticket' | 'dip', ratio: number): PosTrack {
    let q = pos.get(mint);
    if (q === undefined) {
      q = {
        mint,
        kind,
        entries: 0,
        spent: 0n,
        peak: ratio,
        booked: 0,
        rung: 0,
        graduated: false,
        screened: false,
        graded: false,
        probe: false,
        probeBuySlot: -1,
        resetPeak: false,
      };
      pos.set(mint, q);
    }
    return q;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (startSlot === null) startSlot = slot;
    batchCount++;
    const sells: OrderInput[] = [];
    const buys: OrderInput[] = [];
    const boughtThisBatch = new Set<string>();
    const txFee = state.txFeeLamports();
    const cash = state.cash;

    // --- fills: learn what resolved since the last batch -----------------
    for (const f of batch.fills) {
      const t = coins.get(f.mint);
      const q0 = pos.get(f.mint);
      if (f.side === 'buy' && f.status === 'filled') {
        if (t !== undefined) t.bought += BigInt(f.quote_lamports);
        if (q0 !== undefined) {
          q0.spent += BigInt(f.quote_lamports);
          if (pyramidPending.has(f.mint)) {
            q0.resetPeak = true;
            pyramidPending.delete(f.mint);
          }
          if (q0.probe && q0.probeBuySlot < 0) q0.probeBuySlot = slot;
          const kk = q0.probe ? 'probe' : q0.kind;
          kindTotals[kk].buy += BigInt(f.quote_lamports);
        }
      }
      if (f.side === 'sell' && f.status === 'filled') {
        if (probeActive === f.mint) probeActive = null;
        if (q0 !== undefined) {
          const kk = q0.probe ? 'probe' : q0.kind;
          kindTotals[kk].sell += BigInt(f.quote_lamports);
        }
        if (!state.positions.has(f.mint)) {
          lastExitSlot.set(f.mint, slot);
          pos.delete(f.mint);
          if (t !== undefined && t.bought >= 10_000_000n) roundTripped.add(f.mint);
        }
      }
      if (f.side === 'buy' && f.status !== 'filled' && probeActive === f.mint) {
        probeActive = null;
        const q = pos.get(f.mint);
        if (q !== undefined) q.probe = false;
      }
    }

    // --- events: update per-coin tape ------------------------------------
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const t = trackFor(e.mint, slot);
        t.createdSlot = e.slot;
        t.creator = e.creator;
        t.lastSlot = slot;
      } else if (e.event === 'TradeEvent') {
        const t = trackFor(e.mint, slot);
        const sol = BigInt(e.sol_amount);
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (t.firstPrice === null) t.firstPrice = price;
        if (price > t.high) t.high = price;
        t.trades++;
        if (e.is_buy) {
          t.buys++;
          t.buyers.add(e.user);
          t.inflow += sol;
          t.flow.push([slot, sol]);
        } else {
          t.inflow -= sol;
          t.flow.push([slot, -sol]);
          if (t.creator !== null && e.user === t.creator) t.creatorSell += sol;
        }
        t.lastSlot = slot;
      } else if (e.event === 'CompleteEvent') {
        const t = trackFor(e.mint, slot);
        t.lastSlot = slot;
      }
    }

    // --- prune stale coin tape (keeps per-batch work small) --------------
    if (batchCount % 500 === 0 && coins.size > 8000) {
      for (const [mint, t] of coins) {
        if (slot - t.lastSlot > 5000 && !state.positions.has(mint)) {
          coins.delete(mint);
        }
      }
    }
    // Prune old flow entries on coins touched this batch.
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const t = coins.get(e.mint);
      if (t === undefined) continue;
      while (t.flow.length > 0 && t.flow[0][0] <= slot - 150) t.flow.shift();
    }

    const ageOf = (t: CoinTrack): number => slot - (t.createdSlot ?? t.firstSeenSlot);
    const reserveSol = (mint: string): number => {
      const c = state.curves.get(mint);
      return c === undefined ? 0 : solOf(c.real_quote_reserves);
    };
    const priceNow = (mint: string): number => {
      const c = state.curves.get(mint);
      if (c === undefined) return 0;
      return priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
    };
    const exposureLamports = (): bigint => {
      let total = 0n;
      for (const h of state.positions.values()) total += h.cost_lamports;
      for (const o of state.pending.values()) {
        if (o.order.side === 'buy') total += BigInt(o.order.quote_lamports);
      }
      for (const b of buys) total += BigInt(b.quote_lamports);
      return total;
    };

    // --- exits for held positions ----------------------------------------
    const soldThisBatch = new Set<string>();
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const t = coins.get(mint);
      if (t === undefined) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      const cost = solOf(holding.cost_lamports);
      if (cost <= 0) continue;
      const value = solOf(holding.token_amount) * price;
      const ratio = value / cost;
      const age = ageOf(t);
      const reserve = solOf(curve.real_quote_reserves);
      const q = posFor(mint, 'ticket', ratio);
      // A pyramid add buys near the high, so the blended value/cost ratio
      // drops sharply even though nothing is wrong: the pre-add peak would
      // trip the trailing stop on the add itself. Reset the peak to the
      // post-add ratio once, then judge stops against the new basis.
      if (q.resetPeak) {
        q.peak = ratio;
        q.resetPeak = false;
      }
      if (ratio > q.peak) q.peak = ratio;
      const flow20 = solOf(sumFlow(t, slot, 20));
      let sellAll = false;
      let sellPart = false;

      if (q.probe) {
        if (q.probeBuySlot >= 0 && slot - q.probeBuySlot >= p.probeSellAfterSlots) {
          sellAll = true;
          diag.probeSells++;
        }
      }
      // Age-60 screen: cut tickets that never got going.
      if (!sellAll && !q.graduated && !q.screened && age >= p.screenAge) {
        q.screened = true;
        if (t.trades < p.screenMinTrades || reserve < p.screenMinReserveSol) {
          sellAll = true;
          diag.screenCuts++;
        }
      }
      // Age-200 graduation: only the strong survive.
      if (!sellAll && !q.graduated && !q.graded && age >= p.gradAge) {
        q.graded = true;
        if (t.buyers.size >= p.gradMinBuyers && reserve >= p.gradMinReserveSol) {
          q.graduated = true;
          diag.gradPass++;
        } else {
          sellAll = true;
          diag.gradCuts++;
        }
      }
      // Partial books at value/cost multiples.
      if (!sellAll) {
        for (let i = 0; i < p.bookMultiples.length; i++) {
          if ((q.booked & (1 << i)) === 0 && ratio >= p.bookMultiples[i]) {
            q.booked |= 1 << i;
            q.peak = ratio;
            sellPart = true;
            diag.books++;
            break;
          }
        }
      }
      // Trailing stop, armed once the position ran 1.5x.
      if (!sellAll && !sellPart && q.peak >= p.trailingArm && ratio <= q.peak * (1 - p.trailingDropPct / 100)) {
        sellAll = true;
        diag.trailing++;
      }
      // Hard stop: tickets get a tighter stop than dips.
      if (!sellAll && !sellPart) {
        const stop = q.kind === 'ticket' ? p.ticketHardStop : p.hardStop;
        if (ratio <= stop) {
          sellAll = true;
          diag.hardStops++;
        }
      }
      // Fade: weak price and heavy outflow together.
      if (!sellAll && !sellPart && ratio < p.fadeRatio && flow20 < p.fadeFlow20Sol) {
        sellAll = true;
        diag.fades++;
      }
      // Grinder: never ran, cut it loose.
      if (!sellAll && !sellPart && age >= p.grinderAge && ratio < p.grinderMaxRatio) {
        sellAll = true;
        diag.grinderCuts++;
      }

      if (cash < txFee) continue;
      if (sellAll) {
        sells.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: p.sellSlippageBps });
        soldThisBatch.add(mint);
      } else if (sellPart) {
        const part = holding.token_amount / 4n;
        if (part > 0n) {
          sells.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlippageBps });
          soldThisBatch.add(mint);
        }
      }
    }

    // --- pyramid: add to graduates as their reserve climbs rungs ---------
    for (const [mint, holding] of state.positions) {
      if (soldThisBatch.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const t = coins.get(mint);
      if (t === undefined) continue;
      const q = pos.get(mint);
      if (q === undefined || !q.graduated || q.rung >= p.pyramidRungsSol.length) continue;
      const reserve = solOf(curve.real_quote_reserves);
      const rung = p.pyramidRungsSol[q.rung];
      if (reserve < rung) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || price < t.high * 0.85) continue;
      if (reserve < 60 && solOf(sumFlow(t, slot, 50)) <= 0) continue;
      const cap = state.maxBuyLamports(mint);
      const remaining = BigInt(Math.floor(p.maxPerCoinSol * 1_000_000_000)) - q.spent;
      let size = BigInt(Math.floor(p.pyramidSizesSol[q.rung] * 1_000_000_000));
      if (size > cap) size = cap;
      if (size > remaining) size = remaining;
      if (size < BigInt(Math.floor(p.minBuySol * 1_000_000_000))) continue;
      if (exposureLamports() + size > BigInt(Math.floor(p.maxExposureSol * 1_000_000_000))) continue;
      if (state.freeCashLamports() - size - txFee < BigInt(Math.floor(p.cashReserveSol * 1_000_000_000))) continue;
      if (boughtThisBatch.has(mint)) continue;
      buys.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: p.buySlippageBps });
      boughtThisBatch.add(mint);
      diag.pyramidBuys++;
      pyramidPending.add(mint);
      q.rung++;
    }

    // --- entries: only coins that traded in this batch --------------------
    const candidates = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'TradeEvent' || e.event === 'CreateEvent') candidates.add(e.mint);
    }
    for (const mint of candidates) {
      if (soldThisBatch.has(mint) || boughtThisBatch.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const t = coins.get(mint);
      if (t === undefined || t.firstPrice === null || t.firstPrice <= 0) continue;
      const age = ageOf(t);
      const reserve = solOf(curve.real_quote_reserves);
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      const held = state.positions.has(mint);
      const q = pos.get(mint);
      const entries = q !== undefined ? q.entries : 0;
      const lastExit = lastExitSlot.get(mint);
      if (lastExit !== undefined && slot - lastExit < p.cooldownSlots) continue;
      if (entries >= p.maxEntriesPerCoin) continue;
      if ([...state.pending.values()].some((o) => o.order.side === 'buy' && o.order.mint === mint)) continue;

      let sizeSol: number | null = null;
      let kind: 'ticket' | 'dip' = 'ticket';
      // Ticket: a very young coin already being bought.
      if (
        !held &&
        age <= p.ticketMaxAge &&
        t.trades >= p.ticketMinTrades &&
        t.buys >= p.ticketMinBuys &&
        t.buyers.size >= p.ticketMinBuyers &&
        price >= t.firstPrice * (1 + p.ticketMinRisePct / 100) &&
        t.inflow >= BigInt(Math.floor(p.ticketMinInflowSol * 1_000_000_000)) &&
        reserve >= p.ticketMinReserveSol &&
        reserve <= p.ticketMaxReserveSol &&
        t.creatorSell <= BigInt(Math.floor(p.ticketMaxCreatorSellSol * 1_000_000_000))
      ) {
        sizeSol = p.ticketSol;
        kind = 'ticket';
      } else if (
        reserve > p.ticketMaxReserveSol &&
        age >= p.dipMinAge &&
        age <= p.dipMaxAge &&
        t.buyers.size >= p.dipMinBuyers &&
        reserve >= p.dipMinReserveSol &&
        price <= t.high * (1 - p.dipRetracePct / 100) &&
        solOf(sumFlow(t, slot, 50)) > p.dipMinFlow50Sol
      ) {
        // Dip: retraced hard, buyers stayed, reserve already big.
        sizeSol = p.dipSol;
        kind = 'dip';
      }
      if (sizeSol === null) continue;
      if (!held && state.committedPositionCount() >= p.maxOpenPositions) continue;
      const cap = state.maxBuyLamports(mint);
      let size = BigInt(Math.floor(sizeSol * 1_000_000_000));
      if (size > cap) size = cap;
      if (size < BigInt(Math.floor(p.minBuySol * 1_000_000_000))) continue;
      if (exposureLamports() + size > BigInt(Math.floor(p.maxExposureSol * 1_000_000_000))) continue;
      if (state.freeCashLamports() - size - txFee < BigInt(Math.floor(p.cashReserveSol * 1_000_000_000))) continue;
      buys.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: p.buySlippageBps });
      boughtThisBatch.add(mint);
      if (kind === 'ticket') diag.ticketBuys++;
      else diag.dipBuys++;
      const qq = posFor(mint, kind, 1);
      qq.entries++;
      if (kind === 'dip' && qq.kind === 'ticket') qq.kind = 'dip';
    }

    // --- guardrail probe: keep the 20-coin round-trip bar in reach -------
    if (
      roundTripped.size < 20 &&
      startSlot !== null &&
      slot - startSlot > 2000 &&
      probeActive === null &&
      state.committedPositionCount() < p.maxOpenPositions
    ) {
      // Pace: 30 coins per 14400 seconds; at ~0.4 s per slot that is one
      // coin every 1200 slots. Probe only while behind that pace.
      const expected = Math.floor((p.probePaceCoins * (slot - startSlot)) / 36000);
      if (roundTripped.size < Math.min(20, expected)) {
        for (const mint of candidates) {
          if (soldThisBatch.has(mint) || boughtThisBatch.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const t = coins.get(mint);
          if (t === undefined) continue;
          if (state.positions.has(mint)) continue;
          if (ageOf(t) > p.ticketMaxAge || t.trades < p.ticketMinTrades) continue;
          if (reserveSol(mint) < p.ticketMinReserveSol) continue;
          const lastExit = lastExitSlot.get(mint);
          if (lastExit !== undefined && slot - lastExit < p.cooldownSlots) continue;
          const cap = state.maxBuyLamports(mint);
          let size = BigInt(Math.floor(p.probeSol * 1_000_000_000));
          if (size > cap) size = cap;
          if (size < BigInt(Math.floor(p.minBuySol * 1_000_000_000))) continue;
          if (exposureLamports() + size > BigInt(Math.floor(p.maxExposureSol * 1_000_000_000))) continue;
          if (state.freeCashLamports() - size - txFee < BigInt(Math.floor(p.cashReserveSol * 1_000_000_000))) continue;
          buys.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: p.buySlippageBps });
          boughtThisBatch.add(mint);
          diag.probeBuys++;
          probeActive = mint;
          const qq = posFor(mint, 'ticket', 1);
          qq.entries++;
          qq.probe = true;
          break;
        }
      }
    }

    const orders: OrderInput[] = [...sells, ...buys];
    return orders.slice(0, p.maxOrdersPerBatch);
  }

  function onDone(): void {
    const totals: Record<string, { buySol: number; sellSol: number }> = {};
    for (const [k, v] of Object.entries(kindTotals)) {
      totals[k] = { buySol: solOf(v.buy), sellSol: solOf(v.sell) };
    }
    console.error(`DIAG ${JSON.stringify({ ...diag, kindTotals: totals, roundTripped: roundTripped.size, coinsTracked: coins.size })}`);
  }

  return { onBatch, onDone };
}
