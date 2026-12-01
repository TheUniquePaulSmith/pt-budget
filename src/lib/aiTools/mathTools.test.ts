import { describe, expect, it } from 'vitest';

import type { AiDatabaseToolContext } from '@/lib/aiDatabaseTools';
import { BUILTIN_TOOL_DEFINITIONS, getBuiltinToolExecutor } from './builtinTools';
import { MATH_TOOL_DEFINITIONS } from './mathTools';

// The math tools read and write nothing: an empty context is all they get.
const context = {} as AiDatabaseToolContext;

async function run(name: string, args: Record<string, unknown>): Promise<unknown> {
  const executor = getBuiltinToolExecutor(name);
  if (!executor) {
    throw new Error(`no executor for ${name}`);
  }
  return (await executor(args, context)).result;
}

describe('math tools', () => {
  it('are built-in read tools that run without asking', () => {
    expect(MATH_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual(['calculate', 'sum_amounts']);
    for (const tool of MATH_TOOL_DEFINITIONS) {
      expect(tool).toMatchObject({ crud: 'read', consentDefault: 'always', enabled: true, source: 'builtin' });
      expect(BUILTIN_TOOL_DEFINITIONS).toContain(tool);
    }
  });

  it('calculate works on exact decimals', async () => {
    expect(await run('calculate', { expression: '0.1 + 0.2' })).toEqual({ expression: '0.1 + 0.2', result: '0.3', exact: true });
    expect(await run('calculate', { expression: '28.12 + 6.00' })).toMatchObject({ result: '34.12', exact: true });
    expect(await run('calculate', { expression: 'round(1192.60 * 8.25%, 2)' })).toMatchObject({ result: '98.39' });
    expect(await run('calculate', { expression: '100 / 3' })).toMatchObject({ result: '33.3333333333', exact: false });
  });

  it('calculate explains what is wrong with an expression', async () => {
    await expect(run('calculate', { expression: '12 / 0' })).rejects.toThrow(/Division by zero/);
    await expect(run('calculate', { expression: '$12 + 3' })).rejects.toThrow(/position 0/);
    await expect(run('calculate', {})).rejects.toThrow(/Invalid arguments for calculate.*expression is required/);
    await expect(run('calculate', { expression: 12 })).rejects.toThrow(/must be of type string/);
  });

  it('sum_amounts adds a column and checks it against a total', async () => {
    expect(await run('sum_amounts', { amounts: [28.12, 6, '7.38'] })).toEqual({ count: 3, total: '41.5' });
    expect(await run('sum_amounts', { amounts: [412.6, 780], expectedTotal: 1192.6 })).toEqual({
      count: 2, total: '1192.6', expectedTotal: '1192.6', difference: '0', matches: true,
    });
    expect(await run('sum_amounts', { amounts: [34.12, 41.5, 96.4], expectedTotal: 184.02 })).toMatchObject({
      total: '172.02', difference: '-12', matches: false,
    });
    expect(await run('sum_amounts', { amounts: [10, 20], expectedTotal: 30.01, tolerance: 0.01 })).toMatchObject({ matches: true });
  });

  it('sum_amounts names the amount it cannot read', async () => {
    await expect(run('sum_amounts', { amounts: [1, '1,234.56'] })).rejects.toThrow(/amounts\[1\]/);
    await expect(run('sum_amounts', { amounts: 'all of them' })).rejects.toThrow(/Invalid arguments for sum_amounts/);
  });
});
