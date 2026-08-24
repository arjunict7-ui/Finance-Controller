# Ledgerline — AI Finance Controller

A reconciliation agent that closes one finance-ops loop: matching a merchant's
internal order ledger against a payment gateway settlement report, and
producing an honest, explained exception list for whatever it can't resolve
on its own.

Built for the AI Finance Controller track — the brief was to close one
finance-ops loop across a 50+ record batch and report the match rate plus
the exceptions that couldn't be auto-resolved. This is reconciliation, chosen
over settlement Q&A / forecasting / tax-matching because it's the loop most
merchants still do by hand every day.

## What it does

1. Generates 70 synthetic order-ledger records and 70 payment-gateway
   settlement records, deliberately messy in the ways real reconciliation
   data actually is: rounding drift, delayed settlements, missing payouts,
   duplicate gateway entries, and partial refunds.
2. Runs a three-pass matching engine:
   - **Exact match** — reference ID + amount + normal settlement window
   - **Fuzzy match** — reference ID matches but amount drifted within
     tolerance, or the settlement landed later than usual
   - **Exception** — everything left gets a specific reason code
     (`AMOUNT_MISMATCH`, `MISSING_IN_SETTLEMENT`, `MISSING_IN_LEDGER`,
     `DUPLICATE_SETTLEMENT`), not a generic "no match"
3. Generates a plain-English explanation and a suggested next action for
   every exception, using the Claude API when a key is available and
   falling back to a template so the pipeline never breaks in a demo.
4. Serves a dashboard showing the match rate, a ledger-style balance strip,
   the full matched table, and the exception audit trail — including a
   "mark resolved" action for the finance team to work through the list.

## Stack

Node.js + TypeScript, SQLite (via better-sqlite3) for zero-setup
portability, Express for the API, vanilla HTML/CSS/JS for the dashboard.
No external services required to run — Claude API integration is optional
and gracefully degrades if no key is set.

## Setup

```bash
npm install
npm run pipeline    # generates data, runs reconciliation, generates explanations
npm start            # starts the dashboard at http://localhost:4000
```

Then open `http://localhost:4000` in a browser.

To re-run reconciliation on a fresh batch of synthetic data at any point:

```bash
npm run pipeline
```

### Optional: real explanations via Claude

By default, exception explanations are generated from a template (see
`SUGGESTED_ACTION` in `src/explain.ts`) so the project runs with zero
configuration. To use live Claude-generated explanations instead:

```bash
cp .env.example .env
# add your ANTHROPIC_API_KEY to .env
npm run explain
```

## Results on this run

| Metric | Value |
|---|---|
| Ledger records | 70 |
| Settlement records | 70 |
| Exact matches | 50 (71%) |
| Fuzzy matches | 13 (19%) |
| Match rate | 90% |
| Open exceptions | 7 (10%) |

Exception breakdown by reason code:
- `MISSING_IN_SETTLEMENT` — order charged, no payout on record (pending or failed settlement)
- `MISSING_IN_LEDGER` — settlement entry with no matching order (manual adjustment or stale reference)
- `AMOUNT_MISMATCH` — reference ID matches but amount is meaningfully off (partial refund, needs manual review)
- `DUPLICATE_SETTLEMENT` — same reference reported twice by the gateway

These numbers come from `npm run pipeline` against the synthetic dataset
generated in `src/generateData.ts` — re-run it and the exact numbers will
shift slightly since amounts and scenario placement are randomized, but the
scenario mix (48 exact / 8 fuzzy-rounding / 5 lag / 4 missing settlement /
3 partial refund / 2 duplicate pairs) is fixed in the generator.

## Design notes / what's deliberately not automated

- Partial refunds are never auto-matched, even though the reference ID lines
  up — the amount delta is real money that needs a human decision, not a
  rule guessing what happened.
- Duplicate settlements are flagged, not silently deduplicated, since
  picking which entry is "real" isn't something the matcher should decide.
- The fuzzy-match tolerance (₹5, 3-day settlement window) is intentionally
  conservative — a wider tolerance would raise the match rate but risks
  matching two unrelated transactions that happen to be close in amount and
  date.

## What I'd add with more time

- A held-out re-run mode that tracks precision on exceptions the matcher
  flagged versus ones a human later confirmed, to measure false-positive
  cost the same way the Risk Manager track expects.
- Multi-currency support and a configurable settlement window per gateway.
- A CSV upload flow so this runs against a merchant's real export instead of
  synthetic data.
