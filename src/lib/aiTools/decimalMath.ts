/**
 * Exact decimal arithmetic for the AI tools "calculate" and "sum_amounts", so a
 * language model never does money arithmetic itself.
 *
 * Every value is a reduced BigInt fraction. Floating point exists only at the
 * boundary: a JSON number comes in through its shortest decimal text
 * (String(0.1) is "0.1", so it is exactly 1/10) and results leave as decimal
 * text. Pure module: no React, no database, no logging, no eval.
 */

export class DecimalMathError extends Error {
  /** 0-based index in the expression, when the error belongs to one place in it. */
  readonly position?: number;

  constructor(message: string, position?: number) {
    super(message);
    this.name = 'DecimalMathError';
    if (position !== undefined) {
      this.position = position;
    }
  }
}

/** An exact rational number; `d` is always > 0 and the fraction is reduced. */
export interface Rational {
  n: bigint;
  d: bigint;
}

export interface CalculationResult {
  expression: string;
  result: string;
  exact: boolean;
}

export interface SumAmountsResult {
  count: number;
  total: string;
  /** Present only when an expected total was given. */
  expectedTotal?: string;
  /** total − expectedTotal. */
  difference?: string;
  matches?: boolean;
}

/** Longest expression `evaluateExpression` reads, in characters. */
export const MAX_EXPRESSION_LENGTH = 2000;
/** Deepest nesting of parentheses and function calls `evaluateExpression` reads. */
export const MAX_NESTING_DEPTH = 100;

const DEFAULT_MAX_DECIMALS = 10;
const MAX_FORMAT_DECIMALS = 100;
const MAX_ROUND_DECIMALS = 12;
/** Largest power of ten a number may carry ("1e1000"). */
const MAX_EXPONENT = 1000;
/** No numerator or denominator grows past this many digits: it keeps one hostile input from stalling the page. */
const MAX_DIGITS = 5000;

// The project compiles for ES2017, where BigInt literals (1n) are a syntax error.
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const FIVE = BigInt(5);
const TEN = BigInt(10);
const HUNDRED = BigInt(100);
const SIZE_LIMIT = TEN ** BigInt(MAX_DIGITS);

const MINUS_SIGN = '−';
const CURRENCY_SYMBOLS = '$€£¥₹₩₽¢';
const FUNCTION_NAMES = 'round, abs, min, max, sum, floor, ceil';
const TOO_MANY_DIGITS = `The number has too many digits (the limit is ${MAX_DIGITS})`;
const PLAIN_NUMBER_HINT = ' (write plain digits such as 1234.56, without thousands separators or currency symbols)';

const DECIMAL_TEXT = /^([+\-−]?)(\d*)(?:\.(\d*))?(?:[eE]([+\-−]?)(\d+))?$/;
const NUMBER_AT = /(?:\d+\.?\d*|\.\d+)(?:[eE][+\-−]?\d+)?/y;
const NAME_AT = /[A-Za-z_][A-Za-z0-9_]*/y;
const WHITESPACE = /\s/;

// ---------------------------------------------------------------------------
// Fractions
// ---------------------------------------------------------------------------

function greatestCommonDivisor(a: bigint, b: bigint): bigint {
  let x = a < ZERO ? -a : a;
  let y = b < ZERO ? -b : b;
  while (y !== ZERO) {
    const rest = x % y;
    x = y;
    y = rest;
  }
  return x;
}

/** The reduced fraction n/d with a positive denominator. */
function fraction(n: bigint, d: bigint): Rational {
  if (d === ZERO) {
    throw new DecimalMathError('Division by zero');
  }
  if (n === ZERO) {
    return { n: ZERO, d: ONE };
  }
  const divisor = greatestCommonDivisor(n, d);
  const numerator = (d < ZERO ? -n : n) / divisor;
  const denominator = (d < ZERO ? -d : d) / divisor;
  if (numerator > SIZE_LIMIT || -numerator > SIZE_LIMIT || denominator > SIZE_LIMIT) {
    throw new DecimalMathError(TOO_MANY_DIGITS);
  }
  return { n: numerator, d: denominator };
}

function absolute(value: Rational): Rational {
  return value.n < ZERO ? { n: -value.n, d: value.d } : value;
}

