// Token counting as OpenAI’s `o200k_base` encoding (GPT-4o and later) splits text,
// matching tiktoken’s `encode_ordinary`; text that reads as a special token counts as plain text

/*
 * The splitting pattern below comes from tiktoken (https://github.com/openai/tiktoken):
 *
 * MIT License
 *
 * Copyright (c) 2022 OpenAI, Shantanu Jain
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import vocabulary from './tokens-o200k-base.js';

// tiktoken’s pattern (see the license above), with `\s` as `\p{White_Space}` (as tiktoken’s
// regex engine reads it) and its case-insensitive contractions spelled out (“ſ” folding to “s”)
const LETTERS_UPPER = String.raw`\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}`;
const LETTERS_LOWER = String.raw`\p{Ll}\p{Lm}\p{Lo}\p{M}`;
const CONTRACTION = String.raw`(?:'(?:[sSſ]|[tT]|[rR][eE]|[vV][eE]|[mM]|[lL][lL]|[dD]))?`;
const PATTERN_PIECE = [
  String.raw`[^\r\n\p{L}\p{N}]?[${LETTERS_UPPER}]*[${LETTERS_LOWER}]+${CONTRACTION}`,
  String.raw`[^\r\n\p{L}\p{N}]?[${LETTERS_UPPER}]+[${LETTERS_LOWER}]*${CONTRACTION}`,
  String.raw`\p{N}{1,3}`,
  String.raw` ?[^\p{White_Space}\p{L}\p{N}]+[\r\n/]*`,
  String.raw`\p{White_Space}*[\r\n]+`,
  String.raw`\p{White_Space}+(?!\P{White_Space})`,
  String.raw`\p{White_Space}+`
].join('|');

// Compiled on first use, which takes milliseconds that importing HM shouldn’t
/** @type {RegExp | undefined} */
let rePiece;

// Classes of ASCII characters, by which `pieceEnd` follows the pattern without running it
const UPPER = 1;
const LOWER = 2;
const DIGIT = 3;
const SPACE = 4;
const BREAK = 5;
const OTHER = 6;
const FOREIGN = 7;
const END = 8;
const CLASSES_ASCII = Uint8Array.from({ length: 128 }, (_, code) => {
  if (code >= 0x41 && code <= 0x5a) return UPPER;
  if (code >= 0x61 && code <= 0x7a) return LOWER;
  if (code >= 0x30 && code <= 0x39) return DIGIT;
  if (code === 0x0a || code === 0x0d) return BREAK;
  if ((code >= 0x09 && code <= 0x0c) || code === 0x20) return SPACE;
  return OTHER;
});

// Pieces from this many bytes merge through a heap, as rescanning all pairs grows quadratically
const LENGTH_HEAP_MIN = 128;

// Text repeats pieces (tags, attributes, words), so their counts are kept, up to this many
// and this long, as longer pieces rarely repeat and would hold on to memory
const PIECES_CACHED_MAX = 200_000;
const LENGTH_CACHED_MAX = 64;

const encoder = new TextEncoder();

// Counts by piece, in an open-addressing table looked up by where a piece is in the text, as
// slicing each piece to look it up costs more than counting it; set up with the vocabulary
const TABLE_SIZE = 2 ** 19;
/** @type {(string | undefined)[]} */
let tablePieces = [];
let tableCounts = new Int32Array(0);
let tableFilled = 0;

/** @type {Map<string, number> | undefined} */
let ranksByToken;

/**
 * Ranks by token, the token’s bytes as a string of one character per byte
 * @returns {Map<string, number>}
 */
function getRanks() {
  if (ranksByToken) return ranksByToken;
  const bytes = atob(vocabulary);
  ranksByToken = new Map();
  for (let i = 0, rank = 0; i < bytes.length; rank++) {
    const length = bytes.charCodeAt(i);
    ranksByToken.set(bytes.slice(i + 1, i + 1 + length), rank);
    i += 1 + length;
  }
  tablePieces = new Array(TABLE_SIZE);
  tableCounts = new Int32Array(TABLE_SIZE);
  return ranksByToken;
}

/**
 * @param {string} text
 * @param {number} i
 */
function classAt(text, i) {
  const code = text.charCodeAt(i);
  return code < 128 ? /** @type {number} */ (CLASSES_ASCII[code]) : code > 127 ? FOREIGN : END;
}

/**
 * Where a run of letters from `i` ends, with a contraction, or -1 where non-ASCII text decides
 * @param {string} text
 * @param {number} i
 */
