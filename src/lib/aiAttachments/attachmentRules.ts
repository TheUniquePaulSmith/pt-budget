/**
 * Decides which picked files a chat message may carry. Pure: no DOM, no
 * storage. A file is judged by its first bytes, never by its name or the type
 * the browser guessed, and against what the active model can read and the
 * limits set in the Tools tab.
 */
import { BYTES_PER_MEGABYTE, type AiAttachmentLimits } from '@/lib/aiTools/attachmentLimits';

export type AiAttachmentKind = 'image' | 'pdf';

export interface SniffedAttachmentType {
  kind: AiAttachmentKind;
  mediaType: string;
}

/** How many leading bytes `sniffAttachmentType` needs. */
export const ATTACHMENT_SNIFF_BYTES = 16;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) {
    return false;
  }
  return signature.every((value, index) => bytes[offset + index] === value);
}

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF = [0x47, 0x49, 0x46, 0x38]; // GIF8
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

/** The file type its first bytes show, or `null` for anything the chat cannot send. */
export function sniffAttachmentType(head: Uint8Array): SniffedAttachmentType | null {
  if (startsWith(head, PDF)) {
    return { kind: 'pdf', mediaType: 'application/pdf' };
  }
  if (startsWith(head, JPEG)) {
    return { kind: 'image', mediaType: 'image/jpeg' };
  }
  if (startsWith(head, PNG)) {
    return { kind: 'image', mediaType: 'image/png' };
  }
  if (startsWith(head, GIF) && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) {
    return { kind: 'image', mediaType: 'image/gif' };
  }
  if (startsWith(head, RIFF) && startsWith(head, WEBP, 8)) {
    return { kind: 'image', mediaType: 'image/webp' };
  }
  return null;
}

/** Why a file was not attached. Each code has a text under `ai:attachments.rejected.*`. */
export type AttachmentRejection =
  | 'empty'
  /** The browser could not read the file at all (set by the caller, never by `decideAttachments`). */
  | 'unreadable'
  | 'unsupportedType'
  | 'imagesNotSupported'
  | 'pdfNotSupported'
  | 'tooManyInMessage'
  | 'tooManyInConversation'
  | 'totalTooLarge';

export interface AttachmentCandidate {
  name: string;
  size: number;
  /** The file's first `ATTACHMENT_SNIFF_BYTES` bytes. */
  head: Uint8Array;
}

export interface AcceptedAttachment extends SniffedAttachmentType {
  /** Position in the list that was offered. */
  index: number;
  name: string;
  size: number;
}

export interface RejectedAttachment {
  index: number;
  name: string;
  reason: AttachmentRejection;
}

export interface AttachmentDecision {
  accepted: AcceptedAttachment[];
  rejected: RejectedAttachment[];
}

export interface AttachmentContext {
  /** What the active model reads; `null` when nothing is known (it then reads no files). */
  capabilities: { images: boolean; pdf: boolean } | null;
  limits: AiAttachmentLimits;
  /** Files already attached to the message being written. */
  draftCount: number;
  /** Files already in the conversation, the draft's included. */
  conversationCount: number;
  /** Their combined size in bytes. */
  conversationBytes: number;
}

/**
 * Takes the offered files in order and accepts each one that the model can
 * read and that still fits the limits. One file never blocks the next: a file
 * that is too large is rejected and a smaller one after it can still be taken.
 */
export function decideAttachments(candidates: readonly AttachmentCandidate[], context: AttachmentContext): AttachmentDecision {
  const accepted: AcceptedAttachment[] = [];
  const rejected: RejectedAttachment[] = [];
  const { limits } = context;
  const totalLimitBytes = limits.maxTotalMegabytes * BYTES_PER_MEGABYTE;
  let draftCount = context.draftCount;
  let conversationCount = context.conversationCount;
  let conversationBytes = context.conversationBytes;

  candidates.forEach((candidate, index) => {
    const reject = (reason: AttachmentRejection) => rejected.push({ index, name: candidate.name, reason });

    if (candidate.size <= 0) {
      reject('empty');
      return;
    }
    const type = sniffAttachmentType(candidate.head);
    if (!type) {
      reject('unsupportedType');
      return;
    }
    if (type.kind === 'image' && !context.capabilities?.images) {
      reject('imagesNotSupported');
      return;
    }
    if (type.kind === 'pdf' && !context.capabilities?.pdf) {
      reject('pdfNotSupported');
      return;
    }
    if (draftCount >= limits.maxFilesPerMessage) {
      reject('tooManyInMessage');
      return;
    }
    if (conversationCount >= limits.maxFilesPerConversation) {
      reject('tooManyInConversation');
      return;
    }
    if (conversationBytes + candidate.size > totalLimitBytes) {
      reject('totalTooLarge');
      return;
    }

    accepted.push({ index, name: candidate.name, size: candidate.size, ...type });
    draftCount += 1;
    conversationCount += 1;
    conversationBytes += candidate.size;
  });

  return { accepted, rejected };
}

/** What the file picker should offer; the real check is `sniffAttachmentType`. */
export function attachmentAcceptAttribute(capabilities: { images: boolean; pdf: boolean } | null): string {
  const types: string[] = [];
  if (capabilities?.pdf) {
    types.push('application/pdf', '.pdf');
  }
  if (capabilities?.images) {
    types.push('image/jpeg', 'image/png', 'image/gif', 'image/webp');
  }
  return types.join(',');
}
