/**
 * Tools for checking documents (an expense report, receipts) against the card
 * charges in the database. The model reads the document and passes its lines;
 * the pairing itself is done here, in the browser, by `documentMatching.ts`:
 * which lines are subtotals or totals, which charge belongs to which line, and
 * which line was paid as several charges (a ride and its tip).
 */
import { buildBoundedSelect, type AiDatabaseToolContext, type AiToolExecutor } from '@/lib/aiDatabaseTools';
import { addDaysISO, isDateOnly } from '@/lib/dateOnly';
import {
  DEFAULT_DAY_WINDOW,
  DocumentMatchingError,
  MAX_MATCH_CANDIDATES,
  matchDocumentLines,
  type DocumentLineInput,
  type MatchCandidate,
  type MatchedCharge,
} from '@/lib/documentMatching';
import type { AiToolDefinition } from '@/types/aiTools';
import { validateToolArguments } from './toolSchema';

/** Charges no line used are listed up to this many; the summary has the full count. */
export const MAX_LEFTOVER_CHARGES = 50;
const QUERY_TIMEOUT_MS = 10000;

const matchDocumentLinesTool: AiToolDefinition = {
  name: 'match_document_lines',
  description:
    'Match the lines of a document (an expense report, a receipt, a statement) to the card charges in the database. Pass every line in document order, subtotals and totals included. The tool decides which lines are rollups of other lines (those are checks of the sums, never matched to a charge), finds the charge for each item, pairs a line\'s printed parts (fare, tip, tax) with separate charges, and finds lines that were paid as several charges of one merchant (a ride and its tip). It returns the transaction ids for each line, the ambiguous and unmatched lines, and the charges no line used. Always use it instead of matching amounts yourself. Scope the search with tripId, or with dateFrom and dateTo; without either, the range is taken from the line dates.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      lines: {
        type: 'array',
        description: 'The document\'s lines, in the order they appear.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ref: { type: 'string', description: 'Your own short, unique reference for the line, such as "L7" or "receipt-2". Echoed back.' },
            date: { type: ['string', 'null'], description: 'YYYY-MM-DD, when the document gives one.' },
            amount: { type: 'number', description: 'Positive for money spent, negative for a credit or refund line.' },
            label: { type: ['string', 'null'], description: 'The line\'s text: merchant, expense type, description.' },
            kind: {
              type: ['string', 'null'],
              enum: ['item', 'subtotal', 'total', null] as unknown as Array<string | number>,
              description: '"subtotal" or "total" for a line that sums other lines; "item" for a single expense. Leave out when unsure.',
            },
            parts: {
              type: ['array', 'null'],
              description: 'A breakdown printed for the line, when the parts may have been charged separately: [{"label":"Fare","amount":28.12},{"label":"Tip","amount":6}].',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: { label: { type: 'string' }, amount: { type: 'number' } },
                required: ['label', 'amount'],
              },
            },
          },
          required: ['ref', 'amount'],
        },
      },
      tripId: { type: ['integer', 'null'], description: 'Search the charges of this trip, plus charges dated within the trip that are not assigned to it yet.' },
      dateFrom: { type: ['string', 'null'], description: 'First day to search, YYYY-MM-DD.' },
      dateTo: { type: ['string', 'null'], description: 'Last day to search, YYYY-MM-DD.' },
      accountId: { type: ['integer', 'null'], description: 'Only charges of this account.' },
      currency: { type: ['string', 'null'], description: 'ISO 4217 code of the document\'s amounts (for example USD). Charges in another currency are listed apart, not matched.' },
      dayWindow: { type: ['integer', 'null'], description: `Days a charge may be from its line's date (default ${DEFAULT_DAY_WINDOW}).` },
    },
    required: ['lines'],
  },
  crud: 'read',
  group: 'Documents',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

function requireArgs(tool: AiToolDefinition, args: Record<string, unknown>): void {
  const errors = validateToolArguments(tool.inputSchema, args);
  if (errors.length > 0) {
    throw new Error(`Invalid arguments for ${tool.name}: ${errors.join('; ')}`);
  }
}

function requireDateArgument(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' || !isDateOnly(value)) {
    throw new Error(`${field} must be a date in YYYY-MM-DD format`);
  }
  return value;
}

interface CandidateScope {
  tripId: number | null;
  dateFrom: string | null;
  dateTo: string | null;
  accountId: number | null;
}

/**
 * Where to look for charges. A trip also covers the days of the trip itself:
 * a tip that posted a day later is often not assigned to the trip yet.
 */
function resolveScope(args: Record<string, unknown>, lines: DocumentLineInput[], dayWindow: number, context: AiDatabaseToolContext): CandidateScope {
  const tripId = typeof args.tripId === 'number' ? args.tripId : null;
  const accountId = typeof args.accountId === 'number' ? args.accountId : null;
  let dateFrom = requireDateArgument(args.dateFrom, 'dateFrom');
  let dateTo = requireDateArgument(args.dateTo, 'dateTo');
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new Error('dateFrom must not be after dateTo');
  }

  if (tripId !== null) {
    const trip = context.trips.find((candidate) => candidate.id === tripId);
    if (!trip) {
      throw new Error(`Unknown tripId ${tripId}`);
    }
    if (!dateFrom && trip.start_date && isDateOnly(trip.start_date)) {
      dateFrom = addDaysISO(trip.start_date, -dayWindow);
    }
    if (!dateTo && trip.end_date && isDateOnly(trip.end_date)) {
      dateTo = addDaysISO(trip.end_date, dayWindow);
    }
    return { tripId, dateFrom, dateTo, accountId };
  }

  if (!dateFrom || !dateTo) {
    const lineDates = lines
      .map((line) => line.date)
      .filter((date): date is string => typeof date === 'string' && isDateOnly(date))
      .sort();
    if (lineDates.length === 0) {
      throw new Error('Give tripId, or dateFrom and dateTo: the lines carry no dates to take the range from');
    }
    dateFrom = dateFrom ?? addDaysISO(lineDates[0], -dayWindow);
    dateTo = dateTo ?? addDaysISO(lineDates[lineDates.length - 1], dayWindow);
  }
  return { tripId, dateFrom, dateTo, accountId };
}

