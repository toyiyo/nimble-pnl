import { describe, it, expect, vi, afterEach } from 'vitest';

import { exportToCSV } from '@/utils/csvExport';

/** Capture the downloaded blob and file name. Stub the URL API and the anchor click. */
function stubDownload() {
  let blob: Blob | undefined;
  let download = '';
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
    blob = b as Blob;
    return 'blob:mock';
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    download = this.download;
  });
  return { getBlob: () => blob, getDownload: () => download, revoke };
}

/** Read the blob as text. Keep the BOM, so that the test can check it. */
async function readBlobText(blob: Blob | undefined): Promise<string> {
  if (!blob) throw new Error('no blob was downloaded');
  const buffer = await blob.arrayBuffer();
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('exportToCSV', () => {
  it('writes the columns in header order and fills a missing value with an empty string', async () => {
    const dl = stubDownload();

    exportToCSV({
      data: [
        { qty: 2, name: 'Salt', extra: 'dropped' },
        { name: 'Pepper' },
      ],
      filename: 'items.csv',
      headers: ['name', 'qty'],
    });

    const text = await readBlobText(dl.getBlob());
    expect(text).toBe('\uFEFFname,qty\r\nSalt,2\r\nPepper,');
    expect(dl.getDownload()).toBe('items.csv');
    expect(dl.revoke).toHaveBeenCalledWith('blob:mock');
  });

  it('writes null as an empty cell and keeps 0 and a negative number as text', async () => {
    const dl = stubDownload();

    exportToCSV({
      data: [{ name: null, qty: 0, delta: -3.5 }],
      filename: 'falsy.csv',
      headers: ['name', 'qty', 'delta'],
    });

    // The code fills a cell with `??`. A change to `||` makes the 0 cell empty.
    expect(await readBlobText(dl.getBlob())).toBe('﻿name,qty,delta\r\n,0,-3.5');
  });

  it('writes the header row when the data is empty', async () => {
    const dl = stubDownload();

    exportToCSV({ data: [], filename: 'empty.csv', headers: ['name', 'qty'] });

    // Papa.unparse ends a header-only file with a line break.
    expect(await readBlobText(dl.getBlob())).toBe('\uFEFFname,qty\r\n');
  });

  it('uses the object keys as columns when no headers are given', async () => {
    const dl = stubDownload();

    exportToCSV({
      data: [{ item: 'Flour, bread', cost: 12.5 }],
      filename: 'no-headers.csv',
    });

    const text = await readBlobText(dl.getBlob());
    expect(text).toBe('\uFEFFitem,cost\r\n"Flour, bread",12.5');
    expect(dl.getDownload()).toBe('no-headers.csv');
  });

  it('does not leave the download link in the document', () => {
    const dl = stubDownload();

    exportToCSV({ data: [{ a: 1 }], filename: 'a.csv' });

    expect(dl.getDownload()).toBe('a.csv');
    expect(document.querySelector('a[download="a.csv"]')).toBeNull();
  });
});
