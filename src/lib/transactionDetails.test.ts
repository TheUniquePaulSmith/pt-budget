import { describe, expect, it } from 'vitest';

import {
  TransactionDetailsError,
  computeSumCheck,
  humanizeFieldKey,
  normalizeDetailInput,
  normalizeDetailInputs,
  normalizeFieldKey,
  parseDetailFields,
  serializeDetailFields,
} from './transactionDetails';
import { TRANSACTION_DETAIL_LIMITS } from '../types/transactionDetails';

const ride = (overrides: Record<string, unknown> = {}) => ({
  kind: 'purchase_receipt',
  title: 'CityRide to the airport',
  documentName: 'ride-receipt.pdf',
  amount: 34.12,
  currency: 'usd',
  fields: [
    { key: 'pickup', value: '500 Howard St' },
    { key: 'Pickup Time', value: '2026-03-09 18:42', type: 'datetime' },
    { key: 'fare', label: 'Trip fare', value: '28.12', type: 'money' },
    { key: 'tip', value: 6, type: 'money' },
    { key: 'distance', value: 14.3 },
  ],
  transactions: [{ transactionId: 1, role: 'Fare' }, { transactionId: 2, role: ' Tip ' }],
  comment: '  CityRide to the airport,\n fare + tip ',
  ...overrides,
});

const messageOf = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(TransactionDetailsError);
    expect((error as TransactionDetailsError).code).toBe('INVALID_INPUT');
    return (error as Error).message;
  }
  throw new Error('expected the input to be refused');
};

