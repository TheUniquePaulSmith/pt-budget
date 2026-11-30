/**
 * Arithmetic the model must not do itself. A language model adds a column of
 * amounts unreliably; these tools run in the browser on exact decimals
 * (`decimalMath.ts`), read nothing and write nothing.
 */
import type { AiToolExecutor } from '@/lib/aiDatabaseTools';
import type { AiToolDefinition } from '@/types/aiTools';
import { DecimalMathError, calculate, sumAmounts } from './decimalMath';
import { validateToolArguments } from './toolSchema';

const calculateTool: AiToolDefinition = {
  name: 'calculate',
  description:
    'Evaluate an arithmetic expression exactly (decimal arithmetic, no rounding errors). Use it for every sum, difference, product, ratio or percentage instead of computing in your head. Supports + - * / and parentheses, a postfix percent (200 * 15% = 30), and round(x, n), abs, min, max, sum, floor, ceil. Numbers are written plainly: no currency symbols and no thousands separators.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      expression: { type: 'string', description: 'For example "28.12 + 6.00" or "round(1192.60 * 8.25%, 2)".' },
    },
    required: ['expression'],
  },
  crud: 'read',
  group: 'Math',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

const sumAmountsTool: AiToolDefinition = {
  name: 'sum_amounts',
  description:
    'Add a list of amounts exactly and, when an expected total is given, say whether they match it and by how much they differ. Use it to check that the items of a receipt or report add up to its total, or that several charges add up to one line.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      amounts: {
        type: 'array',
        description: 'The amounts to add, as numbers (or plain decimal strings).',
        items: { type: ['number', 'string'] },
      },
      expectedTotal: { type: ['number', 'string', 'null'], description: 'The total the amounts should add up to.' },
      tolerance: { type: ['number', 'string', 'null'], description: 'Largest difference still counted as a match (default 0).' },
    },
    required: ['amounts'],
  },
  crud: 'read',
  group: 'Math',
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

/** A math error is the model's to fix: its message says what was wrong and where. */
function rethrow(error: unknown): never {
  if (error instanceof DecimalMathError) {
    throw new Error(error.message);
  }
  throw error;
}

export const MATH_TOOL_DEFINITIONS: AiToolDefinition[] = [calculateTool, sumAmountsTool];

export const MATH_TOOL_EXECUTORS: Record<string, AiToolExecutor> = {
  calculate: async (args) => {
    requireArgs(calculateTool, args);
    try {
      return { result: calculate(String(args.expression)) };
    } catch (error) {
      return rethrow(error);
    }
  },

  sum_amounts: async (args) => {
    requireArgs(sumAmountsTool, args);
    try {
      return {
        result: sumAmounts(
          args.amounts as Array<string | number>,
          args.expectedTotal as string | number | null | undefined,
          args.tolerance as string | number | null | undefined
        ),
      };
    } catch (error) {
      return rethrow(error);
    }
  },
};
