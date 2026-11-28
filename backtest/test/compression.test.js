import { describe, test } from 'node:test';
import assert from 'node:assert';
import zlib from 'zlib';
import { GZIP_LEVEL, compressedSizes } from '../compression.js';

describe('Compression', () => {
  const markup = '<ul>' + '<li class="item"><a href="/page">Page</a></li>'.repeat(200) + '</ul>';

  test('Reports sizes as byte counts well below the raw size of repetitive markup', () => {
    const { gzip, brotli } = compressedSizes(markup);
    for (const size of [gzip, brotli]) {
      assert.ok(Number.isInteger(size) && size > 0);
      assert.ok(size < Buffer.byteLength(markup) / 10);
    }
  });

  test('Compresses the UTF-8 bytes of the text', () => {
    const text = '<p>ä\u00a0€😀</p>'.repeat(20);
    assert.strictEqual(compressedSizes(text).gzip, zlib.gzipSync(Buffer.from(text, 'utf8'), { level: GZIP_LEVEL }).length);
  });
});