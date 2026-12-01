/**
 * The bytes of the files attached to the current chat. They live here, in
 * memory, and not in the transcript: the transcript is copied on every
 * streamed token (state updates, the pop-out window's mirror), and it carries
 * only a reference to each file. Nothing here touches the database: attached
 * files are never stored.
 */
import type { AiAttachmentKind } from './attachmentRules';

/** What a chat message keeps about one of its files. */
export interface AiChatAttachmentRef {
  id: string;
  name: string;
  kind: AiAttachmentKind;
  mediaType: string;
  size: number;
}

export interface StoredAttachment extends AiChatAttachmentRef {
  blob: Blob;
}

const BASE64_CHUNK_BYTES = 0x8000;

/** A blob's bytes. `FileReader` covers environments whose Blob has no `arrayBuffer()`. */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * A copy of a picked file that lives in memory. A `File` from a picker or a
 * drop only points at the file on disk: once that file is moved, changed or
 * deleted it can no longer be read, and the conversation sends its files
 * again with every request.
 */
export async function toMemoryBlob(file: Blob, mediaType: string): Promise<Blob> {
  return new Blob([(await readBlobBytes(file)) as BlobPart], { type: mediaType });
}

/** Base64 of a blob's bytes, without a `data:` prefix. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = await readBlobBytes(blob);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES));
  }
  return btoa(binary);
}

export function createAttachmentId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `file-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function toAttachmentRef(attachment: AiChatAttachmentRef): AiChatAttachmentRef {
  return { id: attachment.id, name: attachment.name, kind: attachment.kind, mediaType: attachment.mediaType, size: attachment.size };
}

export class AiAttachmentStore {
  private readonly items = new Map<string, StoredAttachment>();
  /** Encoded once per file: every request of the conversation sends the file again. */
  private readonly encoded = new Map<string, Promise<string>>();

  /** Adds a file; one that is already held (same id) is left as it is. Returns true when it was new. */
  add(attachment: StoredAttachment): boolean {
    if (this.items.has(attachment.id)) {
      return false;
    }
    this.items.set(attachment.id, attachment);
    return true;
  }

  get(id: string): StoredAttachment | undefined {
    return this.items.get(id);
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  list(): StoredAttachment[] {
    return Array.from(this.items.values());
  }

  get size(): number {
    return this.items.size;
  }

  totalBytes(): number {
    let total = 0;
    for (const item of this.items.values()) {
      total += item.size;
    }
    return total;
  }

  /** The ids among `ids` that are not held (a file from another window that never arrived). */
  missing(ids: Iterable<string>): string[] {
    return Array.from(ids).filter((id) => !this.items.has(id));
  }

  /** The file's bytes as base64, or `null` when the file is not held or can no longer be read. */
  async base64(id: string): Promise<string | null> {
    const item = this.items.get(id);
    if (!item) {
      return null;
    }
    let encoded = this.encoded.get(id);
    if (!encoded) {
      encoded = blobToBase64(item.blob);
      this.encoded.set(id, encoded);
    }
    try {
      return await encoded;
    } catch {
      // A failed read is not kept: the next request tries again, and this one
      // says the file is not available instead of failing the whole message.
      if (this.encoded.get(id) === encoded) {
        this.encoded.delete(id);
      }
      return null;
    }
  }

  /** Drops every file that is not in `keep`; returns the ids that were dropped. */
  prune(keep: Iterable<string>): string[] {
    const kept = new Set(keep);
    const removed: string[] = [];
    for (const id of Array.from(this.items.keys())) {
      if (!kept.has(id)) {
        this.items.delete(id);
        this.encoded.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  clear(): void {
    this.items.clear();
    this.encoded.clear();
  }
}