function lettersEnd(text, i) {
  let j = i;
  let code = text.charCodeAt(j);
  while (code >= 0x41 && code <= 0x5a) code = text.charCodeAt(++j);
  while (code >= 0x61 && code <= 0x7a) code = text.charCodeAt(++j);
  const cls = classAt(text, j);
  if (cls === FOREIGN) return -1;
  if (cls !== OTHER || text.charCodeAt(j) !== 0x27) return j;

  // `| 0x20` lowercases ASCII letters and maps no other character to one
  const first = text.charCodeAt(j + 1);
  if (first > 0x7f) return -1;
  const lower = first | 0x20;
  if (lower === 0x73 || lower === 0x74 || lower === 0x6d || lower === 0x64) return j + 2;
  const second = text.charCodeAt(j + 2) | 0x20;
  if ((lower === 0x72 || lower === 0x76) && second === 0x65) return j + 3;
  if (lower === 0x6c && second === 0x6c) return j + 3;
  return j;
}

/**
 * Where the piece from `i` ends, following the pattern for ASCII text and running it where
 * non-ASCII text could decide, as HTML is mostly ASCII and the pattern slower to run
 * @param {string} text
 * @param {number} i
 */
function pieceEnd(text, i) {
  const end = pieceEndASCII(text, i);
  if (end >= 0) return end;
  rePiece ??= new RegExp(PATTERN_PIECE, 'uy');
  rePiece.lastIndex = i;
  rePiece.test(text);
  return rePiece.lastIndex;
}

/**
 * @param {string} text
 * @param {number} i
 */
function pieceEndASCII(text, i) {
  const cls = classAt(text, i);
  if (cls === UPPER || cls === LOWER) return lettersEnd(text, i);
  if (cls === FOREIGN) return -1;
  if (cls === DIGIT) {
    let j = i + 1;
    for (; j < i + 3; j++) {
      const next = classAt(text, j);
      if (next === FOREIGN) return -1;
      if (next !== DIGIT) break;
    }
    return j;
  }

  // Letters may follow one character other than a line break
  const next = classAt(text, i + 1);
  if (cls !== BREAK) {
    if (next === UPPER || next === LOWER) return lettersEnd(text, i + 1);
    if (next === FOREIGN) return -1;
  }

  // Punctuation, after an optional space, and the line breaks after it
  if (cls === OTHER || (next === OTHER && text.charCodeAt(i) === 0x20)) {
    let j = i + 1;
    let code = text.charCodeAt(j);
    while (code < 0x80 && CLASSES_ASCII[code] === OTHER) code = text.charCodeAt(++j);
    if (code > 0x7f) return -1;
    while (code === 0x0a || code === 0x0d || code === 0x2f) code = text.charCodeAt(++j);
    return j;
  }

  // Whitespace up to its last line break, else all of it but a last character that precedes
  // other text
  let j = i;
  let breakLast = -1;
  for (let code = text.charCodeAt(j); ; code = text.charCodeAt(++j)) {
    if (code === 0x0a || code === 0x0d) breakLast = j;
    else if (code > 0x7f) return -1;
    else if (code !== 0x20 && !(code >= 0x09 && code <= 0x0c)) break;
  }
  if (breakLast >= 0) return breakLast + 1;
  return j < text.length && j - i > 1 ? j - 1 : j;
}

/**
 * A piece’s UTF-8 bytes as a string of one character per byte, lone surrogates as U+FFFD
 * @param {string} piece
 */
function toBytes(piece) {
  for (let i = 0; i < piece.length; i++) {
    if (piece.charCodeAt(i) > 0x7f) {
      const bytes = encoder.encode(piece);
      let str = '';
      // In chunks, as spreading a long piece would exceed the argument limit
      for (let j = 0; j < bytes.length; j += 8192) {
        str += String.fromCharCode(...bytes.subarray(j, j + 8192));
      }
      return str;
    }
  }
  return piece;
}

/**
 * Tokens of a piece that is no token itself, merging the pair of lowest rank (the first, of
 * equal ones) until no pair is a token, as tiktoken does
 * @param {string} bytes
 * @param {Map<string, number>} ranks
 */
function mergeShort(bytes, ranks) {
  // Where each part starts, and the end; the rank of each part merged with the next
  const starts = Array.from({ length: bytes.length + 1 }, (_, i) => i);
  const pairRanks = Array.from({ length: bytes.length - 1 }, (_, i) => ranks.get(bytes.slice(i, i + 2)) ?? Infinity);
  const rankAt = (/** @type {number} */ i) => i + 2 < starts.length
    ? ranks.get(bytes.slice(/** @type {number} */ (starts[i]), starts[i + 2])) ?? Infinity
    : Infinity;

  for (;;) {
    let min = Infinity;
    let at = -1;
    for (let i = 0; i < pairRanks.length; i++) {
      const rank = /** @type {number} */ (pairRanks[i]);
      if (rank < min) {
        min = rank;
        at = i;
      }
    }
    if (at < 0) return starts.length - 1;

    starts.splice(at + 1, 1);
    pairRanks.splice(at, 1);
    if (at > 0) pairRanks[at - 1] = rankAt(at - 1);
    if (at < pairRanks.length) pairRanks[at] = rankAt(at);
  }
}