function floorRational(value: Rational): Rational {
  let whole = value.n / value.d; // BigInt division drops the fraction, towards zero
  if (value.n < ZERO && value.n % value.d !== ZERO) {
    whole -= ONE;
  }
  return { n: whole, d: ONE };
}

function ceilRational(value: Rational): Rational {
  let whole = value.n / value.d;
  if (value.n > ZERO && value.n % value.d !== ZERO) {
    whole += ONE;
  }
  return { n: whole, d: ONE };
}

export function add(a: Rational, b: Rational): Rational {
  return fraction(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function subtract(a: Rational, b: Rational): Rational {
  return fraction(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function multiply(a: Rational, b: Rational): Rational {
  return fraction(a.n * b.n, a.d * b.d);
}

export function divide(a: Rational, b: Rational): Rational {
  if (b.n === ZERO) {
    throw new DecimalMathError('Division by zero');
  }
  return fraction(a.n * b.d, a.d * b.n);
}

export function compare(a: Rational, b: Rational): -1 | 0 | 1 {
  const left = a.n * b.d;
  const right = b.n * a.d;
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Reading numbers
// ---------------------------------------------------------------------------

type ReadOutcome = { ok: true; value: Rational } | { ok: false; reason: 'invalid' | 'tooLarge' };

const INVALID: ReadOutcome = { ok: false, reason: 'invalid' };
const TOO_LARGE: ReadOutcome = { ok: false, reason: 'tooLarge' };

function stripLeadingZeros(digits: string): string {
  return digits.replace(/^0+/, '');
}

function stripTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') {
    end -= 1;
  }
  return digits.slice(0, end);
}

function readDecimalText(text: string): ReadOutcome {
  const match = DECIMAL_TEXT.exec(text);
  if (!match) {
    return INVALID;
  }
  const sign = match[1];
  const whole = match[2];
  const rawDecimals = match[3] ?? '';
  if (whole === '' && rawDecimals === '') {
    return INVALID; // "", "+", "." and "e5" have no digits
  }

  let exponent = 0;
  const exponentDigits = stripLeadingZeros(match[5] ?? '');
  if (exponentDigits !== '') {
    if (exponentDigits.length > 4) {
      return TOO_LARGE;
    }
    exponent = Number(exponentDigits);
    if (exponent > MAX_EXPONENT) {
      return TOO_LARGE;
    }
    if (match[4] === '-' || match[4] === MINUS_SIGN) {
      exponent = -exponent;
    }
  }

  const decimals = stripTrailingZeros(rawDecimals);
  const digits = stripLeadingZeros(whole + decimals);
  if (digits === '') {
    return { ok: true, value: { n: ZERO, d: ONE } };
  }
  // The value is digits / 10^scale.
  const scale = decimals.length - exponent;
  if (digits.length > MAX_DIGITS || scale > MAX_DIGITS || digits.length - scale > MAX_DIGITS) {
    return TOO_LARGE;
  }
  const magnitude = BigInt(digits);
  const signed = sign === '-' || sign === MINUS_SIGN ? -magnitude : magnitude;
  const value = scale >= 0 ? fraction(signed, TEN ** BigInt(scale)) : fraction(signed * TEN ** BigInt(-scale), ONE);
  return { ok: true, value };
}

function readDecimal(input: unknown): ReadOutcome {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? readDecimalText(String(input)) : INVALID;
  }
  if (typeof input === 'string') {
    return readDecimalText(input.trim());
  }
  return INVALID;
}

function describeInput(input: unknown): string {
  if (typeof input === 'string') {
    return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}...` : input);
  }
  if (typeof input === 'number' || typeof input === 'boolean' || input === null || input === undefined) {
    return String(input);
  }
  return Array.isArray(input) ? 'a list' : `a value of type ${typeof input}`;
}

/** `label` names the argument in the message ("amounts[3] is not a number: …"). */
function parseLabeled(input: unknown, label: string | null): Rational {
  const outcome = readDecimal(input);
  if (outcome.ok) {
    return outcome.value;
  }
  const shown = describeInput(input);
  if (outcome.reason === 'tooLarge') {
    throw new DecimalMathError(
      label
        ? `${label} has too many digits (the limit is ${MAX_DIGITS}): ${shown}`
        : `${TOO_MANY_DIGITS}: ${shown}`,
    );
  }
  const hint = typeof input === 'string' ? PLAIN_NUMBER_HINT : '';
  throw new DecimalMathError(label ? `${label} is not a number: ${shown}${hint}` : `Not a number: ${shown}${hint}`);
}

/**
 * Parses a JSON number or a plain decimal string ("12", "-12.50", "+0.1", ".5",
 * "1e3", "1.5E-2"). No thousands separators, no currency symbols, no
 * NaN/Infinity. Numbers are converted through their shortest decimal string
 * (String(value)), so 0.1 is exactly 1/10. Throws DecimalMathError otherwise.
 *
 * Spaces around a string are ignored and the Unicode minus sign (−) counts as "-".
 */
export function parseDecimal(input: string | number): Rational {
  return parseLabeled(input, null);
}

// ---------------------------------------------------------------------------
// Rounding and printing
// ---------------------------------------------------------------------------

function isWholeNumberInRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

/** value × 10^decimals as a whole number, rounded half away from zero. */
function roundScaled(value: Rational, decimals: number): { scaled: bigint; exact: boolean } {
  const numerator = value.n * TEN ** BigInt(decimals);
  const magnitude = numerator < ZERO ? -numerator : numerator;
  let quotient = magnitude / value.d;
  const rest = magnitude % value.d;
  if (rest * TWO >= value.d) {
    quotient += ONE;
  }
  return { scaled: numerator < ZERO ? -quotient : quotient, exact: rest === ZERO };
}

function scaledToText(scaled: bigint, decimals: number): string {
  const negative = scaled < ZERO; // a negative whole number is never zero, so "-0" cannot be printed
  const digits = (negative ? -scaled : scaled).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const decimalDigits = stripTrailingZeros(digits.slice(digits.length - decimals));
  const text = decimalDigits === '' ? whole : `${whole}.${decimalDigits}`;
  return negative ? `-${text}` : text;
}

/** How many decimal places print n/d completely, or null when its decimal expansion never ends (1/3). */
function terminatingDecimalPlaces(denominator: bigint): number | null {
  let rest = denominator;
  let twos = 0;
  let fives = 0;
  while (rest % TWO === ZERO) {
    rest /= TWO;
    twos += 1;
  }
  while (rest % FIVE === ZERO) {
    rest /= FIVE;
    fives += 1;
  }
  return rest === ONE ? Math.max(twos, fives) : null;
}

/** Every decimal place of a value that has a finite decimal expansion (any sum or difference of decimals). */
function formatExact(value: Rational): string {
  const places = terminatingDecimalPlaces(value.d) ?? DEFAULT_MAX_DECIMALS;
  return scaledToText(roundScaled(value, places).scaled, places);
}

/**
 * Decimal text of a rational, rounded half away from zero to at most
 * `maxDecimals` places (default 10, whole number 0–100), without trailing zeros
 * ("34.12", "-0.5", "3"); `exact` is false when rounding changed the value
 * (1/3). Never prints "-0".
 */
export function formatDecimal(value: Rational, maxDecimals = DEFAULT_MAX_DECIMALS): { text: string; exact: boolean } {
  if (!isWholeNumberInRange(maxDecimals, MAX_FORMAT_DECIMALS)) {
    throw new DecimalMathError(`maxDecimals must be a whole number from 0 to ${MAX_FORMAT_DECIMALS}`);
  }
  const { scaled, exact } = roundScaled(value, maxDecimals);
  return { text: scaledToText(scaled, maxDecimals), exact };
}

/** Rounds half away from zero to `decimals` places (0–12) and returns the exact rational. */
export function roundRational(value: Rational, decimals: number): Rational {
  if (!isWholeNumberInRange(decimals, MAX_ROUND_DECIMALS)) {
    throw new DecimalMathError(`The number of decimals must be a whole number from 0 to ${MAX_ROUND_DECIMALS}`);
  }
  return fraction(roundScaled(value, decimals).scaled, TEN ** BigInt(decimals));
}

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

interface FunctionSpec {
  minArgs: number;
  maxArgs: number;
  apply: (args: Rational[]) => Rational;
}

function roundDecimalsArgument(value: Rational): number {
  if (value.d !== ONE || value.n < ZERO || value.n > BigInt(MAX_ROUND_DECIMALS)) {
    throw new DecimalMathError(
      `round: the number of decimals must be a whole number from 0 to ${MAX_ROUND_DECIMALS}`,
    );
  }
  return Number(value.n);
}

// A Map, not an object: "constructor(1)" must be an unknown function.
const FUNCTIONS = new Map<string, FunctionSpec>([
  [
    'round',
    {
      minArgs: 1,
      maxArgs: 2,
      apply: (args) => roundRational(args[0], args.length > 1 ? roundDecimalsArgument(args[1]) : 0),
    },
  ],
  ['abs', { minArgs: 1, maxArgs: 1, apply: (args) => absolute(args[0]) }],
  [
    'min',
    {
      minArgs: 1,
      maxArgs: Infinity,
      apply: (args) => args.reduce((lowest, value) => (compare(value, lowest) < 0 ? value : lowest)),
    },
  ],
  [
    'max',
    {
      minArgs: 1,
      maxArgs: Infinity,
      apply: (args) => args.reduce((highest, value) => (compare(value, highest) > 0 ? value : highest)),
    },
  ],
  ['sum', { minArgs: 1, maxArgs: Infinity, apply: (args) => args.reduce((total, value) => add(total, value)) }],
  ['floor', { minArgs: 1, maxArgs: 1, apply: (args) => floorRational(args[0]) }],
  ['ceil', { minArgs: 1, maxArgs: 1, apply: (args) => ceilRational(args[0]) }],
]);

function describeArgumentCount(spec: FunctionSpec): string {
  if (spec.maxArgs === Infinity) {
    return `at least ${spec.minArgs} argument${spec.minArgs === 1 ? '' : 's'}`;
  }
  if (spec.minArgs === spec.maxArgs) {
    return `${spec.minArgs} argument${spec.minArgs === 1 ? '' : 's'}`;
  }
  return `${spec.minArgs} or ${spec.maxArgs} arguments`;
}

function isMinus(character: string): boolean {
  return character === '-' || character === MINUS_SIGN;
}

function isMultiply(character: string): boolean {
  // * × · and the dot operator (U+22C5), which looks the same as the middle dot
  return character === '*' || character === '×' || character === '·' || character === '⋅';
}

function isDivide(character: string): boolean {
  return character === '/' || character === '÷';
}

/**
 * Recursive descent over the expression text:
 *
 *   sum      := product (('+' | '-') product)*
 *   product  := unary (('*' | '/') unary)*
 *   unary    := ('+' | '-')* postfix
 *   postfix  := primary '%'*
 *   primary  := number | '(' sum ')' | name '(' [sum (',' sum)*] ')'
 */
class ExpressionReader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly text: string) {}

  read(): Rational {
    this.skipWhitespace();
    if (this.pos >= this.text.length) {
      throw new DecimalMathError('The expression is empty');
    }
    const value = this.readSum();
    this.skipWhitespace();
    if (this.pos < this.text.length) {
      throw this.unexpected(this.pos, false);
    }
    return value;
  }

  private peek(): string {
    return this.pos < this.text.length ? this.text[this.pos] : '';
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length && WHITESPACE.test(this.text[this.pos])) {
      this.pos += 1;
    }
  }

  private readSum(): Rational {
    let left = this.readProduct();
    for (;;) {
      this.skipWhitespace();
      const operatorAt = this.pos;
      const character = this.peek();
      if (character === '+') {
        this.pos += 1;
        const right = this.readProduct();
        left = this.at(operatorAt, () => add(left, right));
      } else if (isMinus(character)) {
        this.pos += 1;
        const right = this.readProduct();
        left = this.at(operatorAt, () => subtract(left, right));
      } else {
        return left;
      }
    }
  }

  private readProduct(): Rational {
    let left = this.readUnary();
    for (;;) {
      this.skipWhitespace();
      const operatorAt = this.pos;
      const character = this.peek();
      if (isMultiply(character)) {
        this.pos += 1;
        const right = this.readUnary();
        left = this.at(operatorAt, () => multiply(left, right));
      } else if (isDivide(character)) {
        this.pos += 1;
        const right = this.readUnary();
        left = this.at(operatorAt, () => divide(left, right));
      } else {
        return left;
      }
    }
  }

  /** A loop, not recursion: two thousand minus signs must not exhaust the stack. */
  private readUnary(): Rational {
    let negative = false;
    for (;;) {
      this.skipWhitespace();
      const character = this.peek();
      if (character === '+') {
        this.pos += 1;
      } else if (isMinus(character)) {
        negative = !negative;
        this.pos += 1;
      } else {
        break;
      }
    }
    const value = this.readPostfix();
    return negative ? { n: -value.n, d: value.d } : value;
  }

  private readPostfix(): Rational {
    let value = this.readPrimary();
    for (;;) {
      this.skipWhitespace();
      if (this.peek() !== '%') {
        return value;
      }
      const percentAt = this.pos;
      this.pos += 1;
      const base = value;
      value = this.at(percentAt, () => divide(base, { n: HUNDRED, d: ONE }));
    }
  }

  private readPrimary(): Rational {
    this.skipWhitespace();
    const start = this.pos;
    if (this.peek() === '(') {
      this.enter(start);
      this.pos += 1;
      const value = this.readSum();
      this.skipWhitespace();
      if (this.peek() !== ')') {
        throw this.missingClose(start);
      }
      this.pos += 1;
      this.depth -= 1;
      return value;
    }

    NUMBER_AT.lastIndex = start;
    const number = NUMBER_AT.exec(this.text);
    if (number) {
      this.pos = start + number[0].length;
      const outcome = readDecimalText(number[0]);
      if (!outcome.ok) {
        throw new DecimalMathError(`${TOO_MANY_DIGITS} at position ${start}`, start);
      }
      return outcome.value;
    }

    NAME_AT.lastIndex = start;
    const name = NAME_AT.exec(this.text);
    if (name) {
      return this.readCall(name[0], start);
    }
    throw this.unexpected(start, true);
  }

  private readCall(name: string, start: number): Rational {
    this.pos = start + name.length;
    this.skipWhitespace();
    if (this.peek() !== '(') {
      throw this.unexpected(start, true);
    }
    const spec = FUNCTIONS.get(name.toLowerCase());
    if (!spec) {
      throw new DecimalMathError(
        `Unknown function ${JSON.stringify(name)} at position ${start} (available: ${FUNCTION_NAMES})`,
        start,
      );
    }

    const openAt = this.pos;
    this.enter(openAt);
    this.pos += 1;
    const args: Rational[] = [];
    this.skipWhitespace();
    if (this.peek() === ')') {
      this.pos += 1;
    } else {
      for (;;) {
        args.push(this.readSum());
        this.skipWhitespace();
        const character = this.peek();
        if (character === ',') {
          this.pos += 1;
        } else if (character === ')') {
          this.pos += 1;
          break;
        } else {
          throw this.missingClose(openAt);
        }
      }
    }
    this.depth -= 1;

    if (args.length < spec.minArgs || args.length > spec.maxArgs) {
      throw new DecimalMathError(
        `${name.toLowerCase()} expects ${describeArgumentCount(spec)} but got ${args.length} at position ${start}`,
        start,
      );
    }
    return this.at(start, () => spec.apply(args));
  }

  private enter(position: number): void {
    this.depth += 1;
    if (this.depth > MAX_NESTING_DEPTH) {
      throw new DecimalMathError(
        `The expression is nested too deeply at position ${position} (the limit is ${MAX_NESTING_DEPTH} levels)`,
        position,
      );
    }
  }

  /** Gives an arithmetic error (division by zero, too many digits) the place it happened. */
  private at(position: number, compute: () => Rational): Rational {
    try {
      return compute();
    } catch (error) {
      if (error instanceof DecimalMathError && error.position === undefined) {
        throw new DecimalMathError(`${error.message} at position ${position}`, position);
      }
      throw error;
    }
  }

  /** The error for whatever stands where a ")" should close the "(" at `openAt`. */
  private missingClose(openAt: number): DecimalMathError {
    if (this.pos >= this.text.length) {
      return new DecimalMathError(`Missing ")" for the "(" at position ${openAt}`, openAt);
    }
    return this.unexpected(this.pos, false);
  }

  /** A whole name ("total") or the single character at `position`. */
  private symbolAt(position: number): string {
    NAME_AT.lastIndex = position;
    const name = NAME_AT.exec(this.text);
    if (name) {
      return name[0];
    }
    const codePoint = this.text.codePointAt(position);
    return codePoint === undefined ? '' : String.fromCodePoint(codePoint);
  }

  private previousCharacter(position: number): string {
    let index = position - 1;
    while (index >= 0 && WHITESPACE.test(this.text[index])) {
      index -= 1;
    }
    return index >= 0 ? this.text[index] : '';
  }

  private unexpected(position: number, expectingValue: boolean): DecimalMathError {
    if (position >= this.text.length) {
      return new DecimalMathError(`The expression ends at position ${position}, where a number is expected`, position);
    }
    const found = this.symbolAt(position);
    const quoted = JSON.stringify(found);
    const message = expectingValue
      ? `Expected a number at position ${position} but found ${quoted}`
      : `Unexpected ${quoted} at position ${position}`;
    return new DecimalMathError(`${message}${this.hint(found, position, expectingValue)}`, position);
  }

  private hint(found: string, position: number, expectingValue: boolean): string {
    const previous = this.previousCharacter(position);
    if (found === '^' || (found === '*' && previous === '*')) {
      return ' (powers are not supported)';
    }
    if (found === ',') {
      return ' (write numbers without thousands separators; a comma only separates function arguments)';
    }
    if (found === ')' && !expectingValue) {
      return ' (there is no "(" for it)';
    }
    if (CURRENCY_SYMBOLS.includes(found)) {
      return ' (write amounts as plain numbers, without currency symbols)';
    }
    if (/^[A-Za-z_]/.test(found)) {
      return ` (only numbers, + - * / %, parentheses and the functions ${FUNCTION_NAMES} are allowed)`;
    }
    if (!expectingValue && /^[\d.(]/.test(found)) {
      return previous === '%'
        ? ' ("%" means percent, x% is x/100; there is no remainder operator)'
        : ' (an operator such as + or * is missing before it)';
    }
    return '';
  }
}

/** Evaluates an arithmetic expression exactly. Throws DecimalMathError with a readable message (and position) on any syntax error. */
export function evaluateExpression(expression: string): Rational {
  if (typeof expression !== 'string') {
    throw new DecimalMathError('The expression must be text');
  }
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new DecimalMathError(
      `The expression is too long (${expression.length} characters; the limit is ${MAX_EXPRESSION_LENGTH})`,
    );
  }
  return new ExpressionReader(expression).read();
}

/** evaluateExpression + formatDecimal(…, 10). */
export function calculate(expression: string): CalculationResult {
  const value = evaluateExpression(expression);
  const { text, exact } = formatDecimal(value, DEFAULT_MAX_DECIMALS);
  return { expression: expression.trim(), result: text, exact };
}

/**
 * Adds the amounts exactly; `matches` is true when |difference| <= tolerance
 * (default 0). Throws DecimalMathError naming the index of a bad amount
 * ("amounts[3] is not a number: …"). An empty list sums to "0".
 *
 * `total`, `expectedTotal` and `difference` are printed in full (a sum of
 * decimals always ends), not cut to ten places.
 */
export function sumAmounts(
  amounts: ReadonlyArray<string | number>,
  expectedTotal?: string | number | null,
  tolerance?: string | number | null,
): SumAmountsResult {
  if (!Array.isArray(amounts)) {
    throw new DecimalMathError('amounts must be a list of numbers');
  }
  let total: Rational = { n: ZERO, d: ONE };
  for (let index = 0; index < amounts.length; index += 1) {
    total = add(total, parseLabeled(amounts[index], `amounts[${index}]`));
  }

  const result: SumAmountsResult = { count: amounts.length, total: formatExact(total) };
  if (expectedTotal === null || expectedTotal === undefined) {
    return result;
  }

  const expected = parseLabeled(expectedTotal, 'expectedTotal');
  const allowed: Rational =
    tolerance === null || tolerance === undefined ? { n: ZERO, d: ONE } : parseLabeled(tolerance, 'tolerance');
  if (allowed.n < ZERO) {
    throw new DecimalMathError('tolerance must not be negative');
  }
  const difference = subtract(total, expected);
  result.expectedTotal = formatExact(expected);
  result.difference = formatExact(difference);
  result.matches = compare(absolute(difference), allowed) <= 0;
  return result;
}
