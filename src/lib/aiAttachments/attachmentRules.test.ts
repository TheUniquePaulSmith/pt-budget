import { describe, expect, it } from 'vitest';

import { DEFAULT_ATTACHMENT_LIMITS } from '@/lib/aiTools/attachmentLimits';
import {
  attachmentAcceptAttribute,
  decideAttachments,
  sniffAttachmentType,
  type AttachmentCandidate,
  type AttachmentContext,
} from './attachmentRules';

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new Uint8Array(Array.from(text, (char) => char.charCodeAt(0)));

const PDF_HEAD = ascii('%PDF-1.7\n%âã');
const JPEG_HEAD = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46);
const PNG_HEAD = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00);
const GIF_HEAD = ascii('GIF89a\u0001\u0000');
const WEBP_HEAD = new Uint8Array([...ascii('RIFF'), 0x24, 0x00, 0x00, 0x00, ...ascii('WEBPVP8 ')]);

const MB = 1024 * 1024;

function context(overrides: Partial<AttachmentContext> = {}): AttachmentContext {
  return {
    capabilities: { images: true, pdf: true },
    limits: DEFAULT_ATTACHMENT_LIMITS,
    draftCount: 0,
    conversationCount: 0,
    conversationBytes: 0,
    ...overrides,
  };
}

function file(name: string, head: Uint8Array, size = 1000): AttachmentCandidate {
  return { name, size, head };
}

describe('sniffAttachmentType', () => {
  it('recognises PDF, JPEG, PNG, GIF and WebP by their first bytes', () => {
    expect(sniffAttachmentType(PDF_HEAD)).toEqual({ kind: 'pdf', mediaType: 'application/pdf' });
    expect(sniffAttachmentType(JPEG_HEAD)).toEqual({ kind: 'image', mediaType: 'image/jpeg' });
    expect(sniffAttachmentType(PNG_HEAD)).toEqual({ kind: 'image', mediaType: 'image/png' });
    expect(sniffAttachmentType(GIF_HEAD)).toEqual({ kind: 'image', mediaType: 'image/gif' });
    expect(sniffAttachmentType(WEBP_HEAD)).toEqual({ kind: 'image', mediaType: 'image/webp' });
  });

  it('refuses everything else, whatever it is called', () => {
    expect(sniffAttachmentType(ascii('PK\u0003\u0004 a zip or docx'))).toBeNull();
    expect(sniffAttachmentType(ascii('Date,Amount,Description'))).toBeNull();
    expect(sniffAttachmentType(new Uint8Array([...ascii('RIFF'), 0x24, 0, 0, 0, ...ascii('WAVEfmt ')]))).toBeNull();
    expect(sniffAttachmentType(bytes())).toBeNull();
    expect(sniffAttachmentType(bytes(0x25, 0x50))).toBeNull();
  });
});

describe('decideAttachments', () => {
  it('accepts files the model reads and reports the type found in the bytes, not in the name', () => {
    const decision = decideAttachments(
      [file('report.pdf', PDF_HEAD, 2 * MB), file('receipt.txt', JPEG_HEAD), file('notes.pdf', ascii('Just text, not a PDF'))],
      context()
    );

    expect(decision.accepted).toEqual([
      { index: 0, name: 'report.pdf', size: 2 * MB, kind: 'pdf', mediaType: 'application/pdf' },
      { index: 1, name: 'receipt.txt', size: 1000, kind: 'image', mediaType: 'image/jpeg' },
    ]);
    expect(decision.rejected).toEqual([{ index: 2, name: 'notes.pdf', reason: 'unsupportedType' }]);
  });

  it('refuses a kind the model cannot read, and everything when nothing is known about the model', () => {
    const files = [file('a.pdf', PDF_HEAD), file('b.png', PNG_HEAD)];

    expect(decideAttachments(files, context({ capabilities: { images: true, pdf: false } })).rejected).toEqual([
      { index: 0, name: 'a.pdf', reason: 'pdfNotSupported' },
    ]);
    expect(decideAttachments(files, context({ capabilities: { images: false, pdf: true } })).rejected).toEqual([
      { index: 1, name: 'b.png', reason: 'imagesNotSupported' },
    ]);
    expect(decideAttachments(files, context({ capabilities: null })).accepted).toEqual([]);
  });

  it('refuses an empty file', () => {
    expect(decideAttachments([file('empty.pdf', PDF_HEAD, 0)], context()).rejected).toEqual([
      { index: 0, name: 'empty.pdf', reason: 'empty' },
    ]);
  });

  it('stops at the files-per-message limit, counting what the draft already holds', () => {
    const limits = { ...DEFAULT_ATTACHMENT_LIMITS, maxFilesPerMessage: 3 };
    const decision = decideAttachments(
      [file('1.pdf', PDF_HEAD), file('2.pdf', PDF_HEAD), file('3.pdf', PDF_HEAD)],
      context({ limits, draftCount: 2, conversationCount: 2 })
    );
    expect(decision.accepted.map((accepted) => accepted.name)).toEqual(['1.pdf']);
    expect(decision.rejected.map((rejected) => rejected.reason)).toEqual(['tooManyInMessage', 'tooManyInMessage']);
  });

  it('stops at the files-per-conversation limit', () => {
    const limits = { ...DEFAULT_ATTACHMENT_LIMITS, maxFilesPerConversation: 5 };
    const decision = decideAttachments([file('a.pdf', PDF_HEAD), file('b.pdf', PDF_HEAD)], context({ limits, conversationCount: 4 }));
    expect(decision.accepted.map((accepted) => accepted.name)).toEqual(['a.pdf']);
    expect(decision.rejected).toEqual([{ index: 1, name: 'b.pdf', reason: 'tooManyInConversation' }]);
  });

  it('keeps the conversation under its total size, and still takes a smaller file after one that is too large', () => {
    const limits = { ...DEFAULT_ATTACHMENT_LIMITS, maxTotalMegabytes: 10 };
    const decision = decideAttachments(
      [file('big.pdf', PDF_HEAD, 6 * MB), file('small.png', PNG_HEAD, 1 * MB), file('exact.pdf', PDF_HEAD, 2 * MB)],
      context({ limits, conversationBytes: 7 * MB })
    );
    expect(decision.rejected).toEqual([{ index: 0, name: 'big.pdf', reason: 'totalTooLarge' }]);
    // 7 + 1 + 2 = 10 MB: exactly the limit is still allowed.
    expect(decision.accepted.map((accepted) => accepted.name)).toEqual(['small.png', 'exact.pdf']);
  });
});

describe('attachmentAcceptAttribute', () => {
  it('offers only what the model reads', () => {
    expect(attachmentAcceptAttribute({ images: true, pdf: true })).toBe('application/pdf,.pdf,image/jpeg,image/png,image/gif,image/webp');
    expect(attachmentAcceptAttribute({ images: false, pdf: true })).toBe('application/pdf,.pdf');
    expect(attachmentAcceptAttribute(null)).toBe('');
  });
});
