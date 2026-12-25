/**
 * Text of an amount field, both ways. Forms keep an amount as a plain decimal
 * string ("123456.12", what `Number()` reads); the field shows it grouped for
 * the active locale ("123,456.12", "123.456,12"). Pure: `AmountField` adds the
 * React and caret parts.
 */

import { DEFAULT_LOCALE } from './formatting';

export interface AmountSeparators {
  decimal: string;
  /** Null when the locale does not group digits. */
  group: string | null;
}

const separatorCache = new Map<string, AmountSeparators>();

export function amountSeparators(locale: string = DEFAULT_LOCALE): AmountSeparators {
  let found = separatorCache.get(locale);
  if (!found) {
    const parts = new Intl.NumberFormat(locale, { minimumFractionDigits: 1 }).formatToParts(12345678.9);
    found = {
      decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
      group: parts.find((part) => part.type === 'group')?.value ?? null,
    };
    separatorCache.set(locale, found);
  }
  return found;
}

const PLAIN_AMOUNT = /^(-?)(\d*)(?:(\.)(\d*))?$/;

/**
 * The plain decimal string as the field shows it. `pad` fills a started
 * fraction to two digits ("5.5" → "5.50") for a value nobody is typing.
 * Anything that is not a plain decimal is returned unchanged.
 */
export function formatAmountInput(value: string, locale: string = DEFAULT_LOCALE, { pad = false }: { pad?: boolean } = {}): string {
  const match = PLAIN_AMOUNT.exec(value.trim());
  if (!match) return value;
  const [, sign, whole, point, fraction = ''] = match;
  const grouped = whole === '' ? '' : new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(whole));
  if (!point) return sign + grouped;
  if (pad && fraction === '') return sign + grouped;
  return sign + grouped + amountSeparators(locale).decimal + (pad ? fraction.padEnd(2, '0') : fraction);
}

/**
 * What was typed, as a plain decimal string. Only digits, the locale's first
 * decimal separator and (when allowed) a leading minus count; grouping and
 * anything else is dropped.
 */
export function parseAmountInput(text: string, locale: string = DEFAULT_LOCALE, { allowNegative = false }: { allowNegative?: boolean } = {}): string {
  const { decimal } = amountSeparators(locale);
  const negative = allowNegative && /^\s*[-\u2212]/.test(text);
  let whole = '';
  let fraction: string | null = null;
  for (const char of text) {
    if (char >= '0' && char <= '9') {
      if (fraction === null) whole += char;
      else fraction += char;
    } else if (char === decimal && fraction === null) {
      fraction = '';
    }
  }
  whole = whole.replace(/^0+(?=\d)/, '');
  return (negative ? '-' : '') + whole + (fraction === null ? '' : `.${fraction}`);
}

/**
 * A pasted amount ("$1,234.56", "1.234,56 €", "(12.00)") as a plain decimal
 * string, or null when there is no number in it. The text decides its own
 * decimal mark: the last of two different separators; a lone one is decimal
 * unless it is the locale's grouping mark in front of exactly three digits.
 */
export function parsePastedAmount(text: string, locale: string = DEFAULT_LOCALE, { allowNegative = false }: { allowNegative?: boolean } = {}): string | null {
  const trimmed = text.trim();
  if (!/\d/.test(trimmed)) return null;
  const negative = allowNegative && (/^[^\d]*[-\u2212]/.test(trimmed) || /^\(.*\)$/.test(trimmed) || /\d\s*[-\u2212]$/.test(trimmed));
  // Marks outside the digits belong to the currency ("Fr. 12"), not to the number.
  const body = trimmed.slice(trimmed.search(/\d|[.,]\d/)).replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  const lastDot = body.lastIndexOf('.');
  const lastComma = body.lastIndexOf(',');
  let decimalAt = Math.max(lastDot, lastComma);
  if (decimalAt >= 0 && (lastDot < 0 || lastComma < 0)) {
    const mark = body[decimalAt];
    const repeated = body.indexOf(mark) !== decimalAt;
    const groupsThousands = mark !== amountSeparators(locale).decimal && body.length - decimalAt - 1 === 3;
    if (repeated || groupsThousands) decimalAt = -1;
  }
  const digits = (part: string) => part.replace(/\D/g, '');
  const whole = digits(decimalAt < 0 ? body : body.slice(0, decimalAt)).replace(/^0+(?=\d)/, '');
  const fraction = decimalAt < 0 ? '' : digits(body.slice(decimalAt + 1));
  return (negative ? '-' : '') + (whole || '0') + (fraction ? `.${fraction}` : '');
}

/** Characters left of `position` that survive formatting (digits, decimal mark, minus): where the caret belongs. */
export function significantBefore(text: string, position: number, locale: string = DEFAULT_LOCALE): number {
  const { decimal } = amountSeparators(locale);
  let count = 0;
  for (const char of text.slice(0, position)) {
    if ((char >= '0' && char <= '9') || char === decimal || char === '-' || char === '\u2212') count += 1;
  }
  return count;
}

/** The caret position in `text` with `count` significant characters on its left. */
export function caretAfterSignificant(text: string, count: number, locale: string = DEFAULT_LOCALE): number {
  let position = 0;
  while (position < text.length && significantBefore(text, position, locale) < count) position += 1;
  return position;
}
