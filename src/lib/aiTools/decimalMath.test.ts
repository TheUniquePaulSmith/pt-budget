import { describe, expect, it } from 'vitest';

import {
  DecimalMathError,
  MAX_EXPRESSION_LENGTH,
  MAX_NESTING_DEPTH,
  type Rational,
  add,
  calculate,
  compare,
  divide,
  evaluateExpression,
  formatDecimal,
  multiply,
  parseDecimal,
  roundRational,
  subtract,
  sumAmounts,
} from './decimalMath';

const rational = (n: number | string, d: number | string = 1): Rational => ({ n: BigInt(n), d: BigInt(d) });
const result = (expression: string): string => calculate(expression).result;

/** Runs `run`, checks that it throws a DecimalMathError and returns it. */
function failure(run: () => unknown): DecimalMathError {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DecimalMathError);
  return thrown as DecimalMathError;
}

describe('parseDecimal', () => {
  it('reads JSON numbers through their shortest decimal text', () => {
    expect(parseDecimal(0.1)).toEqual(rational(1, 10));
    expect(parseDecimal(12)).toEqual(rational(12));
    expect(parseDecimal(-12.5)).toEqual(rational(-25, 2));
    expect(parseDecimal(0)).toEqual(rational(0));
    expect(parseDecimal(-0)).toEqual(rational(0));
    expect(parseDecimal(1e21)).toEqual(rational('1000000000000000000000'));
    expect(parseDecimal(1.5e-7)).toEqual(rational(3, 20000000));
  });

  it('reads plain decimal strings', () => {
    expect(parseDecimal('12')).toEqual(rational(12));
    expect(parseDecimal('-12.50')).toEqual(rational(-25, 2));
    expect(parseDecimal('+0.1')).toEqual(rational(1, 10));
    expect(parseDecimal('.5')).toEqual(rational(1, 2));
    expect(parseDecimal('-.5')).toEqual(rational(-1, 2));
    expect(parseDecimal('5.')).toEqual(rational(5));
    expect(parseDecimal('007.50')).toEqual(rational(15, 2));
    expect(parseDecimal('0.000')).toEqual(rational(0));
    expect(parseDecimal('-0')).toEqual(rational(0));
  });

  it('reads exponents', () => {
    expect(parseDecimal('1e3')).toEqual(rational(1000));
    expect(parseDecimal('1.5E-2')).toEqual(rational(3, 200));
    expect(parseDecimal('2.5e+1')).toEqual(rational(25));
    expect(parseDecimal('0.001e3')).toEqual(rational(1));
    expect(parseDecimal('1.50e1')).toEqual(rational(15));
    expect(parseDecimal('1e-0')).toEqual(rational(1));
  });

  it('ignores surrounding spaces and reads the Unicode minus sign', () => {
    expect(parseDecimal('  7.25 ')).toEqual(rational(29, 4));
    expect(parseDecimal('−3.5')).toEqual(rational(-7, 2));
  });

  it('keeps every digit of a value no float can hold', () => {
    expect(parseDecimal('12345678901234567890.12')).toEqual(rational('308641972530864197253', 25));
  });

  it.each(['1,234.56', '$5', '', '   ', 'abc', '.', '+', '1e', 'e5', '1.2.3', '0x10', '1 000', '1_000', 'Infinity', 'NaN', '12%', '--5', '5-'])(
    'rejects the string %j',
    (text) => {
      const error = failure(() => parseDecimal(text));
      expect(error.message).toContain('Not a number');
      expect(error.position).toBeUndefined();
    },
  );

  it('rejects NaN, the infinities and values that are not numbers at all', () => {
    expect(failure(() => parseDecimal(Number.NaN)).message).toBe('Not a number: NaN');
    expect(failure(() => parseDecimal(Number.POSITIVE_INFINITY)).message).toBe('Not a number: Infinity');
    expect(failure(() => parseDecimal(Number.NEGATIVE_INFINITY)).message).toBe('Not a number: -Infinity');
    expect(failure(() => parseDecimal(null as unknown as string)).message).toBe('Not a number: null');
    expect(failure(() => parseDecimal(undefined as unknown as string)).message).toBe('Not a number: undefined');
    expect(failure(() => parseDecimal(true as unknown as number)).message).toBe('Not a number: true');
    expect(failure(() => parseDecimal({} as unknown as string)).message).toContain('Not a number');
  });

  it('shows the rejected text and how to write it', () => {
    const error = failure(() => parseDecimal('1,234.56'));
    expect(error.message).toContain('"1,234.56"');
    expect(error.message).toContain('without thousands separators');
    expect(error.name).toBe('DecimalMathError');
  });

  it('refuses numbers too long to be amounts instead of stalling', () => {
    expect(failure(() => parseDecimal('1e1001')).message).toContain('too many digits');
    expect(failure(() => parseDecimal('1e-99999999999999999999')).message).toContain('too many digits');
    expect(failure(() => parseDecimal('9'.repeat(5001))).message).toContain('too many digits');
    expect(parseDecimal('1e1000').n.toString()).toHaveLength(1001);
  });
});