describe('normalizeDetailInput', () => {
  it('normalises a record: keys, typed values, currency, one-line text', () => {
    const record = normalizeDetailInput(ride());

    expect(record).toMatchObject({
      kind: 'purchase_receipt',
      title: 'CityRide to the airport',
      documentName: 'ride-receipt.pdf',
      amount: 34.12,
      currency: 'USD',
      comment: 'CityRide to the airport, fare + tip',
      transactions: [{ transactionId: 1, role: 'Fare' }, { transactionId: 2, role: 'Tip' }],
    });
    expect(record.fields).toEqual([
      { key: 'pickup', value: '500 Howard St' },
      { key: 'pickup_time', value: '2026-03-09T18:42', type: 'datetime' },
      { key: 'fare', label: 'Trip fare', value: 28.12, type: 'money' },
      { key: 'tip', value: 6, type: 'money' },
      // A number given without a type is a number.
      { key: 'distance', value: 14.3, type: 'number' },
    ]);
    expect(JSON.parse(record.detailsJson)).toEqual({ version: 1, fields: record.fields });
  });

  it('leaves out a field nobody gave a value for, and accepts a record with no fields or amount', () => {
    const record = normalizeDetailInput(ride({
      amount: null,
      currency: '',
      documentName: undefined,
      comment: '   ',
      fields: [{ key: 'driver', value: '' }, { key: 'vehicle', value: null }, { key: 'note', value: 'Airport run' }],
    }));
    expect(record.fields).toEqual([{ key: 'note', value: 'Airport run' }]);
    expect(record).toMatchObject({ amount: null, currency: null, documentName: null, comment: null });

    expect(normalizeDetailInput(ride({ fields: undefined })).fields).toEqual([]);
  });

  it('rounds the amount and money values to cents', () => {
    const record = normalizeDetailInput(ride({ amount: '34.119999', fields: [{ key: 'tax', value: 2.005, type: 'money' }] }));
    expect(record.amount).toBe(34.12);
    expect(record.fields[0].value).toBe(2.01);
  });

  it.each([
    ['an unknown kind', { kind: 'receipt' }, 'records[0]: kind must be one of purchase_receipt, expense_report_line, other'],
    ['a missing title', { title: '  ' }, 'records[0]: title is required'],
    ['a title that is too long', { title: 'x'.repeat(161) }, 'records[0]: title is longer than 160 characters'],
    ['an amount with a currency sign', { amount: '$34.12' }, 'records[0]: amount must be a plain number such as 34.12'],
    ['a currency that is no code', { currency: 'dollars' }, 'records[0]: currency must be a three-letter ISO 4217 code such as USD'],
    ['no transactions', { transactions: [] }, 'records[0]: transactions must list at least one transaction the item covers'],
    ['a transaction id that is no id', { transactions: [{ transactionId: 1.5 }] }, 'records[0].transactions[0]: transactionId must be the id of a transaction'],
    ['a transaction listed twice', { transactions: [{ transactionId: 4 }, { transactionId: 4 }] }, 'records[0].transactions[1]: transaction 4 is listed twice in this record'],
    ['a money value with text in it', { fields: [{ key: 'fare', value: '28.12 USD', type: 'money' }] }, 'records[0].fields[0]: a money value must be a plain number such as 28.12, without a currency sign'],
    ['a date in another order', { fields: [{ key: 'check_in', value: '03/09/2026', type: 'date' }] }, 'records[0].fields[0]: a date value must be YYYY-MM-DD'],
    ['a time that does not exist', { fields: [{ key: 'pickup_time', value: '2026-03-09T25:00', type: 'datetime' }] }, 'records[0].fields[0]: a datetime value must be YYYY-MM-DDTHH:MM'],
    ['an unknown field type', { fields: [{ key: 'fare', value: 1, type: 'currency' }] }, 'records[0].fields[0]: type must be one of text, money, date, datetime, number'],
    ['a key used twice', { fields: [{ key: 'tip', value: 1 }, { key: 'Tip', value: 2 }] }, 'records[0].fields[1]: key "tip" is used twice in this record'],
    ['a key with no Latin letters', { fields: [{ key: '運賃', value: 1 }] }, 'records[0].fields[0]: key "運賃" must be a snake_case name in Latin letters; put the display text in label'],
    ['a value that is an object', { fields: [{ key: 'fare', value: { amount: 1 } }] }, 'records[0].fields[0]: value must be text or a number'],
    ['a value that is too long', { fields: [{ key: 'note', value: 'x'.repeat(501) }] }, 'records[0].fields[0]: value is longer than 500 characters'],
  ])('refuses %s and says where', (_name, overrides, expected) => {
    expect(messageOf(() => normalizeDetailInput(ride(overrides)))).toBe(expected);
  });

  it('holds an item to its field count, its size and its number of transactions', () => {
    const fields = (count: number, length = 5) =>
      Array.from({ length: count }, (_unused, index) => ({ key: `field_${index}`, value: 'x'.repeat(length) }));

    expect(normalizeDetailInput(ride({ fields: fields(TRANSACTION_DETAIL_LIMITS.maxFields) })).fields).toHaveLength(40);
    expect(messageOf(() => normalizeDetailInput(ride({ fields: fields(41) })))).toBe('records[0]: has 41 fields; at most 40 are kept');
    expect(messageOf(() => normalizeDetailInput(ride({ fields: fields(40, 400) })))).toBe(
      'records[0]: its fields take more than 8192 bytes; keep the facts and leave out long text'
    );
    expect(messageOf(() => normalizeDetailInput(ride({
      transactions: Array.from({ length: 21 }, (_unused, index) => ({ transactionId: index + 1 })),
    })))).toBe('records[0]: links 21 transactions; at most 20 per item');
  });
});

describe('normalizeDetailInputs', () => {
  it('names the record that is wrong by its place in the batch', () => {
    expect(messageOf(() => normalizeDetailInputs([ride(), ride({ title: '' })]))).toBe('records[1]: title is required');
  });

  it('refuses an empty batch and one that is too large', () => {
    expect(messageOf(() => normalizeDetailInputs([]))).toBe('records must list at least one item to save');
    expect(messageOf(() => normalizeDetailInputs('nothing'))).toBe('records must list at least one item to save');
    expect(messageOf(() => normalizeDetailInputs(Array.from({ length: 51 }, () => ride())))).toBe(
      'records has 51 items; save at most 50 per call'
    );
  });
});

describe('field keys', () => {
  it('turns what a model writes into one spelling', () => {
    expect(normalizeFieldKey('Pickup Time')).toBe('pickup_time');
    expect(normalizeFieldKey(' order-number ')).toBe('order_number');
    expect(normalizeFieldKey('check.in')).toBe('check_in');
    expect(normalizeFieldKey('__Total (USD)__')).toBe('total_usd');
    expect(normalizeFieldKey('運賃')).toBe('');
  });

  it('makes a readable label from a key that has none', () => {
    expect(humanizeFieldKey('loyalty_points_earned')).toBe('Loyalty points earned');
    expect(humanizeFieldKey('tip')).toBe('Tip');
  });
});

