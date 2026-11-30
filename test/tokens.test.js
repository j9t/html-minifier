import { describe, test } from 'node:test';
import assert from 'node:assert';
import v8 from 'node:v8';
import vm from 'node:vm';
import HTMLMinifier, { countTokens } from '../src/htmlminifier.js';
import { PATTERN_PIECE, pieceEnd } from '../src/lib/tokens.js';
import { assertLinearGrowth } from './timing.js';

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg+/';

// Counts from tiktoken 0.14.0: `tiktoken.get_encoding('o200k_base').encode_ordinary(text)`
/** @type {[string, string, number][]} */
const cases = [
  ['an empty string', '', 0],
  ['a paragraph', '<p>Hello, world!</p>', 7],
  ['an indented document', '<!DOCTYPE html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8">\n    <title>Example</title>\n    <style>\n      body { margin: 0; }\n    </style>\n  </head>\n  <body>\n    <!-- Navigation -->\n    <nav class="main  nav">\n      <a href="/">Home</a> &amp; <a href="/about/">About</a>\n    </nav>\n    <script>\n      document.querySelector(\'nav\').hidden = false;\n    </script>\n  </body>\n</html>\n', 120],
  ['the same document, minified', '<!doctype html><html lang=en><meta charset=utf-8><title>Example</title><style>body{margin:0}</style><nav class="main nav"><a href=/>Home</a> &amp; <a href=/about/>About</a></nav><script>document.querySelector("nav").hidden=!1</script>', 73],
  ['special-token text, as plain text', '<script>if (a <|endoftext|> b) {}</script><|endofprompt|>', 24],
  ['contractions in any case', 'It\'s, IT\'S, we\'LL, they\'ve, I\'m, she\'d, don\'t, You\'RE, doeſ\'ſ x\'ſ', 28],
  ['numbers', '1234567 3.14159 2026-11-29 ٣٤٥ ⅫⅩ', 24],
  ['line breaks and trailing whitespace', 'a\r\nb  \r\n\r\n  c   \n\t\td e\u0085f   ', 15],
  ['invisible and special spaces', '\t\t\t\n\n\n         ​ x　y﻿z', 11],
  ['accented and typographic text', 'Größe, Übermaß, “quotes”—and ‘apostrophes’ … é ñ', 20],
  ['emoji sequences', '🙂 👩‍👩‍👧‍👦 🏳️‍🌈 👍🏽 #️⃣', 24],
  ['CJK text', '日本語のテキストと中文文本。한국어 텍스트입니다.', 17],
  ['right-to-left and Indic text', 'مرحبا بالعالم שלום עולם नमस्ते दुनिया', 10],
  ['a lone surrogate, as U+FFFD', 'a\ud800b\udc00c', 5],
  ['a long run of one letter', 'a'.repeat(5000), 625],
  ['a long run of one CJK character', '語'.repeat(3000), 3000],
  ['a long data URI', `<img src="data:image/png;base64,${pixel.repeat(300)}">`, 15909]
];

describe('Tokens', () => {
  describe('`pieceEnd`', () => {
    const rePieces = new RegExp(PATTERN_PIECE, 'gu');
    /** @param {string} text */
    const split = (text) => {
      const pieces = [];
      for (let i = 0; i < text.length;) {
        const start = i;
        i = pieceEnd(text, start);
        pieces.push(text.slice(start, i));
      }
      return pieces;
    };

    test('Splits text as tiktoken’s pattern does', () => {
      for (const [, text] of cases) {
        assert.deepStrictEqual(split(text), text.match(rePieces) ?? []);
      }
    });

    test('Splits random text from characters the pattern tells apart as the pattern does', () => {
      // ASCII of each class, contraction letters, and the non-ASCII characters that join them
      const chars = ['a', 'z', 'A', 'Z', 's', 'S', 't', 'r', 'E', 'v', 'l', 'L', 'd', 'M', '\'', '0', '9', ' ', '\t', '\v', '\r', '\n', '<', '/', '>', '=', '"', '.', '\x00', '\x7f', 'é', 'ſ', '\u0301', '\u00a0', '\u0085', '\u2028', '語', '٣', '😀', '\ud800'];
      // A fixed seed, so that a failure can be reproduced
      let seed = 1;
      const random = (/** @type {number} */ max) => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return (seed >>> 16) % max;
      };
      for (let i = 0; i < 100_000; i++) {
        let text = '';
        for (let length = random(24); length > 0; length--) text += chars[random(chars.length)];
        assert.deepStrictEqual(split(text), text.match(rePieces) ?? [], JSON.stringify(text));
      }
    });
  });

  describe('`countTokens`', () => {
    for (const [label, text, expected] of cases) {
      test(`Counts ${label} as tiktoken does`, async () => {
        assert.strictEqual(await countTokens(text), expected);
      });
    }

    test('Counts concurrent calls before the vocabulary has loaded', async () => {
      const counts = await Promise.all(cases.map(([, text]) => countTokens(text)));
      assert.deepStrictEqual(counts, cases.map(([, , expected]) => expected));
    });

    test('Is available on the default export, too', () => {
      assert.strictEqual(HTMLMinifier.countTokens, countTokens);
    });

    test('Grows linearly with a long run of one letter', async () => {
      await assertLinearGrowth(count => countTokens('a'.repeat(count)), 100_000, 'Counting a letter run');
    });

    test('Grows linearly with a long data URI', async () => {
      await assertLinearGrowth(count => countTokens(pixel.repeat(count)), 4_000, 'Counting a data URI');
    });

    test('Grows linearly with a long run of CJK text', async () => {
      await assertLinearGrowth(count => countTokens('日本語の'.repeat(count)), 25_000, 'Counting CJK text');
    });

    test('Keeps none of the texts counted for the pieces it caches', async () => {
      v8.setFlagsFromString('--expose-gc');
      const gc = vm.runInNewContext('gc');
      const heapUsed = () => (gc(), process.memoryUsage().heapUsed);
      await countTokens('é');
      const before = heapUsed();
      // Each text carries a piece of its own, non-ASCII, so as not to be looked up as is
      for (let i = 0; i < 20; i++) {
        await countTokens(` é${String.fromCharCode(0x61 + i).repeat(20)}${' b'.repeat(2_000_000)}`);
      }
      const retained = heapUsed() - before;
      assert.ok(retained < 20e6, `Kept ${Math.round(retained / 1e6)} MB after counting 20 texts of 4 MB`);
    });
  });
});