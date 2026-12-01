import { describe, expect, it, vi } from 'vitest';

import { AiAttachmentStore, blobToBase64, toAttachmentRef, toMemoryBlob, type StoredAttachment } from './attachmentStore';

function attachment(id: string, text: string): StoredAttachment {
  const blob = new Blob([text], { type: 'application/pdf' });
  return { id, name: `${id}.pdf`, kind: 'pdf', mediaType: 'application/pdf', size: blob.size, blob };
}

describe('blobToBase64', () => {
  it('encodes the bytes without a data: prefix', async () => {
    expect(await blobToBase64(new Blob(['%PDF-1.7']))).toBe(btoa('%PDF-1.7'));
    expect(await blobToBase64(new Blob([]))).toBe('');
  });

  it('handles a file larger than one chunk', async () => {
    const bytes = new Uint8Array(100_000).map((_, index) => index % 251);
    const encoded = await blobToBase64(new Blob([bytes]));
    const decoded = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    expect(decoded.length).toBe(bytes.length);
    expect(decoded[99_999]).toBe(bytes[99_999]);
    expect(decoded[32_768]).toBe(bytes[32_768]);
  });
});

describe('AiAttachmentStore', () => {
  it('holds files by id and ignores a file it already has', () => {
    const store = new AiAttachmentStore();
    const first = attachment('a', 'first');

    expect(store.add(first)).toBe(true);
    expect(store.add({ ...attachment('a', 'another copy from another window') })).toBe(false);
    expect(store.get('a')).toBe(first);
    expect(store.has('a')).toBe(true);
    expect(store.size).toBe(1);
    expect(store.totalBytes()).toBe(first.size);
  });

  it('reports the files a transcript refers to but that never arrived', () => {
    const store = new AiAttachmentStore();
    store.add(attachment('a', 'x'));
    expect(store.missing(['a', 'b', 'c'])).toEqual(['b', 'c']);
  });

  it('encodes each file once, however often the conversation is sent', async () => {
    const store = new AiAttachmentStore();
    const file = attachment('a', 'receipt bytes');
    const read = vi.spyOn(file.blob, 'arrayBuffer');
    store.add(file);

    const [first, second] = await Promise.all([store.base64('a'), store.base64('a')]);
    expect(first).toBe(btoa('receipt bytes'));
    expect(second).toBe(first);
    expect(await store.base64('a')).toBe(first);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await store.base64('missing')).toBeNull();
  });

  it('prunes what the conversation no longer refers to and clears with it', async () => {
    const store = new AiAttachmentStore();
    store.add(attachment('a', '1'));
    store.add(attachment('b', '22'));
    store.add(attachment('c', '333'));
    await store.base64('b');

    expect(store.prune(['a', 'c']).sort()).toEqual(['b']);
    expect(store.list().map((item) => item.id)).toEqual(['a', 'c']);
    expect(await store.base64('b')).toBeNull();

    store.clear();
    expect(store.size).toBe(0);
    expect(store.totalBytes()).toBe(0);
  });

  it('says a file is not available when it can no longer be read, and tries again the next time', async () => {
    // A picked file points at the disk: once it is moved or changed, reading it fails.
    let readable = false;
    const blob = new Blob(['receipt'], { type: 'application/pdf' });
    const arrayBuffer = blob.arrayBuffer.bind(blob);
    blob.arrayBuffer = async () => {
      if (!readable) {
        throw new DOMException('The requested file could not be read', 'NotReadableError');
      }
      return arrayBuffer();
    };
    const store = new AiAttachmentStore();
    store.add({ id: 'a', name: 'a.pdf', kind: 'pdf', mediaType: 'application/pdf', size: blob.size, blob });

    await expect(store.base64('a')).resolves.toBeNull();
    // The failure was not kept: the same file reads fine once it can be read.
    readable = true;
    await expect(store.base64('a')).resolves.toBe(btoa('receipt'));
  });

  it('copies a picked file into memory, so the file on disk is not needed again', async () => {
    const picked = new Blob(['%PDF-1.4 receipt'], { type: '' });
    const held = await toMemoryBlob(picked, 'application/pdf');

    expect(held).not.toBe(picked);
    expect(held.type).toBe('application/pdf');
    expect(await blobToBase64(held)).toBe(btoa('%PDF-1.4 receipt'));

    const gone = new Blob(['x']);
    gone.arrayBuffer = async () => {
      throw new DOMException('The requested file could not be read', 'NotReadableError');
    };
    await expect(toMemoryBlob(gone, 'application/pdf')).rejects.toThrow('could not be read');
  });

  it('gives a message a reference without the bytes', () => {
    const ref = toAttachmentRef(attachment('a', 'bytes'));
    expect(ref).toEqual({ id: 'a', name: 'a.pdf', kind: 'pdf', mediaType: 'application/pdf', size: 5 });
    expect(ref).not.toHaveProperty('blob');
  });
});