describe('parseDetailFields', () => {
  it('reads back what was stored', () => {
    const fields = normalizeDetailInput(ride()).fields;
    expect(parseDetailFields(serializeDetailFields(fields))).toEqual(fields);
  });

  it('drops what it cannot read instead of failing', () => {
    expect(parseDetailFields(null)).toEqual([]);
    expect(parseDetailFields('not json')).toEqual([]);
    expect(parseDetailFields('{"version":1}')).toEqual([]);
    expect(parseDetailFields(JSON.stringify({
      version: 1,
      fields: [
        { key: 'fare', value: 28.12, type: 'money' },
        { key: '', value: 'no key' },
        { key: 'nested', value: { a: 1 } },
        'text',
        { key: 'odd_type', value: 'kept as text', type: 'colour' },
      ],
    }))).toEqual([
      { key: 'fare', value: 28.12, type: 'money' },
      { key: 'odd_type', value: 'kept as text' },
    ]);
  });
});

describe('computeSumCheck', () => {
  const charge = (amount: number | null, currency: string | null = 'USD') => ({ amount, currency });

  it('adds up the charges of one item with the sign turned', () => {
    expect(computeSumCheck(34.12, 'USD', [charge(-28.12), charge(-6)])).toEqual({
      documentAmount: 34.12,
      documentCurrency: 'USD',
      linkedTotal: 34.12,
      linkedCurrency: 'USD',
      difference: 0,
      sumMatches: true,
    });
  });

  it('compares in cents, so binary fractions cannot make a match fail', () => {
    expect(computeSumCheck(0.3, null, [charge(-0.1), charge(-0.2)])).toMatchObject({ linkedTotal: 0.3, difference: 0, sumMatches: true });
  });

  it('reports the difference when the charges do not add up to the item', () => {
    expect(computeSumCheck(34.12, 'USD', [charge(-28.12)])).toMatchObject({ linkedTotal: 28.12, difference: 6, sumMatches: false });
    expect(computeSumCheck(30, 'USD', [charge(-28.12), charge(-6)])).toMatchObject({ difference: -4.12, sumMatches: false });
  });

  it('counts a refund against the item', () => {
    // A credit line on a report is negative; the refund on the card is positive.
    expect(computeSumCheck(-12.5, 'USD', [charge(12.5)])).toMatchObject({ linkedTotal: -12.5, sumMatches: true });
    expect(computeSumCheck(20, 'USD', [charge(-32.5), charge(12.5)])).toMatchObject({ linkedTotal: 20, sumMatches: true });
  });

  it('has nothing to compare without a document amount, but still gives the total of the charges', () => {
    expect(computeSumCheck(null, null, [charge(-28.12), charge(-6)])).toEqual({
      documentAmount: null,
      documentCurrency: null,
      linkedTotal: 34.12,
      linkedCurrency: 'USD',
      difference: null,
      sumMatches: null,
    });
  });

  it('does not compare across currencies', () => {
    expect(computeSumCheck(34.12, 'EUR', [charge(-34.12, 'USD')])).toMatchObject({ linkedTotal: 34.12, linkedCurrency: 'USD', difference: null, sumMatches: null });
    expect(computeSumCheck(34.12, 'USD', [charge(-28.12, 'USD'), charge(-6, 'EUR')])).toMatchObject({ linkedTotal: null, linkedCurrency: null, sumMatches: null });
    // No currency on the document: the charges' currency is taken as meant.
    expect(computeSumCheck(34.12, null, [charge(-34.12, 'EUR')])).toMatchObject({ sumMatches: true });
  });

  it('gives no total when a charge has no amount or there are no charges', () => {
    expect(computeSumCheck(10, 'USD', [charge(null)])).toMatchObject({ linkedTotal: null, sumMatches: null });
    expect(computeSumCheck(10, 'USD', [])).toMatchObject({ linkedTotal: null, sumMatches: null });
    expect(Object.is(computeSumCheck(0, 'USD', [charge(0)]).linkedTotal, 0)).toBe(true);
  });
});