/** Every value put into the SQL text is a validated integer or YYYY-MM-DD date. */
export function buildCandidateQuery(scope: CandidateScope): string {
  const dateRange = scope.dateFrom && scope.dateTo
    ? `t.date BETWEEN '${scope.dateFrom}' AND '${scope.dateTo}'`
    : scope.dateFrom
      ? `t.date >= '${scope.dateFrom}'`
      : scope.dateTo
        ? `t.date <= '${scope.dateTo}'`
        : null;
  const where: string[] = ["t.type IN ('expense', 'refund')"];
  if (scope.tripId !== null) {
    where.push(dateRange ? `(t.trip_id = ${Math.trunc(scope.tripId)} OR ${dateRange})` : `t.trip_id = ${Math.trunc(scope.tripId)}`);
  } else if (dateRange) {
    where.push(dateRange);
  }
  if (scope.accountId !== null) {
    where.push(`t.account_id = ${Math.trunc(scope.accountId)}`);
  }

  return `
    SELECT t.id, t.date, t.amount, t.description, t.account_id, t.company_id, t.trip_id,
           a.name AS account_name, a.currency AS account_currency, c.name AS company_name
    FROM transactions t
    LEFT JOIN accounts a ON a.id = t.account_id
    LEFT JOIN companies c ON c.id = t.company_id
    WHERE ${where.join(' AND ')}
    ORDER BY t.date, t.id
  `;
}

interface CandidateRow {
  id?: unknown;
  date?: unknown;
  amount?: unknown;
  description?: unknown;
  account_id?: unknown;
  company_id?: unknown;
  trip_id?: unknown;
  account_name?: unknown;
  account_currency?: unknown;
  company_name?: unknown;
}

function toCandidate(row: CandidateRow): MatchCandidate {
  return {
    id: Number(row.id),
    date: String(row.date).slice(0, 10),
    amount: Number(row.amount),
    description: typeof row.description === 'string' ? row.description : '',
    currency: typeof row.account_currency === 'string' && row.account_currency ? row.account_currency : 'USD',
    accountId: Number(row.account_id),
    accountName: typeof row.account_name === 'string' ? row.account_name : null,
    companyId: row.company_id === null || row.company_id === undefined ? null : Number(row.company_id),
    companyName: typeof row.company_name === 'string' ? row.company_name : null,
  };
}

export const DOCUMENT_TOOL_DEFINITIONS: AiToolDefinition[] = [matchDocumentLinesTool];

export const DOCUMENT_TOOL_EXECUTORS: Record<string, AiToolExecutor> = {
  match_document_lines: async (args, context) => {
    requireArgs(matchDocumentLinesTool, args);
    const lines = args.lines as DocumentLineInput[];
    const dayWindow = typeof args.dayWindow === 'number' ? args.dayWindow : DEFAULT_DAY_WINDOW;
    const scope = resolveScope(args, lines, dayWindow, context);

    // One row more than the matcher takes, so "too many" is told apart from "exactly the limit".
    const rows = (await context.executeCustomQuery(
      buildBoundedSelect(buildCandidateQuery(scope), MAX_MATCH_CANDIDATES + 1),
      QUERY_TIMEOUT_MS
    )) as CandidateRow[];
    if (rows.length > MAX_MATCH_CANDIDATES) {
      throw new Error(`More than ${MAX_MATCH_CANDIDATES} charges are in scope; narrow dateFrom / dateTo or give accountId`);
    }

    const onTrip = new Set<number>();
    for (const row of rows) {
      if (scope.tripId !== null && Number(row.trip_id) === scope.tripId) {
        onTrip.add(Number(row.id));
      }
    }

    try {
      const matched = matchDocumentLines(lines, rows.map(toCandidate), {
        dayWindow,
        documentCurrency: typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : null,
      });
      // For a trip, say which charges are already assigned to it.
      const withTrip = (charge: MatchedCharge) => (scope.tripId === null ? charge : { ...charge, onTrip: onTrip.has(charge.transactionId) });
      return {
        result: {
          scope: { ...scope, dayWindow, chargesSearched: rows.length },
          summary: matched.summary,
          warnings: matched.warnings,
          lines: matched.lines.map((line) => ({
            ...line,
            charges: line.charges.map(withTrip),
            ...(line.alternatives ? { alternatives: line.alternatives.map((alternative) => alternative.map(withTrip)) } : {}),
          })),
          leftoverCharges: matched.leftoverCharges.slice(0, MAX_LEFTOVER_CHARGES).map(withTrip),
          leftoverChargesOmitted: Math.max(0, matched.leftoverCharges.length - MAX_LEFTOVER_CHARGES),
          currencyMismatches: matched.currencyMismatches.slice(0, MAX_LEFTOVER_CHARGES).map(withTrip),
        },
      };
    } catch (error) {
      // What is wrong with the lines is the model's to fix: the message says which line.
      if (error instanceof DocumentMatchingError) {
        throw new Error(error.message);
      }
      throw error;
    }
  },
};