describe('formatDecimal', () => {
  it('rounds to ten places by default and says when that changed the value', () => {
    expect(formatDecimal(rational(1, 3))).toEqual({ text: '0.3333333333', exact: false });
    expect(formatDecimal(rational(2, 3))).toEqual({ text: '0.6666666667', exact: false });
    expect(formatDecimal(rational(-2, 3))).toEqual({ text: '-0.6666666667', exact: false });
    expect(formatDecimal(rational(5, 2))).toEqual({ text: '2.5', exact: true });
  });

  it('strips trailing zeros', () => {
    expect(formatDecimal(parseDecimal('34.1200')).text).toBe('34.12');
    expect(formatDecimal(parseDecimal('3.000')).text).toBe('3');
    expect(formatDecimal(parseDecimal('-0.50')).text).toBe('-0.5');
    expect(formatDecimal(parseDecimal('1200')).text).toBe('1200');
    expect(formatDecimal(parseDecimal('100.01')).text).toBe('100.01');
  });

  it('never prints "-0"', () => {
    expect(formatDecimal(parseDecimal('-0')).text).toBe('0');
    expect(formatDecimal(parseDecimal('-0.0')).text).toBe('0');
    expect(formatDecimal(parseDecimal('-0.00000000001'))).toEqual({ text: '0', exact: false });
    expect(formatDecimal(parseDecimal('-0.004'), 2)).toEqual({ text: '0', exact: false });
    expect(formatDecimal(parseDecimal('-0.4'), 0)).toEqual({ text: '0', exact: false });
  });

  it('rounds half away from zero at the requested number of places', () => {
    expect(formatDecimal(rational(1, 3), 2)).toEqual({ text: '0.33', exact: false });
    expect(formatDecimal(parseDecimal('2.5'), 0)).toEqual({ text: '3', exact: false });
    expect(formatDecimal(parseDecimal('-2.5'), 0)).toEqual({ text: '-3', exact: false });
    expect(formatDecimal(parseDecimal('0.125'), 2).text).toBe('0.13');
    expect(formatDecimal(parseDecimal('-0.125'), 2).text).toBe('-0.13');
    expect(formatDecimal(parseDecimal('0.124'), 2).text).toBe('0.12');
    expect(formatDecimal(parseDecimal('9.995'), 2).text).toBe('10');
    expect(formatDecimal(parseDecimal('0.99999999999'))).toEqual({ text: '1', exact: false });
    expect(formatDecimal(parseDecimal('0.05'), 2)).toEqual({ text: '0.05', exact: true });
  });

  it('rejects a number of places that is not a whole number from 0 to 100', () => {
    for (const places of [-1, 1.5, 101, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(failure(() => formatDecimal(rational(1), places)).message).toContain('maxDecimals');
    }
  });
});

describe('roundRational', () => {
  it('rounds half away from zero and stays exact', () => {
    expect(roundRational(parseDecimal('2.345'), 2)).toEqual(rational(47, 20));
    expect(roundRational(parseDecimal('-2.345'), 2)).toEqual(rational(-47, 20));
    expect(roundRational(rational(1, 3), 4)).toEqual(rational(3333, 10000));
    expect(roundRational(parseDecimal('2.5'), 0)).toEqual(rational(3));
    expect(roundRational(parseDecimal('-2.5'), 0)).toEqual(rational(-3));
    expect(roundRational(parseDecimal('-0.004'), 2)).toEqual(rational(0));
    expect(roundRational(rational(1, 3), 12)).toEqual(rational('333333333333', '1000000000000'));
  });

  it('rejects decimals outside 0 to 12', () => {
    for (const decimals of [-1, 13, 1.5, Number.NaN]) {
      expect(failure(() => roundRational(rational(1), decimals)).message).toContain('whole number from 0 to 12');
    }
  });
});

describe('add, subtract, multiply, divide, compare', () => {
  it('returns reduced fractions with a positive denominator', () => {
    expect(add(rational(1, 6), rational(1, 3))).toEqual(rational(1, 2));
    expect(subtract(rational(1, 2), rational(3, 4))).toEqual(rational(-1, 4));
    expect(multiply(rational(2, 3), rational(3, 4))).toEqual(rational(1, 2));
    expect(divide(rational(1), rational(-2))).toEqual(rational(-1, 2));
    expect(divide(rational(-3, 4), rational(-3, 8))).toEqual(rational(2));
    expect(subtract(rational(7, 5), rational(7, 5))).toEqual(rational(0));
  });

  it('adds 0.1 and 0.2 to exactly 0.3', () => {
    expect(add(parseDecimal(0.1), parseDecimal(0.2))).toEqual(rational(3, 10));
    expect(compare(add(parseDecimal(0.1), parseDecimal(0.2)), parseDecimal(0.3))).toBe(0);
  });

  it('throws on division by zero', () => {
    const error = failure(() => divide(rational(1), rational(0)));
    expect(error.message).toBe('Division by zero');
    expect(error.position).toBeUndefined();
  });

  it('compares', () => {
    expect(compare(rational(1, 3), rational(1, 2))).toBe(-1);
    expect(compare(rational(1, 2), rational(1, 3))).toBe(1);
    expect(compare(rational(-1, 2), rational(-1, 3))).toBe(-1);
    expect(compare(parseDecimal('2.50'), parseDecimal('2.5'))).toBe(0);
    expect(compare(rational(-1), rational(0))).toBe(-1);
  });
});

describe('evaluateExpression and calculate', () => {
  it('does decimal arithmetic exactly', () => {
    expect(evaluateExpression('0.1 + 0.2')).toEqual(rational(3, 10));
    expect(calculate('0.1 + 0.2')).toEqual({ expression: '0.1 + 0.2', result: '0.3', exact: true });
    expect(calculate('28.12 + 6')).toEqual({ expression: '28.12 + 6', result: '34.12', exact: true });
    expect(calculate('1/3')).toEqual({ expression: '1/3', result: '0.3333333333', exact: false });
    expect(calculate('10/4')).toEqual({ expression: '10/4', result: '2.5', exact: true });
    expect(result('0.1 * 3')).toBe('0.3');
    expect(result('1.1 * 1.1')).toBe('1.21');
    expect(result('1/3 + 1/3 + 1/3')).toBe('1');
    expect(calculate('(1/3) * 3').exact).toBe(true);
  });

  it('returns the expression without the spaces around it', () => {
    expect(calculate('  1 + 1\n')).toEqual({ expression: '1 + 1', result: '2', exact: true });
  });

  it('says a result is not exact when it needs more than ten places', () => {
    expect(calculate('0.000000000001 * 1')).toEqual({ expression: '0.000000000001 * 1', result: '0', exact: false });
    expect(calculate('1 / 1024')).toEqual({ expression: '1 / 1024', result: '0.0009765625', exact: true });
  });

  it('follows the usual precedence and parentheses', () => {
    expect(result('2 + 3 * 4')).toBe('14');
    expect(result('(2 + 3) * 4')).toBe('20');
    expect(result('2 * 3 + 4 * 5')).toBe('26');
    expect(result('10 - 4 - 3')).toBe('3');
    expect(result('100 / 10 / 5')).toBe('2');
    expect(result('2 - 3 * 4 + 10 / 4')).toBe('-7.5');
    expect(result('((1 + 2) * (3 + 4)) / 7')).toBe('3');
    expect(result('2*(3+(4-1))')).toBe('12');
  });

  it('handles unary plus and minus', () => {
    expect(result('-(2+3)*4')).toBe('-20');
    expect(result('2--3')).toBe('5');
    expect(result('2 - -3')).toBe('5');
    expect(result('-3%')).toBe('-0.03');
    expect(result('+5')).toBe('5');
    expect(result('--5')).toBe('5');
    expect(result('-+-5')).toBe('5');
    expect(result('2 * -3')).toBe('-6');
    expect(result('-.5')).toBe('-0.5');
    expect(result('-0')).toBe('0');
    expect(result('0 * -1')).toBe('0');
  });

  it('treats a postfix percent as a division by 100 that binds tighter than * and /', () => {
    expect(result('200 * 15%')).toBe('30');
    expect(result('15% * 200')).toBe('30');
    expect(result('50% + 50%')).toBe('1');
    expect(result('200 / 50%')).toBe('400');
    expect(result('(10 + 5)%')).toBe('0.15');
    expect(result('5%%')).toBe('0.0005');
    expect(result('15 %')).toBe('0.15');
    expect(result('100 + 10%')).toBe('100.1');
    expect(result('8.25% * 1299.99')).toBe('107.249175');
  });

  it('reads the Unicode operators', () => {
    expect(result('6 × 7')).toBe('42');
    expect(result('6 · 7')).toBe('42');
    expect(result('6 ⋅ 7')).toBe('42');
    expect(result('84 ÷ 2')).toBe('42');
    expect(result('10 − 4')).toBe('6');
    expect(result('−5 + 2')).toBe('-3');
    expect(result('2 × −3')).toBe('-6');
  });

  it('reads numbers with a decimal point or an exponent', () => {
    expect(result('12')).toBe('12');
    expect(result('12.5')).toBe('12.5');
    expect(result('.5 + .25')).toBe('0.75');
    expect(result('1e3 + 1')).toBe('1001');
    expect(result('1.5E-2 * 2')).toBe('0.03');
    expect(result('2.5e+1')).toBe('25');
  });

  it('allows whitespace between tokens', () => {
    expect(result(' 1\t+\n2 ')).toBe('3');
    expect(result('round ( 2.5 )')).toBe('3');
    expect(result('max( 1 , 2 )')).toBe('2');
  });

  it('rounds half away from zero', () => {
    expect(result('round(2.345, 2)')).toBe('2.35');
    expect(result('round(-2.345, 2)')).toBe('-2.35');
    expect(result('round(2.5)')).toBe('3');
    expect(result('round(-2.5)')).toBe('-3');
    expect(result('round(2.4)')).toBe('2');
    expect(result('round(-2.4)')).toBe('-2');
    expect(result('round(1.005, 2)')).toBe('1.01');
    expect(result('round(2.675, 2)')).toBe('2.68');
    expect(result('round(1/3, 12)')).toBe('0.3333333333');
    expect(result('round(2.5, 0)')).toBe('3');
    expect(result('round(1234.5678, 1 + 1)')).toBe('1234.57');
    expect(result('round(sum(1.005, 2.005) * 50%, 2)')).toBe('1.51');
  });

  it('floors and ceils towards minus and plus infinity', () => {
    expect(result('floor(2.5)')).toBe('2');
    expect(result('ceil(2.5)')).toBe('3');
    expect(result('floor(-2.5)')).toBe('-3');
    expect(result('ceil(-2.5)')).toBe('-2');
    expect(result('floor(-3)')).toBe('-3');
    expect(result('ceil(-3)')).toBe('-3');
    expect(result('floor(3)')).toBe('3');
    expect(result('ceil(2.0000001)')).toBe('3');
    expect(result('floor(-0.0000001)')).toBe('-1');
    expect(result('ceil(-0.5)')).toBe('0');
  });

  it('has abs, min, max and sum', () => {
    expect(result('abs(-3.2)')).toBe('3.2');
    expect(result('abs(3.2)')).toBe('3.2');
    expect(result('min(3, -1, 2)')).toBe('-1');
    expect(result('max(3, -1, 2)')).toBe('3');
    expect(result('min(5)')).toBe('5');
    expect(result('max(0.1 + 0.2, 0.3)')).toBe('0.3');
    expect(result('sum(0.1, 0.2, 0.3)')).toBe('0.6');
    expect(result('sum(5)')).toBe('5');
    expect(result('sum(1, 2, 3) / max(2, 3)')).toBe('2');
  });

  it('reads function names in any case', () => {
    expect(result('ROUND(2.5)')).toBe('3');
    expect(result('Max(1, 2)')).toBe('2');
    expect(result('Sum(1, ABS(-2))')).toBe('3');
  });

  it('stays exact beyond float precision', () => {
    expect(result('12345678901234567890.12 + 0.01')).toBe('12345678901234567890.13');
    expect(result('99999999999999999999 * 99999999999999999999')).toBe(`${'9'.repeat(19)}8${'0'.repeat(19)}1`);
    expect(result('9007199254740993 - 9007199254740992')).toBe('1');
    expect(result('0.1 + 0.7')).toBe('0.8');
    expect(result('1.15 * 100')).toBe('115');
    expect(result('4.35 * 100')).toBe('435');
  });

  describe('errors', () => {
    it('reports division by zero with the place of the operator', () => {
      const error = failure(() => evaluateExpression('1 / 0'));
      expect(error.message).toBe('Division by zero at position 2');
      expect(error.position).toBe(2);
      expect(failure(() => evaluateExpression('  1 / 0')).position).toBe(4);
      expect(failure(() => evaluateExpression('5 ÷ (2 - 2)')).position).toBe(2);
      expect(failure(() => calculate('1 / (0.1 + 0.2 - 0.3)')).message).toContain('Division by zero');
    });

    it('reports an unknown function', () => {
      const error = failure(() => evaluateExpression('1 + sqrt(4)'));
      expect(error.message).toContain('Unknown function "sqrt"');
      expect(error.message).toContain('round, abs, min, max, sum, floor, ceil');
      expect(error.position).toBe(4);
      expect(failure(() => evaluateExpression('constructor(1)')).message).toContain('Unknown function');
      expect(failure(() => evaluateExpression('toString(1)')).message).toContain('Unknown function');
    });

    it.each([
      ['round()', 'round expects 1 or 2 arguments but got 0'],
      ['round(1, 2, 3)', 'round expects 1 or 2 arguments but got 3'],
      ['abs(1, 2)', 'abs expects 1 argument but got 2'],
      ['ABS()', 'abs expects 1 argument but got 0'],
      ['floor()', 'floor expects 1 argument but got 0'],
      ['ceil(1, 2)', 'ceil expects 1 argument but got 2'],
      ['min()', 'min expects at least 1 argument but got 0'],
      ['max( )', 'max expects at least 1 argument but got 0'],
      ['sum()', 'sum expects at least 1 argument but got 0'],
    ])('reports the wrong number of arguments in %s', (expression, message) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain(message);
      expect(error.position).toBe(0);
    });

    it.each(['round(1.5, 13)', 'round(1.5, -1)', 'round(1.5, 0.5)', 'round(1.5, 1/3)'])(
      'reports the bad number of decimals in %s',
      (expression) => {
        const error = failure(() => evaluateExpression(expression));
        expect(error.message).toContain('whole number from 0 to 12');
        expect(error.position).toBe(0);
      },
    );

    it.each([
      ['(1 + 2', 0],
      ['((1)', 0],
      ['2 * (3 + (4 - 1)', 4],
      ['round(1.5', 5],
      ['min(1, 2', 3],
    ])('reports the unclosed parenthesis in %s', (expression, position) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain('Missing ")"');
      expect(error.position).toBe(position);
    });

    it('reports a closing parenthesis that has no opening one', () => {
      const error = failure(() => evaluateExpression('1 + 2)'));
      expect(error.message).toContain('Unexpected ")" at position 5');
      expect(error.position).toBe(5);
    });

    it.each([
      ['1 2', '"2"', 2],
      ['1 000', '"0"', 2],
      ['2(3)', '"("', 1],
      ['5x', '"x"', 1],
      ['1 + 2 abc', '"abc"', 6],
      ['1.5.2', '"."', 3],
      ['2e', '"e"', 1],
      ['(2 3)', '"3"', 3],
      ['min(1 2)', '"2"', 6],
      ['10 % 3', '"3"', 5],
    ])('reports what follows a complete expression in %s', (expression, found, position) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain(`Unexpected ${found} at position ${position}`);
      expect(error.position).toBe(position);
    });

    it.each([
      ['2 ** 3', '"*"', 3],
      ['2 ^ 3', '"^"', 2],
      ['1 = 1', '"="', 2],
      ['$5', '"$"', 0],
      ['5 + €3', '"€"', 4],
      ['1,234.56 + 1', '","', 1],
      ['abc', '"abc"', 0],
      ['total + 1', '"total"', 0],
      ['2 + pi', '"pi"', 4],
      ['2 + #', '"#"', 4],
      ['1 + \u{1f4b8}', '"\u{1f4b8}"', 4],
    ])('names the character that does not belong in %s', (expression, found, position) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain(found);
      expect(error.message).toContain(`at position ${position}`);
      expect(error.position).toBe(position);
    });

    it('explains the common mistakes', () => {
      expect(failure(() => evaluateExpression('2 ** 3')).message).toContain('powers are not supported');
      expect(failure(() => evaluateExpression('2 ^ 3')).message).toContain('powers are not supported');
      expect(failure(() => evaluateExpression('1,234.56 + 1')).message).toContain('thousands separators');
      expect(failure(() => evaluateExpression('$5')).message).toContain('currency symbols');
      expect(failure(() => evaluateExpression('10 % 3')).message).toContain('percent');
    });

    it.each([
      ['2 +', 3],
      ['2 * ', 4],
      ['(', 1],
      ['-', 1],
    ])('reports the missing number at the end of %j', (expression, position) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain('a number is expected');
      expect(error.position).toBe(position);
    });

    it.each([
      ['*2', '"*"', 0],
      ['()', '")"', 1],
      ['(1 + )', '")"', 5],
      ['min(1,)', '")"', 6],
      ['min(,1)', '","', 4],
      ['2 + / 3', '"/"', 4],
      ['%', '"%"', 0],
    ])('reports the missing number in %s', (expression, found, position) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toContain(`Expected a number at position ${position} but found ${found}`);
      expect(error.position).toBe(position);
    });

    it.each(['', '   ', '\n\t'])('rejects the empty expression %j', (expression) => {
      const error = failure(() => evaluateExpression(expression));
      expect(error.message).toBe('The expression is empty');
      expect(failure(() => calculate(expression))).toBeInstanceOf(DecimalMathError);
    });

    it('rejects an expression that is not text', () => {
      expect(failure(() => evaluateExpression(42 as unknown as string)).message).toBe('The expression must be text');
    });

    it('limits the length of an expression', () => {
      const longest = `${'1+'.repeat(999)}11`;
      expect(longest).toHaveLength(MAX_EXPRESSION_LENGTH);
      expect(result(longest)).toBe('1010');
      const error = failure(() => evaluateExpression(`${'1+'.repeat(1000)}1`));
      expect(error.message).toContain('too long');
      expect(error.message).toContain('2001');
    });

    it('limits the nesting depth', () => {
      const nested = (levels: number) => `${'('.repeat(levels)}1${')'.repeat(levels)}`;
      expect(result(nested(MAX_NESTING_DEPTH))).toBe('1');
      const error = failure(() => evaluateExpression(nested(MAX_NESTING_DEPTH + 1)));
      expect(error.message).toContain('nested too deeply');
      expect(error.position).toBe(MAX_NESTING_DEPTH);

      const calls = (levels: number) => `${'abs('.repeat(levels)}-1${')'.repeat(levels)}`;
      expect(result(calls(MAX_NESTING_DEPTH))).toBe('1');
      expect(failure(() => evaluateExpression(calls(MAX_NESTING_DEPTH + 1))).message).toContain('nested too deeply');
    });

    it('reads a long run of signs without nesting', () => {
      expect(result(`${'-'.repeat(1999)}1`)).toBe('-1');
      expect(result(`${'-'.repeat(1998)}1`)).toBe('1');
    });

    it('refuses numbers that grow past 5,000 digits', () => {
      const power = (factors: number) => Array.from({ length: factors }, () => '1e1000').join('*');
      expect(result(power(5))).toHaveLength(5001);
      const error = failure(() => evaluateExpression(power(6)));
      expect(error.message).toContain('too many digits');
      expect(error.position).toBe(34);
      const literal = failure(() => evaluateExpression('1 + 1e1001'));
      expect(literal.message).toContain('too many digits');
      expect(literal.position).toBe(4);
    });
  });
});

