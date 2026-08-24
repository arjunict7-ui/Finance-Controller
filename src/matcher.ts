// Core reconciliation logic. Runs in three passes, cheapest and most
// confident first:
//   1. exact match on reference ID
//   2. fuzzy match on amount (within tolerance) + date (within a settlement
//      lag window), for records exact matching couldn't place
//   3. whatever's left goes into the exception list with a specific reason
//      code, not a generic "no match"
//
// Deliberately not doing anything clever/ML here for pass 1 and 2 - reference
// ID and amount/date matching is what an actual finance team does by hand,
// so the rules mirror that.

import db from './db';

const AMOUNT_TOLERANCE = 5; // rupees, covers small fee/rounding drift
const SETTLEMENT_LAG_DAYS = 3; // T+1/T+2 is normal, beyond that gets flagged

interface Ledger {
  id: string;
  order_id: string;
  customer: string;
  amount: number;
  order_date: string;
}

interface Settlement {
  id: string;
  reference_id: string;
  order_id: string | null;
  settled_amount: number;
  fee: number;
  settlement_date: string;
}

function daysBetween(a: string, b: string) {
  const d1 = new Date(a).getTime();
  const d2 = new Date(b).getTime();
  return Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
}

function referenceMatchesOrder(referenceId: string, orderId: string) {
  return referenceId === `UTR${orderId.replace('ORD-', '')}`;
}

