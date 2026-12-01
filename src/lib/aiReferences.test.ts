import { describe, expect, it } from 'vitest';

import {
  collectReferences,
  linkReferencesInTree,
  parseReferenceHref,
  referenceHref,
  splitTextReferences,
  type MarkdownNode,
} from './aiReferences';

const transaction = (id: number, text = `#${id}`) => ({ reference: { type: 'transaction' as const, id }, text });
const trip = (id: number, text = `#${id}`) => ({ reference: { type: 'trip' as const, id }, text });

describe('parseReferenceHref', () => {
  it('reads the link targets the assistant is told to write', () => {
    expect(parseReferenceHref('transaction:3296')).toEqual({ type: 'transaction', id: 3296 });
    expect(parseReferenceHref('txn:12')).toEqual({ type: 'transaction', id: 12 });
    expect(parseReferenceHref(' Trip:4 ')).toEqual({ type: 'trip', id: 4 });
    expect(referenceHref({ type: 'trip', id: 4 })).toBe('trip:4');
  });

  it('takes nothing else for a reference', () => {
    for (const href of ['https://example.com', 'trip:', 'trip:0', 'trip:abc', 'transaction:12/edit', 'account:3', '', undefined, null]) {
      expect(parseReferenceHref(href)).toBeNull();
    }
  });
});

describe('splitTextReferences', () => {
  it('finds transaction ids written as #id, also in lists and ranges', () => {
    expect(splitTextReferences('The fare #3296 ($51.98) and the tip #4627.')).toEqual([
      'The fare ',
      transaction(3296),
      ' ($51.98) and the tip ',
      transaction(4627),
      '.',
    ]);
    expect(splitTextReferences('(#3331, #3337, #3348–#3350)')).toEqual([
      '(', transaction(3331), ', ', transaction(3337), ', ', transaction(3348), '–', transaction(3350), ')',
    ]);
    expect(splitTextReferences('#7')).toEqual([transaction(7)]);
  });

  it('takes "trip #4" for the trip, not for transaction 4', () => {
    expect(splitTextReferences('Both are linked to trip #1 now.')).toEqual(['Both are linked to trip ', trip(1), ' now.']);
    expect(splitTextReferences('Trip#12')).toEqual(['Trip', trip(12)]);
  });

  it('leaves alone a number that is not a transaction id', () => {
    for (const text of [
      'No references here.',
      'project #2 and account #5',
      'Line #3 of the report, item #4, receipt #88',
      'see page#12 and abc#12',
      'https://example.com/#42 and /path#7',
      '&#123; is an entity',
      'color #1a2b3c and #12abc',
      'issue #0',
      '##12',
    ]) {
      expect(splitTextReferences(text), text).toEqual([text]);
    }
  });
});

describe('collectReferences', () => {
  it('lists every reference of a reply once, written as #id or as a link', () => {
    const markdown = [
      'The ride is #3296 and #4627, on [San Francisco 2026](trip:1).',
      'Again #3296, and [that charge](transaction:812) on trip #1.',
    ].join('\n');
    expect(collectReferences(markdown)).toEqual([
      { type: 'transaction', id: 3296 },
      { type: 'transaction', id: 4627 },
      { type: 'trip', id: 1 },
      { type: 'transaction', id: 812 },
    ]);
    expect(collectReferences('Nothing to see.')).toEqual([]);
  });
});

describe('linkReferencesInTree', () => {
  const text = (value: string): MarkdownNode => ({ type: 'text', value });

  it('turns #id in text into links, and leaves links and code as they are', () => {
    const tree: MarkdownNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            text('Matched #3296 on trip #1. '),
            { type: 'link', url: 'https://example.com', children: [text('see #5')] },
            { type: 'inlineCode', value: '#9' },
            { type: 'strong', children: [text('#4627')] },
          ],
        },
        { type: 'code', value: 'SELECT 1 -- #3' },
      ],
    };

    linkReferencesInTree(tree);

    expect(tree.children?.[0].children).toEqual([
      text('Matched '),
      { type: 'link', url: 'transaction:3296', children: [text('#3296')] },
      text(' on trip '),
      { type: 'link', url: 'trip:1', children: [text('#1')] },
      text('. '),
      { type: 'link', url: 'https://example.com', children: [text('see #5')] },
      { type: 'inlineCode', value: '#9' },
      { type: 'strong', children: [{ type: 'link', url: 'transaction:4627', children: [text('#4627')] }] },
    ]);
    expect(tree.children?.[1]).toEqual({ type: 'code', value: 'SELECT 1 -- #3' });
  });

  it('keeps a text node without references untouched', () => {
    const node = text('Nothing here');
    const tree: MarkdownNode = { type: 'root', children: [{ type: 'paragraph', children: [node] }] };
    linkReferencesInTree(tree);
    expect(tree.children?.[0].children?.[0]).toBe(node);
  });
});
