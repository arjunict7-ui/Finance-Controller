// Generates two synthetic sources that a real merchant would actually have:
// an internal order ledger, and a payment gateway settlement report.
// The two are deliberately inconsistent in the ways real data actually is -
// rounding differences, settlement lag, a few orders that never got paid out,
// a couple of duplicates, and one or two partial refunds that will never
// cleanly auto-resolve. That last bit matters - a dataset with zero unresolved
// cases doesn't prove anything.

import db, { resetTables } from './db';

const CUSTOMERS = [
  'Ramesh Kumar', 'Priya Sharma', 'Arjun Nair', 'Sneha Iyer', 'Vikram Singh',
  'Divya Menon', 'Karthik Raj', 'Anjali Gupta', 'Suresh Babu', 'Meera Pillai',
  'Rahul Verma', 'Lakshmi Rao', 'Aditya Joshi', 'Pooja Reddy', 'Naveen Kumar',
  'Kavya Krishnan', 'Rohit Malhotra', 'Sanjana Desai', 'Manoj Pillai', 'Deepa Nair',
];

function pad(n: number, width = 4) {
  return String(n).padStart(width, '0');
}

function randomAmount() {
  const base = Math.floor(Math.random() * 45000) + 500;
  return Math.round(base * 100) / 100;
}

function addDays(dateStr: string, days: number) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function randomDateInAugust() {
  const day = Math.floor(Math.random() * 20) + 1;
  return `2026-08-${String(day).padStart(2, '0')}`;
}

interface LedgerRow {
  id: string;
  order_id: string;
  customer: string;
  amount: number;
  order_date: string;
}

interface SettlementRow {
  id: string;
  reference_id: string;
  order_id: string | null;
  settled_amount: number;
  fee: number;
  settlement_date: string;
}