describe('sumAmounts', () => {
  it('adds strings and numbers exactly', () => {
    expect(sumAmounts(['28.12', 6, '-0.12', 0.1, 0.2])).toEqual({ count: 5, total: '34.3' });
    expect(sumAmounts([0.1, 0.2])).toEqual({ count: 2, total: '0.3' });
    expect(sumAmounts(Array.from({ length: 10 }, () => 0.1))).toEqual({ count: 10, total: '1' });
    expect(sumAmounts(Array.from({ length: 1000 }, () => '0.01'))).toEqual({ count: 1000, total: '10' });
    expect(sumAmounts(['-12.50', '12.5'])).toEqual({ count: 2, total: '0' });
    expect(sumAmounts(['1e3', '2.5E-1', '−0.25'])).toEqual({ count: 3, total: '1000' });
  });

  it('keeps values no float can hold and every decimal place', () => {
    expect(sumAmounts(['12345678901234567890.12', '0.01']).total).toBe('12345678901234567890.13');
    expect(sumAmounts(['0.000000000001', '0.000000000002']).total).toBe('0.000000000003');
  });

  it('sums an empty list to 0', () => {
    expect(sumAmounts([])).toEqual({ count: 0, total: '0' });
    expect(sumAmounts([], 0)).toEqual({ count: 0, total: '0', expectedTotal: '0', difference: '0', matches: true });
  });

  it('leaves the comparison out when no expected total is given', () => {
    expect(Object.keys(sumAmounts([1, 2]))).toEqual(['count', 'total']);
    expect(Object.keys(sumAmounts([1, 2], null, '0.01'))).toEqual(['count', 'total']);
    expect(Object.keys(sumAmounts([1, 2], undefined, null))).toEqual(['count', 'total']);
  });

  it('confirms a matching expected total', () => {
    expect(sumAmounts(['10.10', '20.20'], '30.30')).toEqual({
      count: 2,
      total: '30.3',
      expectedTotal: '30.3',
      difference: '0',
      matches: true,
    });
    expect(sumAmounts([0.1, 0.2], 0.3).matches).toBe(true);
    expect(sumAmounts([10, 20], '30', null).matches).toBe(true);
  });

  it('reports a mismatch as total minus expected total', () => {
    expect(sumAmounts([10, 20], 31)).toEqual({
      count: 2,
      total: '30',
      expectedTotal: '31',
      difference: '-1',
      matches: false,
    });
    expect(sumAmounts([10, 20.5], '30')).toEqual({
      count: 2,
      total: '30.5',
      expectedTotal: '30',
      difference: '0.5',
      matches: false,
    });
    expect(sumAmounts(['-45.10', '-4.90'], '-50.01')).toMatchObject({ total: '-50', difference: '0.01', matches: false });
  });

  it('accepts a difference up to the tolerance, in either direction', () => {
    expect(sumAmounts(['10.00', '20.01'], '30', '0.01')).toMatchObject({ difference: '0.01', matches: true });
    expect(sumAmounts(['10.00', '20.01'], '30', 0.005)).toMatchObject({ difference: '0.01', matches: false });
    expect(sumAmounts([29.99], 30, 0.01)).toMatchObject({ difference: '-0.01', matches: true });
    expect(sumAmounts([29.98], 30, 0.01)).toMatchObject({ difference: '-0.02', matches: false });
    expect(sumAmounts([29.98], 30, 0)).toMatchObject({ matches: false });
  });

  it('names the index of an amount that is not a number', () => {
    const error = failure(() => sumAmounts(['1', '2', '3', '1,234.56']));
    expect(error.message).toContain('amounts[3] is not a number: "1,234.56"');
    expect(error.position).toBeUndefined();
    expect(failure(() => sumAmounts([1, Number.NaN, 3])).message).toBe('amounts[1] is not a number: NaN');
    expect(failure(() => sumAmounts(['$5'])).message).toContain('amounts[0] is not a number: "$5"');
    expect(failure(() => sumAmounts([1, ''])).message).toContain('amounts[1] is not a number: ""');
    expect(failure(() => sumAmounts([1, 2, null as unknown as number])).message).toBe('amounts[2] is not a number: null');
    expect(failure(() => sumAmounts(['1e1001'])).message).toContain('amounts[0] has too many digits');
  });

  it('rejects a bad list, expected total or tolerance', () => {
    expect(failure(() => sumAmounts('1, 2' as unknown as string[])).message).toBe('amounts must be a list of numbers');
    expect(failure(() => sumAmounts([1], 'abc')).message).toContain('expectedTotal is not a number: "abc"');
    expect(failure(() => sumAmounts([1], 1, 'lots')).message).toContain('tolerance is not a number: "lots"');
    expect(failure(() => sumAmounts([1], 1, -0.01)).message).toBe('tolerance must not be negative');
  });
});
