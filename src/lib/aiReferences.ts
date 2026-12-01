/**
 * References to the user's own items in what the assistant writes (pure: no
 * React, no database). A transaction is written as `#123`; a trip, or any item
 * the assistant wants to name by its own words, as a markdown link to
 * `trip:4` / `transaction:123`. The chat turns each one that really exists
 * into something the user can click to open the item.
 */

export type AiReferenceType = 'transaction' | 'trip';

export interface AiReference {
  type: AiReferenceType;
  id: number;
}

/** A piece of text, or a reference with the text it was written as. */
export type AiTextSegment = string | { reference: AiReference; text: string };

const HREF_RE = /^(transaction|txn|trip):(\d{1,9})$/i;
const LINK_TARGET_RE = /\]\(\s*((?:transaction|txn|trip):\d{1,9})\s*\)/gi;
/**
 * `#123` in running text: not part of a word, an HTML entity (`&#123;`), a
 * path or a URL fragment, and not followed by more of a word.
 */
const HASH_ID_RE = /#(\d{1,9})(?![\w#])/g;
const BEFORE_HASH_BLOCKED_RE = /[\w#&/.]$/;
/** The word right before `#123` can say what kind of thing it is. */
const TRIP_WORD_RE = /\btrips?\s*$/i;
const OTHER_THING_RE = /\b(?:projects?|accounts?|categor(?:y|ies)|loans?|cards?|lines?|items?|steps?|rows?|pages?|receipts?|invoices?|orders?|reports?|checks?|no|number|nr)\.?\s*$/i;

export function referenceKey(reference: AiReference): string {
  return `${reference.type}:${reference.id}`;
}

/** The link target a reference is written as: `transaction:123`, `trip:4`. */
export function referenceHref(reference: AiReference): string {
  return referenceKey(reference);
}

/** Reads a link target such as `transaction:3296`, `txn:3296` or `trip:1`; anything else is no reference. */
export function parseReferenceHref(href: string | null | undefined): AiReference | null {
  const match = typeof href === 'string' ? HREF_RE.exec(href.trim()) : null;
  if (!match) {
    return null;
  }
  const id = Number(match[2]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }
  return { type: match[1].toLowerCase() === 'trip' ? 'trip' : 'transaction', id };
}

/**
 * Splits plain text at the `#123` references in it. `#123` is a transaction,
 * unless the word before it says otherwise: "trip #4" is the trip, and
 * "project #2", "line #3" and the like are left as text (the number is not a
 * transaction's).
 */
export function splitTextReferences(text: string): AiTextSegment[] {
  const segments: AiTextSegment[] = [];
  let cursor = 0;
  HASH_ID_RE.lastIndex = 0;
  for (let match = HASH_ID_RE.exec(text); match; match = HASH_ID_RE.exec(text)) {
    const before = text.slice(0, match.index);
    const id = Number(match[1]);
    const isTrip = TRIP_WORD_RE.test(before);
    if (id <= 0 || (!isTrip && (BEFORE_HASH_BLOCKED_RE.test(before) || OTHER_THING_RE.test(before)))) {
      continue;
    }
    if (match.index > cursor) {
      segments.push(text.slice(cursor, match.index));
    }
    segments.push({ reference: { type: isTrip ? 'trip' : 'transaction', id }, text: match[0] });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length || segments.length === 0) {
    segments.push(text.slice(cursor));
  }
  return segments;
}

/** Every reference in a piece of markdown (as `#123` or as a link target), each once, in order of appearance. */
export function collectReferences(markdown: string): AiReference[] {
  const found = new Map<string, AiReference>();
  const add = (reference: AiReference | null) => {
    if (reference && !found.has(referenceKey(reference))) {
      found.set(referenceKey(reference), reference);
    }
  };
  for (const segment of splitTextReferences(markdown)) {
    if (typeof segment !== 'string') {
      add(segment.reference);
    }
  }
  LINK_TARGET_RE.lastIndex = 0;
  for (let match = LINK_TARGET_RE.exec(markdown); match; match = LINK_TARGET_RE.exec(markdown)) {
    add(parseReferenceHref(match[1]));
  }
  return [...found.values()];
}

/** A node of a markdown syntax tree, as far as this module looks at it. */
export interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

/**
 * Rewrites a markdown syntax tree so that every `#123` in its text becomes a
 * link to `transaction:123` (or `trip:4`). Text inside links and code is left
 * alone. The renderer decides what such a link looks like, and whether the
 * item exists at all.
 */
export function linkReferencesInTree(node: MarkdownNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') {
    return;
  }
  const next: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type !== 'text' || typeof child.value !== 'string') {
      linkReferencesInTree(child);
      next.push(child);
      continue;
    }
    const segments = splitTextReferences(child.value);
    if (segments.every((segment) => typeof segment === 'string')) {
      next.push(child);
      continue;
    }
    for (const segment of segments) {
      if (typeof segment === 'string') {
        if (segment) {
          next.push({ type: 'text', value: segment });
        }
      } else {
        next.push({ type: 'link', url: referenceHref(segment.reference), children: [{ type: 'text', value: segment.text }] });
      }
    }
  }
  node.children = next;
}