function runReconciliation() {
  const ledgerRecords = db.prepare('SELECT * FROM ledger_records').all() as Ledger[];
  const settlementRecords = db.prepare('SELECT * FROM settlement_records').all() as Settlement[];

  db.exec('DELETE FROM matches; DELETE FROM exceptions; DELETE FROM run_log;');

  const insertMatch = db.prepare(
    `INSERT INTO matches (id, ledger_id, settlement_id, match_type, matched_at) VALUES (?, ?, ?, ?, ?)`
  );
  const insertException = db.prepare(
    `INSERT INTO exceptions (id, ledger_id, settlement_id, reason_code, detail) VALUES (?, ?, ?, ?, ?)`
  );

  const usedSettlementIds = new Set<string>();
  const matchedLedgerIds = new Set<string>();
  let matchCounter = 1;
  let exceptionCounter = 1;
  let exactCount = 0;
  let fuzzyCount = 0;

  // Pass 1: exact reference ID match, amounts equal, within normal lag window
  for (const ledger of ledgerRecords) {
    const candidate = settlementRecords.find(
      (s) =>
        !usedSettlementIds.has(s.id) &&
        referenceMatchesOrder(s.reference_id, ledger.order_id) &&
        Math.abs(s.settled_amount - ledger.amount) < 0.01
    );

    if (candidate) {
      const lag = daysBetween(ledger.order_date, candidate.settlement_date);
      if (lag <= SETTLEMENT_LAG_DAYS) {
        insertMatch.run(`M-${matchCounter++}`, ledger.id, candidate.id, 'exact', new Date().toISOString());
        usedSettlementIds.add(candidate.id);
        matchedLedgerIds.add(ledger.id);
        exactCount++;
      }
    }
  }

  // Pass 2: fuzzy match - reference ID matches but amount drifted, OR amount
  // matches but settlement took longer than the normal window
  for (const ledger of ledgerRecords) {
    if (matchedLedgerIds.has(ledger.id)) continue;

    const candidate = settlementRecords.find(
      (s) => !usedSettlementIds.has(s.id) && referenceMatchesOrder(s.reference_id, ledger.order_id)
    );

    if (!candidate) continue;

    const amountDelta = Math.abs(candidate.settled_amount - ledger.amount);
    const lag = daysBetween(ledger.order_date, candidate.settlement_date);

    if (amountDelta <= AMOUNT_TOLERANCE && lag > SETTLEMENT_LAG_DAYS) {
      insertMatch.run(`M-${matchCounter++}`, ledger.id, candidate.id, 'fuzzy_lag', new Date().toISOString());
      usedSettlementIds.add(candidate.id);
      matchedLedgerIds.add(ledger.id);
      fuzzyCount++;
      continue;
    }

    if (amountDelta <= AMOUNT_TOLERANCE && lag <= SETTLEMENT_LAG_DAYS) {
      insertMatch.run(`M-${matchCounter++}`, ledger.id, candidate.id, 'fuzzy_amount', new Date().toISOString());
      usedSettlementIds.add(candidate.id);
      matchedLedgerIds.add(ledger.id);
      fuzzyCount++;
      continue;
    }

    // Reference ID lines up but the amount is way off - almost certainly a
    // partial refund, not something a rule should silently auto-match.
    if (amountDelta > AMOUNT_TOLERANCE) {
      const shortfall = Math.round((ledger.amount - candidate.settled_amount) * 100) / 100;
      insertException.run(
        `E-${exceptionCounter++}`,
        ledger.id,
        candidate.id,
        'AMOUNT_MISMATCH',
        `Ledger amount ₹${ledger.amount.toFixed(2)} vs settled ₹${candidate.settled_amount.toFixed(2)} (short by ₹${shortfall.toFixed(2)}). Reference ID matches, so this is the same order - likely a partial refund applied after settlement.`
      );
      usedSettlementIds.add(candidate.id);
      matchedLedgerIds.add(ledger.id);
    }
  }

  // Pass 3: anything left in the ledger with no settlement at all
  for (const ledger of ledgerRecords) {
    if (matchedLedgerIds.has(ledger.id)) continue;
    insertException.run(
      `E-${exceptionCounter++}`,
      ledger.id,
      null,
      'MISSING_IN_SETTLEMENT',
      `Order ${ledger.order_id} for ₹${ledger.amount.toFixed(2)} (${ledger.customer}) has no corresponding settlement record. Either the payout is still pending or it never settled.`
    );
  }

  // Anything left in settlements with no ledger match - duplicates or
  // orphaned/adjustment entries
  const remainingSettlements = settlementRecords.filter((s) => !usedSettlementIds.has(s.id));
  const seenRefs = new Map<string, Settlement[]>();
  for (const s of remainingSettlements) {
    const list = seenRefs.get(s.reference_id) || [];
    list.push(s);
    seenRefs.set(s.reference_id, list);
  }

  for (const [ref, group] of seenRefs) {
    if (group.length > 1) {
      for (const dupe of group) {
        insertException.run(
          `E-${exceptionCounter++}`,
          null,
          dupe.id,
          'DUPLICATE_SETTLEMENT',
          `Settlement ${dupe.id} (reference ${ref}, ₹${dupe.settled_amount.toFixed(2)}) appears ${group.length} times in the settlement report for what looks like one order.`
        );
      }
    } else {
      const s = group[0];
      insertException.run(
        `E-${exceptionCounter++}`,
        null,
        s.id,
        'MISSING_IN_LEDGER',
        `Settlement ${s.id} (reference ${ref}, ₹${s.settled_amount.toFixed(2)}) doesn't correspond to any order in the ledger. Could be a manual gateway adjustment or a stale/incorrect reference.`
      );
    }
  }

  const totalLedger = ledgerRecords.length;
  const totalSettlement = settlementRecords.length;
  const unmatched = totalLedger - exactCount - fuzzyCount;

  db.prepare(
    `INSERT INTO run_log (id, ran_at, total_ledger, total_settlement, exact_matches, fuzzy_matches, unmatched)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('RUN-1', new Date().toISOString(), totalLedger, totalSettlement, exactCount, fuzzyCount, unmatched);

  const matchRate = (((exactCount + fuzzyCount) / totalLedger) * 100).toFixed(1);

  console.log(`Reconciliation complete.`);
  console.log(`  Ledger records:       ${totalLedger}`);
  console.log(`  Settlement records:   ${totalSettlement}`);
  console.log(`  Exact matches:        ${exactCount}`);
  console.log(`  Fuzzy matches:        ${fuzzyCount}`);
  console.log(`  Match rate:           ${matchRate}%`);
  console.log(`  Exceptions raised:    ${exceptionCounter - 1}`);
}

runReconciliation();