/**
 * Tokens of a piece as `mergeShort` counts them, with parts in a linked list and pairs in a
 * heap ordered by rank, then position
 * @param {string} bytes
 * @param {Map<string, number>} ranks
 */
function mergeLong(bytes, ranks) {
  const n = bytes.length;
  // Parts by the byte they start at; `next[i]` is `n` for the last part
  const next = new Int32Array(n);
  const prev = new Int32Array(n);
  const pairRanks = new Float64Array(n);
  /** @type {number[]} */
  const heap = [];
  // A rank of up to 2^20 and a position of up to 2^32 make one key that sorts by both
  const KEY_RANK = 2 ** 32;

  const push = (/** @type {number} */ key) => {
    let i = heap.push(key) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (/** @type {number} */ (heap[parent]) <= key) break;
      heap[i] = /** @type {number} */ (heap[parent]);
      i = parent;
    }
    heap[i] = key;
  };

  const pop = () => {
    const top = /** @type {number} */ (heap[0]);
    const last = /** @type {number} */ (heap.pop());
    if (heap.length) {
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        if (left >= heap.length) break;
        const right = left + 1;
        const child = right < heap.length && /** @type {number} */ (heap[right]) < /** @type {number} */ (heap[left]) ? right : left;
        if (/** @type {number} */ (heap[child]) >= last) break;
        heap[i] = /** @type {number} */ (heap[child]);
        i = child;
      }
      heap[i] = last;
    }
    return top;
  };

  // Ranks the pair the part at `i` starts, and queues it if it is a token
  const rankPair = (/** @type {number} */ i) => {
    const end = next[i] === n ? n : /** @type {number} */ (next[/** @type {number} */ (next[i])]);
    const rank = next[i] === n ? undefined : ranks.get(bytes.slice(i, end));
    pairRanks[i] = rank ?? Infinity;
    if (rank !== undefined) push(rank * KEY_RANK + i);
  };

  for (let i = 0; i < n; i++) {
    next[i] = i + 1;
    prev[i] = i - 1;
  }
  for (let i = 0; i < n - 1; i++) rankPair(i);

  let parts = n;
  while (heap.length) {
    const key = pop();
    const i = key % KEY_RANK;
    // Entries of pairs that have since merged or changed are left in the heap and skipped
    if (pairRanks[i] !== (key - i) / KEY_RANK) continue;

    const merged = /** @type {number} */ (next[i]);
    next[i] = /** @type {number} */ (next[merged]);
    if (next[i] < n) prev[/** @type {number} */ (next[i])] = i;
    pairRanks[merged] = Infinity;
    parts--;

    rankPair(i);
    const before = /** @type {number} */ (prev[i]);
    if (before >= 0) rankPair(before);
  }
  return parts;
}

/**
 * @param {string} text
 * @returns {number}
 */
function countTokens(text) {
  const ranks = getRanks();
  const pieces = tablePieces;
  const counts = tableCounts;
  let count = 0;
  for (let i = 0; i < text.length;) {
    const start = i;
    const end = pieceEnd(text, start);
    i = end;
    // Each byte is a token
    if (end - start === 1 && text.charCodeAt(start) < 0x80) {
      count++;
      continue;
    }
    // FNV-1a
    let hash = 0x811c9dc5;
    for (let j = start; j < end; j++) hash = Math.imul(hash ^ text.charCodeAt(j), 0x01000193);
    let slot = hash & (TABLE_SIZE - 1);
    let pieceCount = -1;
    for (let cached; (cached = pieces[slot]) !== undefined; slot = (slot + 1) & (TABLE_SIZE - 1)) {
      if (cached.length === end - start && text.startsWith(cached, start)) {
        pieceCount = /** @type {number} */ (counts[slot]);
        break;
      }
    }
    if (pieceCount < 0) {
      const piece = text.slice(start, end);
      const bytes = toBytes(piece);
      pieceCount = ranks.has(bytes) ? 1
        : bytes.length < LENGTH_HEAP_MIN ? mergeShort(bytes, ranks)
        : mergeLong(bytes, ranks);
      if (piece.length > LENGTH_CACHED_MAX) {
        count += pieceCount;
        continue;
      }
      if (tableFilled >= PIECES_CACHED_MAX) {
        pieces.fill(undefined);
        tableFilled = 0;
        slot = hash & (TABLE_SIZE - 1);
      }
      // Copied (by code unit, lone surrogates included), as a slice would keep the whole text
      pieces[slot] = piece.split('').join('');
      counts[slot] = pieceCount;
      tableFilled++;
    }
    count += pieceCount;
  }
  return count;
}

export { PATTERN_PIECE, countTokens, pieceEnd };