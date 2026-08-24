// Turns a raw reason code + detail string into something a finance person
// would actually want to read, and a suggested next action. Uses the Claude
// API if ANTHROPIC_API_KEY is set in the environment; otherwise falls back to
// a template-based explanation so the pipeline never breaks in a demo just
// because a key wasn't configured.

import 'dotenv/config';
import db from './db';

interface ExceptionRow {
  id: string;
  ledger_id: string | null;
  settlement_id: string | null;
  reason_code: string;
  detail: string;
}

const SUGGESTED_ACTION: Record<string, string> = {
  AMOUNT_MISMATCH: 'Needs finance review - verify refund and reconcile the shortfall manually.',
  MISSING_IN_SETTLEMENT: 'Check with payment gateway - confirm if payout is pending or failed.',
  MISSING_IN_LEDGER: 'Verify with gateway if this is a manual adjustment; if not, investigate as unrecorded revenue.',
  DUPLICATE_SETTLEMENT: 'Flag to gateway support - one of these entries is likely a reporting duplicate, not double revenue.',
};

function fallbackExplanation(row: ExceptionRow): string {
  const action = SUGGESTED_ACTION[row.reason_code] || 'Needs manual review.';
  return `${row.detail} Suggested action: ${action}`;
}

async function explainWithClaude(row: ExceptionRow): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 200,
        messages: [
          {
            role: 'user',
            content: `You are a finance ops assistant. In 2 short sentences, explain this reconciliation exception to a finance analyst and suggest one concrete next action. Be direct, no preamble.\n\nReason code: ${row.reason_code}\nDetail: ${row.detail}`,
          },
        ],
      }),
    });

    if (!response.ok) return null;
    const data: any = await response.json();
    const textBlock = data.content?.find((b: any) => b.type === 'text');
    return textBlock?.text?.trim() || null;
  } catch (err) {
    console.error('Claude explanation call failed, falling back to template:', err);
    return null;
  }
}

async function run() {
  const exceptions = db.prepare('SELECT * FROM exceptions').all() as ExceptionRow[];
  const update = db.prepare('UPDATE exceptions SET explanation = ? WHERE id = ?');

  let usedClaude = 0;
  let usedFallback = 0;

  for (const row of exceptions) {
    const claudeExplanation = await explainWithClaude(row);
    if (claudeExplanation) {
      update.run(claudeExplanation, row.id);
      usedClaude++;
    } else {
      update.run(fallbackExplanation(row), row.id);
      usedFallback++;
    }
  }

  console.log(`Explained ${exceptions.length} exceptions (${usedClaude} via Claude, ${usedFallback} via fallback template).`);
}

run();
