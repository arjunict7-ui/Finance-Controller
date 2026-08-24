import Database from 'better-sqlite3';
import path from 'path';

const dbPath = path.join(__dirname, '..', 'finance.db');
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS ledger_records (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  customer TEXT,
  amount REAL NOT NULL,
  order_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settlement_records (
  id TEXT PRIMARY KEY,
  reference_id TEXT NOT NULL,
  order_id TEXT,
  settled_amount REAL NOT NULL,
  fee REAL DEFAULT 0,
  settlement_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  settlement_id TEXT NOT NULL,
  match_type TEXT NOT NULL,
  matched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exceptions (
  id TEXT PRIMARY KEY,
  ledger_id TEXT,
  settlement_id TEXT,
  reason_code TEXT NOT NULL,
  detail TEXT NOT NULL,
  explanation TEXT,
  status TEXT DEFAULT 'open'
);

CREATE TABLE IF NOT EXISTS run_log (
  id TEXT PRIMARY KEY,
  ran_at TEXT NOT NULL,
  total_ledger INTEGER,
  total_settlement INTEGER,
  exact_matches INTEGER,
  fuzzy_matches INTEGER,
  unmatched INTEGER
);
`);

export function resetTables() {
  db.exec(`
    DELETE FROM matches;
    DELETE FROM exceptions;
    DELETE FROM ledger_records;
    DELETE FROM settlement_records;
    DELETE FROM run_log;
  `);
}

export default db;
