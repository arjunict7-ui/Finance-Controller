import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import db from './db';

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/summary', (req, res) => {
  const run = db.prepare('SELECT * FROM run_log ORDER BY ran_at DESC LIMIT 1').get() as any;

  if (!run) {
    return res.json({
      hasData: false,
      message: 'No reconciliation run found yet. Run: npm run pipeline',
    });
  }

  const matchRate = (((run.exact_matches + run.fuzzy_matches) / run.total_ledger) * 100).toFixed(1);
  const exceptionCount = db.prepare('SELECT COUNT(*) as c FROM exceptions').get() as any;

  const byReason = db
    .prepare('SELECT reason_code, COUNT(*) as count FROM exceptions GROUP BY reason_code')
    .all();

  res.json({
    hasData: true,
    ranAt: run.ran_at,
    totalLedger: run.total_ledger,
    totalSettlement: run.total_settlement,
    exactMatches: run.exact_matches,
    fuzzyMatches: run.fuzzy_matches,
    unmatched: run.unmatched,
    matchRate: Number(matchRate),
    exceptionCount: exceptionCount.c,
    byReason,
  });
});

app.get('/api/matches', (req, res) => {
  const rows = db
    .prepare(
      `SELECT m.id, m.match_type, m.matched_at,
              l.order_id, l.customer, l.amount as ledger_amount, l.order_date,
              s.reference_id, s.settled_amount, s.fee, s.settlement_date
       FROM matches m
       JOIN ledger_records l ON m.ledger_id = l.id
       JOIN settlement_records s ON m.settlement_id = s.id
       ORDER BY m.id`
    )
    .all();
  res.json(rows);
});

app.get('/api/exceptions', (req, res) => {
  const rows = db
    .prepare(
      `SELECT e.id, e.reason_code, e.detail, e.explanation, e.status,
              l.order_id, l.customer, l.amount as ledger_amount,
              s.reference_id, s.settled_amount
       FROM exceptions e
       LEFT JOIN ledger_records l ON e.ledger_id = l.id
       LEFT JOIN settlement_records s ON e.settlement_id = s.id
       ORDER BY e.id`
    )
    .all();
  res.json(rows);
});

app.post('/api/exceptions/:id/resolve', (req, res) => {
  db.prepare('UPDATE exceptions SET status = ? WHERE id = ?').run('resolved', req.params.id);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Finance controller dashboard running at http://localhost:${PORT}`);
});
