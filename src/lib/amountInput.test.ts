import { describe, expect, it } from 'vitest';

import { caretAfterSignificant, formatAmountInput, parseAmountInput, parsePastedAmount, significantBefore } from './amountInput';

describe('formatAmountInput', () => {
  it('groups the whole part and leaves the fraction as typed', () => {
    expect(formatAmountInput('123456.12')).toBe('123,456.12');
    expect(formatAmountInput('1234567')).toBe('1,234,567');
    expect(formatAmountInput('-1234.5')).toBe('-1,234.5');
    expect(formatAmountInput('1234.')).toBe('1,234.');
    expect(formatAmountInput('.5')).toBe('.5');
    expect(formatAmountInput('')).toBe('');
    expect(formatAmountInput('-')).toBe('-');
  });

  it('pads a started fraction of a value nobody is typing', () => {
    expect(formatAmountInput('1234.5', 'en-US', { pad: true })).toBe('1,234.50');
    expect(formatAmountInput('1234', 'en-US', { pad: true })).toBe('1,234');
    expect(formatAmountInput('1234.', 'en-US', { pad: true })).toBe('1,234');
    expect(formatAmountInput('0.125', 'en-US', { pad: true })).toBe('0.125');
  });

  it('uses the separators of the locale and keeps digits beyond double precision', () => {
    expect(formatAmountInput('123456.12', 'de-DE')).toBe('123.456,12');
    expect(formatAmountInput('12345678901234567890')).toBe('12,345,678,901,234,567,890');
  });

  it('returns text that is not a plain decimal unchanged', () => {
    expect(formatAmountInput('1e3')).toBe('1e3');
  });
});

describe('parseAmountInput', () => {
  it('reads grouped text back as a plain decimal', () => {
    expect(parseAmountInput('123,456.12')).toBe('123456.12');
    expect(parseAmountInput('123.456,12', 'de-DE')).toBe('123456.12');
    expect(parseAmountInput('1,234.')).toBe('1234.');
    expect(parseAmountInput('')).toBe('');
  });

  it('drops letters, a second decimal mark and leading zeros', () => {
    expect(parseAmountInput('12a.5.6')).toBe('12.56');
    expect(parseAmountInput('007')).toBe('7');
    expect(parseAmountInput('0.5')).toBe('0.5');
  });

  it('keeps a minus only where negative amounts are allowed', () => {
    expect(parseAmountInput('-1,234')).toBe('1234');
    expect(parseAmountInput('-1,234', 'en-US', { allowNegative: true })).toBe('-1234');
  });

  it('round-trips every supported language', () => {
    for (const locale of ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'ja-JP', 'ko-KR', 'pt-BR', 'it-IT']) {
      for (const value of ['0', '1234', '12345.6', '1234567.89']) {
        expect(parseAmountInput(formatAmountInput(value, locale), locale)).toBe(value);
      }
    }
  });
});

describe('parsePastedAmount', () => {
  it('lets the pasted text decide its decimal mark', () => {
    expect(parsePastedAmount('$1,234.56')).toBe('1234.56');
    expect(parsePastedAmount('1.234,56 €')).toBe('1234.56');
    expect(parsePastedAmount('1.234.567')).toBe('1234567');
    expect(parsePastedAmount('1,50')).toBe('1.50');
    expect(parsePastedAmount('1,234')).toBe('1234');
    expect(parsePastedAmount('1.234')).toBe('1.234');
    expect(parsePastedAmount('12.50', 'de-DE')).toBe('12.50');
    expect(parsePastedAmount('1.234', 'de-DE')).toBe('1234');
  });

  it('reads negatives in the ways statements print them, where allowed', () => {
    const options = { allowNegative: true };
    expect(parsePastedAmount('-$12.00', 'en-US', options)).toBe('-12.00');
    expect(parsePastedAmount('(12.00)', 'en-US', options)).toBe('-12.00');
    expect(parsePastedAmount('-12.00')).toBe('12.00');
  });

  it('is null when there is no number', () => {
    expect(parsePastedAmount('n/a')).toBeNull();
  });
});

describe('caret', () => {
  it('stays behind the same digit when a separator appears', () => {
    // "1234|" becomes "1,234|"; "12|34" becomes "1,2|34".
    expect(caretAfterSignificant('1,234', significantBefore('1234', 4))).toBe(5);
    expect(caretAfterSignificant('1,234', significantBefore('1234', 2))).toBe(3);
    expect(caretAfterSignificant('1,234', 0)).toBe(0);
  });
});