function run() {
  resetTables();

  const ledgerRows: LedgerRow[] = [];
  const settlementRows: SettlementRow[] = [];

  const TOTAL_ORDERS = 70;

  const insertLedger = db.prepare(
    `INSERT INTO ledger_records (id, order_id, customer, amount, order_date) VALUES (?, ?, ?, ?, ?)`
  );
  const insertSettlement = db.prepare(
    `INSERT INTO settlement_records (id, reference_id, order_id, settled_amount, fee, settlement_date) VALUES (?, ?, ?, ?, ?, ?)`
  );

  for (let i = 1; i <= TOTAL_ORDERS; i++) {
    const orderId = `ORD-${pad(i)}`;
    const customer = CUSTOMERS[Math.floor(Math.random() * CUSTOMERS.length)];
    const amount = randomAmount();
    const orderDate = randomDateInAugust();

    ledgerRows.push({
      id: `L-${pad(i)}`,
      order_id: orderId,
      customer,
      amount,
      order_date: orderDate,
    });
  }

  // Bucket the 70 orders into different reconciliation scenarios so the
  // final set has a realistic mix rather than a suspiciously clean 1:1 map.
  const shuffled = [...ledgerRows].sort(() => Math.random() - 0.5);

  const exactMatchCount = 48;
  const fuzzyRoundingCount = 8;
  const settlementLagCount = 5;
  const missingSettlementCount = 4; // paid by customer, gateway never settled - real lost/pending revenue
  const partialRefundCount = 3; // amounts will never cleanly match - genuinely needs a human
  const duplicateSettlementCount = 2;
  // remainder goes unused on the ledger side to keep totals honest

  let cursor = 0;
  let settlementCounter = 1;

  // 1. Exact matches - reference ID lines up, amount lines up, settled next day
  for (let i = 0; i < exactMatchCount; i++) {
    const row = shuffled[cursor++];
    settlementRows.push({
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR${row.order_id.replace('ORD-', '')}`,
      order_id: row.order_id,
      settled_amount: row.amount,
      fee: Math.round(row.amount * 0.02 * 100) / 100,
      settlement_date: addDays(row.order_date, 1),
    });
  }

  // 2. Fuzzy - amount off by a small rounding/fee discrepancy, still same-day-ish
  for (let i = 0; i < fuzzyRoundingCount; i++) {
    const row = shuffled[cursor++];
    const drift = Math.random() < 0.5 ? -1 : 1;
    const settled = Math.round((row.amount + drift * (Math.random() * 3 + 1)) * 100) / 100;
    settlementRows.push({
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR${row.order_id.replace('ORD-', '')}`,
      order_id: row.order_id,
      settled_amount: settled,
      fee: Math.round(row.amount * 0.02 * 100) / 100,
      settlement_date: addDays(row.order_date, 1),
    });
  }

  // 3. Settlement lag - amount matches exactly, but the settlement lands
  // 4-6 days later, well outside the usual T+1/T+2 window
  for (let i = 0; i < settlementLagCount; i++) {
    const row = shuffled[cursor++];
    settlementRows.push({
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR${row.order_id.replace('ORD-', '')}`,
      order_id: row.order_id,
      settled_amount: row.amount,
      fee: Math.round(row.amount * 0.02 * 100) / 100,
      settlement_date: addDays(row.order_date, 4 + Math.floor(Math.random() * 3)),
    });
  }

  // 4. Missing settlement entirely - order exists in ledger, gateway never paid out
  for (let i = 0; i < missingSettlementCount; i++) {
    cursor++; // consume the ledger row, add nothing to settlement side
  }

  // 5. Partial refund - settlement is meaningfully lower because part of the
  // order was refunded after the fact. No clean rule resolves this correctly.
  for (let i = 0; i < partialRefundCount; i++) {
    const row = shuffled[cursor++];
    const refundedAmount = Math.round((row.amount * (0.2 + Math.random() * 0.3)) * 100) / 100;
    settlementRows.push({
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR${row.order_id.replace('ORD-', '')}`,
      order_id: row.order_id,
      settled_amount: Math.round((row.amount - refundedAmount) * 100) / 100,
      fee: Math.round(row.amount * 0.02 * 100) / 100,
      settlement_date: addDays(row.order_date, 2),
    });
  }

  // 6. Duplicate settlement - gateway accidentally reports the same order twice
  for (let i = 0; i < duplicateSettlementCount; i++) {
    const row = shuffled[cursor++];
    const settlementEntry = {
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR${row.order_id.replace('ORD-', '')}`,
      order_id: row.order_id,
      settled_amount: row.amount,
      fee: Math.round(row.amount * 0.02 * 100) / 100,
      settlement_date: addDays(row.order_date, 1),
    };
    settlementRows.push(settlementEntry);
    settlementRows.push({
      ...settlementEntry,
      id: `S-${pad(settlementCounter++)}`,
    });
  }

  // 7. A couple of settlement-only records with no matching ledger entry at
  // all - e.g. a stale reference or a manual gateway adjustment
  for (let i = 0; i < 2; i++) {
    settlementRows.push({
      id: `S-${pad(settlementCounter++)}`,
      reference_id: `UTR-ADJ-${pad(i + 1, 3)}`,
      order_id: null,
      settled_amount: randomAmount(),
      fee: 0,
      settlement_date: randomDateInAugust(),
    });
  }

  for (const row of ledgerRows) {
    insertLedger.run(row.id, row.order_id, row.customer, row.amount, row.order_date);
  }
  for (const row of settlementRows) {
    insertSettlement.run(
      row.id,
      row.reference_id,
      row.order_id,
      row.settled_amount,
      row.fee,
      row.settlement_date
    );
  }

  console.log(`Generated ${ledgerRows.length} ledger records and ${settlementRows.length} settlement records.`);
  console.log(`Scenario mix -> exact: ${exactMatchCount}, fuzzy rounding: ${fuzzyRoundingCount}, settlement lag: ${settlementLagCount}, missing settlement: ${missingSettlementCount}, partial refund: ${partialRefundCount}, duplicates: ${duplicateSettlementCount}, settlement-only: 2`);
}

run();
