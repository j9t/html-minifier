/**
 * General utility functions
 */

import { quirksPublicIdPrefixes, quirksPublicIdPrefixesNoSystemId, quirksPublicIds, quirksSystemIds, RE_DOCTYPE, RE_XML_ESCAPE_ATTR, RE_XML_ESCAPE_TEXT } from './constants.js';

// Functions and other non-plain objects have no structure to compare (closures with the
// same source can behave differently), so they are told apart by identity
/** @type {WeakMap<object, number>} */
const objectIds = new WeakMap();
let objectIdLast = 0;

/** @param {object} obj */
function objectId(obj) {
  let id = objectIds.get(obj);
  if (id === undefined) {
    id = ++objectIdLast;
    objectIds.set(obj, id);
  }
  return id;
}

/**
 * Stringify with sorted keys, for cache keys—values that can behave differently must not
 * stringify alike, so unquoted markers stand in for what JSON cannot express
 * @param {unknown} obj
 * @returns {string}
 */
function stableStringify(obj) {
  if (typeof obj === 'function') return 'function#' + objectId(obj);
  if (obj == null || typeof obj !== 'object') return JSON.stringify(obj);
  if (obj instanceof RegExp) return String(obj);
  if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) return 'object#' + objectId(obj);
  const keys = Object.keys(obj).sort();
  let out = '{';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] ?? '';
    out += JSON.stringify(k) + ':' + stableStringify(/** @type {Record<string, unknown>} */ (obj)[k]) + (i < keys.length - 1 ? ',' : '');
  }
  return out + '}';
}

/**
 * A stack of open elements that can close one below the top without searching
 * or moving the others: Such an entry stays in place until those above it
 * are closed, so the last is always open
 * @template {{tag: string, closed?: boolean, indexed?: boolean}} T
 */
class OpenElementStack {
  constructor() {
    /** @type {T[]} */
    this.entries = [];
    // The entries by tag name, as far as a search below the top needed them
    /** @type {Map<string, T[]>} */
    this.entriesByTag = new Map();
  }

  // Zero only without open elements (not their count, as closed ones may be among them)
  get length() {
    return this.entries.length;
  }

  get top() {
    return this.entries.length ? this.entries[this.entries.length - 1] : undefined;
  }

  /** @param {T} entry */
  push(entry) {
    this.entries.push(entry);
  }

  /**
   * Close the innermost open element of a name
   * @param {string} tag
   * @param {boolean} belowTop - Whether it may have others open inside it
   * @returns {T | undefined} The element, if there was one
   */
  close(tag, belowTop) {
    const { entries, top } = this;
    if (top?.tag !== tag) {
      const entry = belowTop ? this.findBelowTop(tag) : undefined;
      if (entry) entry.closed = true;
      return entry;
    }
    top.closed = true;
    do {
      entries.pop();
    } while (entries.length && entries[entries.length - 1]?.closed);
    return top;
  }

  /** @param {string} tag */
  findBelowTop(tag) {
    const { entries, entriesByTag } = this;
    let i = entries.length;
    while (i && !entries[i - 1]?.indexed) {
      i--;
    }
    for (; i < entries.length; i++) {
      const entry = /** @type {T} */ (entries[i]);
      entry.indexed = true;
      const named = entriesByTag.get(entry.tag);
      if (named) {
        named.push(entry);
      } else {
        entriesByTag.set(entry.tag, [entry]);
      }
    }
    const named = entriesByTag.get(tag);
    while (named?.length && named[named.length - 1]?.closed) {
      named.pop();
    }
    return named?.[named.length - 1];
  }
}

// Characters that the keys and values of a cache may hold in total (one or two bytes each)
const MAX_CACHE_LENGTH = 32 * 1024 * 1024;

const lengthOfEntry = (/** @type {string} */ key, /** @type {unknown} */ value) => {
  if (typeof value === 'string') return key.length + value.length;
  // Minified CSS comes with warnings
  const { css = '', warnings = [] } = /** @type {{css?: string, warnings?: string[]}} */ (value);
  return warnings.reduce((length, warning) => length + warning.length, key.length + css.length);
};

// LRU cache for strings and promises

class LRU {
  constructor(limit = 200, limitLength = MAX_CACHE_LENGTH) {
    this.limit = limit;
    this.limitLength = limitLength;
    this.length = 0;
    this.gets = 0;
    this.hits = 0;
    /** @type {Map<string, unknown>} */
    this.map = new Map();
  }
  /** @param {string} key */
  get(key) {
    this.gets++;
    // Entries are never `undefined`, so one lookup suffices
    const v = this.map.get(key);
    if (v !== undefined) {
      this.hits++;
      this.map.delete(key);
      this.map.set(key, v);
      return v;
    }
    return undefined;
  }
  /**
   * @param {string} key
   * @param {unknown} value
   */
  set(key, value) {
    this.delete(key);
    this.map.set(key, value);
    this.length += lengthOfEntry(key, value);
    for (const first of this.map.keys()) {
      if (this.map.size <= this.limit && this.length <= this.limitLength) break;
      this.delete(first);
    }
  }
  /** @param {string} key */
  delete(key) {
    const value = this.map.get(key);
    if (value === undefined) return;
    this.length -= lengthOfEntry(key, value);
    this.map.delete(key);
  }
  /** @returns {{ gets: number, hits: number, size: number, limit: number }} */
  stats() {
    return { gets: this.gets, hits: this.hits, size: this.map.size, limit: this.limit };
  }
}

// Content longer than this (in UTF-16 code units, roughly bytes for typical CSS/JS/SVG) is
// minified normally but never stored in a minification cache, as it would displace many others
const MAX_CACHE_ENTRY_SIZE = 1024 * 1024; // 1 MB

/**
 * Create a random ID that a value doesn’t hold, always of the same characters, as Terser picks
 * names by how often characters occur
 * @param {string} value
 */
function uniqueId(value) {
  let id;
  do {
    const chars = [...'0123456789abcdef0123456789abcdef'];
    const randoms = crypto.getRandomValues(new Uint32Array(chars.length));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = /** @type {number} */ (randoms[i]) % (i + 1);
      [chars[i], chars[j]] = [/** @type {string} */ (chars[j]), /** @type {string} */ (chars[i])];
    }
    id = 'u' + chars.join('');
  } while (value.includes(id));
  return id;
}

/** @type {Record<string, string>} */
const xmlEscapes = { '&': '&amp;', '<': '&lt;', ']]>': ']]&gt;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' };

/** @param {string} match */
function escapeXMLMatch(match) {
  return xmlEscapes[match] ?? match;
}

/**
 * Write decoded text or an attribute value for an XML parser to read it the same
 * @param {string} value - Text or attribute value, decoded
 * @param {boolean} [attribute] - Whether the value is an attribute value
 * @returns {string}
 */
function escapeXML(value, attribute = false) {
  return value.replace(attribute ? RE_XML_ESCAPE_ATTR : RE_XML_ESCAPE_TEXT, escapeXMLMatch);
}

/**
 * Script and style text as browsers read it, for code minifiers
 * @param {string} text
 */
function replaceNUL(text) {
  return text.indexOf('\0') === -1 ? text : text.replace(/\0/g, '\uFFFD');
}

/**
 * Read text in foreign content as HTML does: CDATA sections hold text as written,
 * while what surrounds them reads character references
 * @param {string} text
 * @param {(text: string) => string} decode - `decodeHTML`
 * @returns {string}
 */
function decodeForeignText(text, decode) {
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf('<![CDATA[', pos);
    if (start === -1) return out + decode(text.slice(pos));
    out += decode(text.slice(pos, start));
    // An unclosed section runs to the end
    const end = text.indexOf(']]>', start + 9);
    if (end === -1) return out + text.slice(start + 9);
    out += text.slice(start + 9, end);
    pos = end + 3;
  }
  return out;
}

/** @param {string} value */
function identity(value) {
  return value;
}

/**
 * @param {unknown} value
 * @returns {value is PromiseLike<any>}
 */
function isThenable(value) {
  return value != null && typeof value === 'object' && typeof /** @type {any} */ (value).then === 'function';
}

const RE_NON_ASCII = /[^\0-\x7F]/;

// Only ASCII letters, as in HTML names: Unicode has the Kelvin sign (U+212A) become a `k`
/** @param {string} value */
function lowercase(value) {
  return RE_NON_ASCII.test(value) ? value.replace(/[A-Z]+/g, letters => letters.toLowerCase()) : value.toLowerCase();
}

// Option name to CLI flag name (names are ASCII, so no Unicode handling is needed)
/** @param {string} value */
function paramCase(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/**
 * Asynchronously replace matches in a string.
 * @param {string} str - Input string
 * @param {RegExp} regex - Regular expression with global flag
 * @param {Function} asyncFn - Async function to process each match
 * @returns {Promise<string>} Processed string
 */
async function replaceAsync(str, regex, asyncFn) {
  /** @type {Promise<string>[]} */
  const promises = [];

  str.replace(regex, /** @returns {string} */ (match, ...args) => {
    const promise = asyncFn(match, ...args);
    promises.push(promise);
    return match;
  });

  const data = await Promise.all(promises);
  let next = 0;
  return str.replace(regex, () => data[next++] ?? '');
}

// String patterns to RegExp conversion (for JSON config support)

/** @param {string | RegExp} value */
function parseRegExp(value) {
  if (typeof value === 'string') {
    if (!value) return undefined; // Empty string = not configured
    const match = value.match(/^\/(.+)\/([dgimsuvy]*)$/);
    if (match) {
      return new RegExp(match[1] ?? '', match[2] ?? '');
    }
    return new RegExp(value);
  }
  return value;
}

// Regex source reading, shared by the analysis and the rewriting below

const RE_ASCII_LETTER = /^[a-zA-Z]$/;
const RE_HEX_PAIR = /^[0-9a-fA-F]{2}$/;
const RE_HEX_QUAD = /^[0-9a-fA-F]{4}$/;

/**
 * @param {string} source @param {number} index - Index of the opening `[`
 * @param {boolean} [nested] - Whether the pattern carries `v`, where a class nests
 *   inside a class and the first `]` need not be the one that closes it
 * @returns {number} Index just past the closing `]`
 */
function skipCharacterClass(source, index, nested = false) {
  let i = index + 1;
  let open = 1;
  while (i < source.length && open > 0) {
    const char = source[i];
    if (char === '\\') i += tokenLength(source, i);
    else {
      if (nested && char === '[') open++;
      else if (char === ']') open--;
      i++;
    }
  }
  return i;
}

/**
 * Length of the token at `index`, so that a multi-character escape is read whole
 * rather than leaving its tail to be mistaken for literals.
 * @param {string} source @param {number} index
 */
function tokenLength(source, index) {
  if (source[index] !== '\\') return 1;
  const next = source[index + 1];
  if (next === 'x' && RE_HEX_PAIR.test(source.slice(index + 2, index + 4))) return 4;
  if (next === 'u') {
    if (source[index + 2] === '{') {
      const close = source.indexOf('}', index + 3);
      if (close !== -1) return close - index + 1;
    }
    if (RE_HEX_QUAD.test(source.slice(index + 2, index + 6))) return 6;
  }
  if (next === 'c' && RE_ASCII_LETTER.test(source[index + 2] ?? '')) return 3;
  // A `v` class holds string literals, which fold as strings or not at all
  if (next === 'q' && source[index + 2] === '{') {
    const close = source.indexOf('}', index + 3);
    if (close !== -1) return close - index + 1;
  }
  // A property name or a group name is syntax, not text to fold
  if ((next === 'p' || next === 'P') && source[index + 2] === '{') {
    const close = source.indexOf('}', index + 3);
    if (close !== -1) return close - index + 1;
  }
  if (next === 'k' && source[index + 2] === '<') {
    const close = source.indexOf('>', index + 3);
    if (close !== -1) return close - index + 1;
  }
  return 2;
}

// ReDoS risk detection for user-supplied patterns

// Quantifier following an atom, with its optional lazy `?`; the captures hold
// the bounds of a `{n,m}` form, the upper one empty when the form is `{n,}`
const RE_QUANTIFIER = /(?:[*+?]|\{(\d+)(?:,(\d*))?\})\??/y;

// Bounds for the walk below: Patterns beyond either are judged risky unread,
// which keeps a pathological source from nesting the analysis into a stack
// overflow or making it rescan its groups once per level
const MAX_PATTERN_LENGTH = 10000;
const MAX_PATTERN_DEPTH = 50;

// A group that only wraps its body backtracks the way that body does, so
// `(?:a)` and `a` count as the same atom; lookarounds are left alone
const RE_TRANSPARENT_GROUP = /^\((?:\?:|\?<[^>=!][^>]*>)?([\s\S]*)\)$/;

// A quantifier of exactly one repetition, which is notation rather than shape
const RE_EXACT_ONE = /\{1(?:,1)?\}\??$/;

// An atom that matches without consuming, so what precedes it stays adjacent to
// what follows; a group that can match empty is left out, being rare enough that
// missing it costs less than reading every body for it
const RE_ZERO_WIDTH = /^(?:[$^]|\\[bB]|\((?:\?[=!]|\?<[=!]))/;

// How many repeats an atom may still be adjacent to across atoms matching empty;
// comparing against every one of them is what the bound keeps from turning
// quadratic on a pattern that is nothing but repeats
const MAX_REACHABLE = 50;

/** @param {string} atom - Atom as it reads in the source */
function unwrapAtom(atom) {
  let inner = atom;
  for (let level = 0; level < MAX_PATTERN_DEPTH; level++) {
    const next = inner.replace(RE_EXACT_ONE, '').replace(RE_TRANSPARENT_GROUP, '$1');
    if (next === inner) break;
    inner = next;
  }
  return inner;
}

// Two atoms that repeat unboundedly side by side split a run between them in as
// many ways as the run is long, whenever both can consume the same character.
// Comparing what they match, rather than how they are spelled, is what catches
// `[a]*a*` and `\w*\d*` alongside `a*a*`.

const MAX_CODE_POINT = 0x10FFFF;

/** @type {Record<string, [number, number][]>} */
const CLASS_ESCAPE_RANGES = {
  d: [[0x30, 0x39]],
  w: [[0x30, 0x39], [0x41, 0x5A], [0x5F, 0x5F], [0x61, 0x7A]],
  s: [[0x09, 0x0D], [0x20, 0x20], [0xA0, 0xA0], [0x1680, 0x1680], [0x2000, 0x200A],
    [0x2028, 0x2029], [0x202F, 0x202F], [0x205F, 0x205F], [0x3000, 0x3000], [0xFEFF, 0xFEFF]]
};

/** @type {Record<string, number>} */
const CONTROL_ESCAPE_CODES = { 0: 0x00, f: 0x0C, n: 0x0A, r: 0x0D, t: 0x09, v: 0x0B };

// An escape that stands for something other than one character of text
const RE_NON_CHARACTER_ESCAPE = /[bBdDkpPsSwW1-9]/;

/** @param {[number, number][]} ranges */
function complement(ranges) {
  const sorted = [...ranges].sort((one, other) => one[0] - other[0]);
  /** @type {[number, number][]} */
  const out = [];
  let next = 0;
  for (const [low, high] of sorted) {
    if (low > next) out.push([next, low - 1]);
    next = Math.max(next, high + 1);
  }
  if (next <= MAX_CODE_POINT) out.push([next, MAX_CODE_POINT]);
  return out;
}

// `.` as a bare source reads it, without the `s` flag the source cannot carry
const DOT_RANGES = complement([[0x0A, 0x0A], [0x0D, 0x0D], [0x2028, 0x2029]]);

/**
 * @param {string} token - One token, as `tokenLength` measures it
 * @param {boolean} [inClass] - Whether the token sits inside a character class
 * @returns {[number, number][] | null} What it matches, or `null` where it is not
 *   one character of text
 */
function tokenRanges(token, inClass = false) {
  if (token[0] !== '\\') {
    const code = token.codePointAt(0) ?? 0;
    return String.fromCodePoint(code) === token ? [[code, code]] : null;
  }

  const kind = token[1] ?? '';
  const named = CLASS_ESCAPE_RANGES[kind.toLowerCase()];
  if (named) return kind === kind.toLowerCase() ? named : complement(named);

  const control = CONTROL_ESCAPE_CODES[kind];
  if (control !== undefined) return [[control, control]];

  if (kind === 'x' || kind === 'u') {
    const code = Number.parseInt(token[2] === '{' ? token.slice(3, -1) : token.slice(2), 16);
    return Number.isNaN(code) || code > MAX_CODE_POINT ? null : [[code, code]];
  }
  if (kind === 'c') {
    const code = token.charCodeAt(2) % 32;
    return [[code, code]];
  }
  // `\b` asserts a word boundary on its own, and is a backspace inside a class
  if (kind === 'b' && inClass) return [[0x08, 0x08]];
  // `\q{…}` stands for whole strings, not for a character
  if (token.startsWith('\\q{')) return null;
  if (RE_NON_CHARACTER_ESCAPE.test(kind)) return null;

  // The rest is punctuation escaped to be read as itself
  const code = token.codePointAt(1) ?? 0;
  return String.fromCodePoint(code) === token.slice(1) ? [[code, code]] : null;
}

/** @param {[number, number][] | null} ranges @returns {number | null} The one code point it holds */
function singleCode(ranges) {
  const [range] = ranges ?? [];
  return ranges?.length === 1 && range && range[0] === range[1] ? range[0] : null;
}

/**
 * @param {string} source @param {number} i @param {boolean} nested - Whether the pattern carries `v`
 * @returns {boolean} Whether a `v` class subtracts or intersects at the position
 */
function isSetOperator(source, i, nested) {
  return nested && i >= 0 && (source.startsWith('--', i) || source.startsWith('&&', i));
}

/**
 * @param {string} atom - Atom as it reads in the source, already unwrapped
 * @param {boolean} [nested] - Whether the pattern carries `v`
 * @param {number} [depth] - Class nesting level of this call
 * @returns {[number, number][] | null} What it matches, or `null` where it is not
 *   one character of text, or one this does not read
 */
function atomRanges(atom, nested = false, depth = 0) {
  if (depth > MAX_PATTERN_DEPTH) return null;
  if (atom === '.') return DOT_RANGES;
  if (atom[0] !== '[') return tokenRanges(atom);
  if (!atom.endsWith(']')) return null;

  let i = atom[1] === '^' ? 2 : 1;
  const negated = i === 2;
  const end = atom.length - 1;
  /** @type {[number, number][]} */
  let members = [];
  // A `v` class subtracts or intersects where it does not unite, one operand at a time
  let operator = '';

  while (i < end) {
    if (isSetOperator(atom, i, nested)) {
      operator = atom.slice(i, i + 2);
      i += 2;
      continue;
    }

    /** @type {[number, number][] | null} */
    let operand;
    if (nested && atom[i] === '[') {
      const close = skipCharacterClass(atom, i, true);
      operand = atomRanges(atom.slice(i, close), true, depth + 1);
      i = close;
    } else {
      const fromLength = tokenLength(atom, i);
      operand = tokenRanges(atom.slice(i, i + fromLength), true);
      i += fromLength;
      // A dash right before the closing `]` is a member, not the start of a range,
      // and so is the `--` that subtracts
      if (operand && atom[i] === '-' && i + 1 < end && !isSetOperator(atom, i, nested)) {
        const toLength = tokenLength(atom, i + 1);
        // Only single characters bound a range; `\d-z` is not a range at all
        const low = singleCode(operand);
        const high = singleCode(tokenRanges(atom.slice(i + 1, i + 1 + toLength), true));
        operand = low === null || high === null ? null : [[low, high]];
        i += 1 + toLength;
      }
    }
    if (!operand) return null;

    members = operator === '--' ? intersectRanges(members, complement(operand))
      : operator === '&&' ? intersectRanges(members, operand)
        : members.concat(operand);
  }

  return negated ? complement(members) : members;
}

/** @param {[number, number][]} ranges @returns {[number, number][]} The same set, sorted and merged */
function mergeRanges(ranges) {
  const sorted = [...ranges].sort((one, other) => one[0] - other[0]);
  /** @type {[number, number][]} */
  const out = [];
  for (const [low, high] of sorted) {
    const last = out[out.length - 1];
    if (last && low <= last[1] + 1) last[1] = Math.max(last[1], high);
    else out.push([low, high]);
  }
  return out;
}

/**
 * @param {[number, number][]} ranges @param {[number, number][]} other
 * @returns {[number, number][]} What both match, merged so that repeated
 *   operations cannot multiply the pieces
 */
function intersectRanges(ranges, other) {
  const one = mergeRanges(ranges);
  const two = mergeRanges(other);
  /** @type {[number, number][]} */
  const out = [];
  let i = 0;
  let j = 0;
  while (i < one.length && j < two.length) {
    const [low, high] = /** @type {[number, number]} */ (one[i]);
    const [otherLow, otherHigh] = /** @type {[number, number]} */ (two[j]);
    const from = Math.max(low, otherLow);
    const to = Math.min(high, otherHigh);
    if (from <= to) out.push([from, to]);
    if (high < otherHigh) i++;
    else j++;
  }
  return out;
}

/** @param {[number, number][]} ranges @param {[number, number][]} other */
function rangesIntersect(ranges, other) {
  return ranges.some(([low, high]) => other.some(([otherLow, otherHigh]) =>
    low <= otherHigh && otherLow <= high));
}

// Embedding a pattern in a larger regex drops the flags it carried, so the two
// a source can carry on its own are rewritten into it
//
// @@ Replace with inline `(?i:…)`, `(?m:…)`, and `(?s:…)` modifiers once the Node floor reaches 24

/** @param {string} char @returns {boolean} Whether the character has a single-character counterpart */
function foldsCase(char) {
  const lower = char.toLowerCase();
  const upper = char.toUpperCase();
  return lower !== upper && lower.length === 1 && upper.length === 1;
}

/** @param {string} char */
function isLower(char) {
  return char === char.toLowerCase();
}

/**
 * @param {string} source - Regex source, assumed syntactically valid
 * @param {boolean} [nested] - Whether the pattern carries `v`
 */
function expandDotAll(source, nested = false) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (char === '\\') {
      const length = tokenLength(source, i);
      out += source.slice(i, i + length);
      i += length;
    } else if (char === '[') {
      const end = skipCharacterClass(source, i, nested);
      out += source.slice(i, end);
      i = end;
    } else if (char === '.') {
      out += '[\\s\\S]';
      i++;
    } else {
      out += char;
      i++;
    }
  }
  return out;
}

/**
 * @param {string} source - Regex source, assumed syntactically valid
 * @param {boolean} [nested] - Whether the pattern carries `v`
 */
function foldCase(source, nested = false) {
  let out = '';
  let i = 0;
  let open = 0;

  while (i < source.length) {
    const char = source[i] ?? '';

    if (open === 0) {
      if (char === '\\') {
        const length = tokenLength(source, i);
        out += source.slice(i, i + length);
        i += length;
      } else if (char === '[') {
        open = 1;
        out += char;
        i++;
      } else if (char === '(' && source.startsWith('(?<', i) &&
                 source[i + 3] !== '=' && source[i + 3] !== '!') {
        // A capture group’s name is syntax, and folding it is a syntax error
        const close = source.indexOf('>', i + 3);
        const end = close === -1 ? i + 3 : close + 1;
        out += source.slice(i, end);
        i = end;
      } else {
        out += foldsCase(char) ? '[' + char.toLowerCase() + char.toUpperCase() + ']' : char;
        i++;
      }
      continue;
    }

    if (nested && char === '[') {
      open++;
      out += char;
      i++;
      continue;
    }

    if (char === ']') {
      open--;
      out += char;
      i++;
      continue;
    }

    if (isSetOperator(source, i, nested)) {
      out += source.slice(i, i + 2);
      i += 2;
      continue;
    }

    const fromLength = tokenLength(source, i);
    const from = source.slice(i, i + fromLength);
    const afterFrom = i + fromLength;

    // A range needs the other case’s range beside it—only where both ends are
    // ASCII letters, the one span whose two cases are contiguous and parallel
    // (`ÿ` uppercases to `Ÿ`, 150 code points past where its range ends)
    if (source[afterFrom] === '-' && afterFrom + 1 < source.length && source[afterFrom + 1] !== ']' && !isSetOperator(source, afterFrom, nested)) {
      const toLength = tokenLength(source, afterFrom + 1);
      const to = source.slice(afterFrom + 1, afterFrom + 1 + toLength);
      out += RE_ASCII_LETTER.test(from) && RE_ASCII_LETTER.test(to) && isLower(from) === isLower(to)
        ? from + '-' + to + (isLower(from)
          ? from.toUpperCase() + '-' + to.toUpperCase()
          : from.toLowerCase() + '-' + to.toLowerCase())
        : from + '-' + to;
      i = afterFrom + 1 + toLength;
      continue;
    }

    // A set operand is one character, so both cases go into a class of their own
    const folded = from.toLowerCase() + from.toUpperCase();
    out += fromLength !== 1 || !foldsCase(from) ? from
      : isSetOperator(source, afterFrom, nested) || isSetOperator(source, i - 2, nested) ? '[' + folded + ']'
        : folded;
    i = afterFrom;
  }

  return out;
}

/**
 * Whether a source anchors anywhere, so that `m` would move where it matches
 * @param {string} source @param {boolean} [nested] - Whether the pattern carries `v`
 */
function hasAnchor(source, nested = false) {
  let i = 0;
  while (i < source.length) {
    if (source[i] === '\\') i += tokenLength(source, i);
    // Inside a class `^` negates and `$` is a member, so neither anchors there
    else if (source[i] === '[') i = skipCharacterClass(source, i, nested);
    else if (source[i] === '^' || source[i] === '$') return true;
    else i++;
  }
  return false;
}

// A property escape or a code point escape, both of which read as literal text
// where the flag that gives them meaning is gone
const RE_UNICODE_ESCAPE = /\\[pP]\{|\\u\{/;

// The characters `u` folds by Unicode rules and a source without it does not:
// `/s/iu` matches `\u017F` and `/k/iu` matches `\u212A`, where neither does on its
// own. Characters past the BMP fold this way, too, and are caught as astral first.
const RE_UNICODE_FOLDING = /[\u004B\u0053\u006B\u0073\u00C5\u00DF\u00E5\u017F\u0398\u03A9\u03B8\u03C9\u03D1\u03F4\u1E9E\u1F80-\u1FAF\u1FB3\u1FBC\u1FC3\u1FCC\u1FF3\u1FFC\u2126\u212A\u212B]/;

/**
 * Which flag changes what a source matches, so that embedding the source where the
 * flag cannot follow would silently match something else. `u` and `v` only narrow
 * what syntax is legal, so a source valid under either stays valid without it—the
 * difference never surfaces as a syntax error, and this stands in for the one that
 * would otherwise be raised.
 * @param {RegExp} pattern
 * @returns {'u' | 'v' | 'm' | null} The flag the source depends on, or `null` where
 *   every flag it carries would leave the source matching the same
 */
function lostFlag(pattern) {
  const { source, unicode, unicodeSets } = pattern;
  // `m` moves where `^` and `$` match, and only matters where the source has one
  if (pattern.multiline && hasAnchor(source, unicodeSets)) return 'm';
  if (!unicode && !unicodeSets) return null;
  const flag = unicodeSets ? 'v' : 'u';
  if (RE_UNICODE_ESCAPE.test(source)) return flag;
  // Case folding under `i` follows Unicode rules only while the flag is there. A
  // character can be written literally or as an escape, so the source is read
  // token by token rather than scanned for the characters themselves; `singleCode`
  // leaves out `\d` and friends, which fold alike with the flag and without it.
  if (pattern.ignoreCase) {
    for (let i = 0; i < source.length;) {
      const length = tokenLength(source, i);
      const code = singleCode(tokenRanges(source.slice(i, i + length), true));
      if (code !== null && RE_UNICODE_FOLDING.test(String.fromCodePoint(code))) return flag;
      i += length;
    }
  }
  // Past the BMP a character is one code point with the flag, two units without,
  // which is what a quantifier or a class beside it would go on to read wrongly
  for (const char of source) {
    if ((char.codePointAt(0) ?? 0) > 0xFFFF) return flag;
  }
  if (!unicodeSets) return null;

  // `v` alone lets a class nest, subtract, intersect, and hold whole strings
  let i = 0;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += tokenLength(source, i);
      continue;
    }
    if (source[i] !== '[') {
      i++;
      continue;
    }
    const end = skipCharacterClass(source, i, true);
    for (let j = i + 1; j < end - 1;) {
      if (source[j] === '\\') {
        if (source.startsWith('\\q{', j)) return 'v';
        j += tokenLength(source, j);
        continue;
      }
      if (source[j] === '[' || isSetOperator(source, j, true)) return 'v';
      j++;
    }
    i = end;
  }
  return null;
}

/**
 * A pattern’s source, rewritten to match the way its own flags make it match, for
 * embedding in a larger regex that cannot carry them. `i` and `s` fit into a
 * source; `m`, `u`, and `v` do not, and are left to the pattern it joins. Where
 * `i` cannot be written in—a backreference, a range outside ASCII, a range that
 * spans letters without being one—the source stands as it is, matching less than
 * the pattern would rather than more.
 * @param {RegExp} pattern
 * @returns {string}
 */
function embedSource(pattern) {
  let source = pattern.source;
  if (pattern.dotAll) source = expandDotAll(source, pattern.unicodeSets);
  if (pattern.ignoreCase) source = foldCase(source, pattern.unicodeSets);
  return source;
}

/**
 * @typedef {{text: string, ranges: [number, number][] | null}} Repeat - An unbounded
 *   repeat, as it reads and as the set of characters it matches
 */

/**
 * @param {Repeat[]} reachable - Repeats that could still sit adjacent to what comes next
 * @param {Repeat} repeat
 * @returns {boolean} Whether the two can consume the same character, and so split
 *   the same run of input between them
 */
function splitsWith(reachable, repeat) {
  return reachable.some(earlier => earlier.text === repeat.text ||
    (!!repeat.ranges && !!earlier.ranges && rangesIntersect(repeat.ranges, earlier.ranges)));
}

/**
 * @param {Repeat[]} into
 * @param {Repeat[]} repeats
 * @returns {void} Adds the repeats, keeping only the most recent ones the walk
 *   still compares against
 */
function collectReachable(into, repeats) {
  for (const repeat of repeats) {
    into.push(repeat);
    if (into.length > MAX_REACHABLE) into.shift();
  }
}

/**
 * Walk a regex source for the shapes whose backtracking blows up: an unlimited
 * quantifier over a group that itself contains a variable quantifier (`(a+)+`,
 * `(a?)+`) or alternates, and two unbounded repeats that can consume the same
 * character with only atoms matching empty between them (`.*.*`, `[a]*a*`,
 * `\w*\d*`, `a*b*a*`, `a*(b*)a*`, `(a*)a*`). A lone unlimited quantifier stays
 * linear, so `[\s\S]*?` up to a literal terminator passes.
 * @param {string} source - Regex source, assumed syntactically valid
 * @param {number} [depth] - Group nesting level of this call
 * @param {boolean} [nested] - Whether the pattern carries `v`
 * @returns {{risky: boolean, varies: boolean, alternates: boolean, deep: boolean,
 *   empty: boolean, leading: Repeat[], trailing: Repeat[]}} What the walk found,
 *   with the repeats that reach the source’s start and end for a caller to compare
 *   against what stands beside it
 */
function analyzeQuantifiers(source, depth = 0, nested = false) {
  if (depth > MAX_PATTERN_DEPTH) return { risky: true, varies: true, alternates: true, deep: true, empty: true, leading: [], trailing: [] };

  let risky = false;
  let varies = false;
  let alternates = false;
  let deep = false;
  // Whether every atom of the branch being read matches empty, and whether any
  // branch before it did
  let branchEmpty = true;
  let anyBranchEmpty = false;
  // The unbounded repeats that could still sit adjacent to what comes next, most
  // recent last; an atom matching empty leaves the ones before it reachable
  /** @type {Repeat[]} */
  const reachable = [];
  // The repeats a caller can reach from either end, gathered across branches
  /** @type {Repeat[]} */
  const leading = [];
  /** @type {Repeat[]} */
  const trailing = [];
  /** @type {Repeat[]} */
  let branchLeading = [];
  let i = 0;

  while (i < source.length) {
    const start = i;
    const char = source[i];
    /** @type {ReturnType<typeof analyzeQuantifiers> | null} */
    let group = null;

    if (char === '|') {
      // Alternatives are separate expressions, so nothing carries across
      alternates = true;
      anyBranchEmpty ||= branchEmpty;
      branchEmpty = true;
      collectReachable(leading, branchLeading);
      collectReachable(trailing, reachable);
      branchLeading = [];
      reachable.length = 0;
      i++;
      continue;
    } else if (char === '\\') {
      i += tokenLength(source, i);
    } else if (char === '[') {
      i = skipCharacterClass(source, i, nested);
    } else if (char === '(') {
      let open = 1;
      i++;
      while (i < source.length && open > 0) {
        const inner = source[i];
        if (inner === '\\') {
          i += tokenLength(source, i);
        } else if (inner === '[') {
          i = skipCharacterClass(source, i, nested);
        } else {
          if (inner === '(') open++;
          else if (inner === ')') open--;
          i++;
        }
      }
      // Drop the group prefix (`?:`, `?=`, `?<name>`, …) before reading the body
      group = analyzeQuantifiers(source.slice(start + 1, i - 1).replace(/^\?(?:[:=!]|<[=!]|<[^>]*>)/, ''), depth + 1, nested);
    } else {
      i++;
    }

    const atom = source.slice(start, i);
    RE_QUANTIFIER.lastIndex = i;
    const quantifier = RE_QUANTIFIER.exec(source);
    const upper = quantifier?.[2];
    const repeats = !!quantifier && (quantifier[0][0] === '*' || quantifier[0][0] === '+' || upper === '');
    // A count that can vary—anything but `{n}` and its `{n,n}` spelling—makes
    // the group ambiguous about how much it consumes, which multiplies under an
    // unlimited repeat
    const exact = !!quantifier && quantifier[0][0] === '{' &&
      (upper === undefined || (upper !== '' && Number(upper) === Number(quantifier[1])));
    const variable = !!quantifier && !exact;
    // An atom matches empty where it is zero-width, where its quantifier may
    // repeat none, or where a group body matches empty however often it repeats—
    // `(b*)`, carrying the quantifier inside the group rather than on it
    const least = quantifier && (quantifier[0][0] === '+' ? 1
      : quantifier[0][0] === '{' ? Number(quantifier[1]) : 0);
    const body = RE_ZERO_WIDTH.test(atom) || (!!group && group.empty);
    const nullable = body || (!!quantifier && least === 0);
    if (quantifier) i = RE_QUANTIFIER.lastIndex;

    // A lookaround is atomic: It backtracks nothing, so what it holds neither
    // reaches out of it nor is reached into
    const opaque = RE_ZERO_WIDTH.test(atom);
    if (group) {
      if (group.risky || (repeats && (group.varies || group.alternates))) risky = true;
      if (group.varies) varies = true;
      // A group alternates whether the `|` sits at its top level or deeper
      if (group.alternates) alternates = true;
      if (group.deep) deep = true;
      // A group is no wall: What it repeats at its start splits the same run as
      // what stands unbounded before it
      if (!opaque && group.leading.some(repeat => splitsWith(reachable, repeat))) risky = true;
    }
    if (variable) varies = true;
    const text = unwrapAtom(atom);
    const ranges = atomRanges(text, nested);
    if (repeats && splitsWith(reachable, { text, ranges })) risky = true;

    // Whatever a caller could reach before this atom, it reaches this one, too
    if (branchEmpty) {
      if (repeats) collectReachable(branchLeading, [{ text, ranges }]);
      if (group && !opaque) collectReachable(branchLeading, group.leading);
    }
    // Nothing reaches past an atom that has to consume something
    if (!nullable) {
      reachable.length = 0;
      branchEmpty = false;
    }
    if (group && !opaque) collectReachable(reachable, group.trailing);
    if (repeats) collectReachable(reachable, [{ text, ranges }]);
  }

  collectReachable(leading, branchLeading);
  collectReachable(trailing, reachable);

  return { risky, varies, alternates, deep, empty: anyBranchEmpty || branchEmpty, leading, trailing };
}

/**
 * @param {RegExp | string} pattern - Pattern to judge, or a bare source to read
 *   as it stands
 * @returns {string | null} What makes the pattern a backtracking risk, phrased
 *   to follow the pattern itself, or `null` where it is none
 */
function describeQuantifierRisk(pattern) {
  const source = typeof pattern === 'string' ? pattern : pattern.source;
  // A pattern too big to read is refused for that, not for a shape nobody saw;
  // its own length is what counts, not the length folding case inflates it to
  if (source.length > MAX_PATTERN_LENGTH) {
    return `runs past ${MAX_PATTERN_LENGTH.toLocaleString()} characters, too long to analyze for catastrophic backtracking—shorten it, or split it into several patterns`;
  }
  // `i` and `s` change what the source matches, so they are written into it
  // before the shapes are read
  const analysis = typeof pattern === 'string'
    ? analyzeQuantifiers(source)
    : analyzeQuantifiers(embedSource(pattern), 0, pattern.unicodeSets);
  if (analysis.deep) {
    return `nests groups more than ${MAX_PATTERN_DEPTH.toLocaleString()} deep, too deep to analyze for catastrophic backtracking—flatten it, or split it into several patterns`;
  }
  return analysis.risky
    ? 'compounds quantifiers or alternation in a way that may cause ReDoS—bound the repetition (e.g., `{0,1000}`) instead'
    : null;
}

// The characters `\s` matches, by code: tab through carriage return, space, and the
// Unicode whitespace and line terminators
/** @param {number} code */
function isWhitespaceCode(code) {
  return (code >= 9 && code <= 13) || code === 32 || code === 0xA0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200A) || code === 0x2028 || code === 0x2029 ||
    code === 0x202F || code === 0x205F || code === 0x3000 || code === 0xFEFF;
}

/**
 * Find the index of the `>` that closes an opening tag, correctly skipping
 * over quoted attribute values (which may contain `>`).
 * @param {string} html
 * @param {number} pos - Start position (just after the tag name)
 * @param {number} [limit] - Position to stop the search at (exclusive)
 * @returns {number} Index of the closing `>`, or -1 if not found
 */
function findTagEnd(html, pos, limit = html.length) {
  let i = pos;
  while (i < limit) {
    const ch = html[i];
    if (ch === '>') return i;
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < limit && html[i] !== q) i++;
    }
    i++;
  }
  return -1;
}

/**
 * A package that resolves but fails to load—e.g., a native binding built for
 * another platform—is not one another `npm install` fixes, so name what happened
 * rather than the install command
 *
 * @param {string} label - Minifier name as it should read in the message
 * @param {string} specifier - Package that failed to load
 * @param {unknown} cause - Error the import rejected with
 * @returns {string} Message describing the failure
 */
function describeDependencyFailure(label, specifier, cause) {
  const err = /** @type {any} */ (cause);
  const notInstalled =
    err?.code === 'ERR_MODULE_NOT_FOUND' && String(err?.message).includes(`'${specifier}'`);
  if (notInstalled) {
    return `The ${label} minifier requires ${specifier} to be installed.\n` +
      `Install it with: npm install ${specifier}`;
  }
  return `The ${label} minifier could not load ${specifier}: ` +
    (cause instanceof Error ? cause.message : String(cause));
}

// Whether a doctype sets quirks mode, per the HTML parser (limited-quirks mode counts as no-quirks,
// as it only differs in line height calculation)
// https://html.spec.whatwg.org/multipage/parsing.html#the-initial-insertion-mode
/** @param {string} doctype */
function isQuirksDoctype(doctype) {
  const match = RE_DOCTYPE.exec(doctype);
  if (!match) return true;
  const [, name = '', publicQuoted, systemQuoted, systemOnlyQuoted, rest] = match;
  const systemId = (systemQuoted ?? systemOnlyQuoted)?.slice(1, -1).toLowerCase();
  // The force-quirks flag
  if (systemId === undefined && rest !== '>') return true;
  if (name.toLowerCase() !== 'html') return true;
  if (systemId !== undefined && quirksSystemIds.has(systemId)) return true;
  if (publicQuoted === undefined) return false;
  const publicId = publicQuoted.slice(1, -1).toLowerCase();
  return quirksPublicIds.has(publicId) ||
    quirksPublicIdPrefixes.some(prefix => publicId.startsWith(prefix)) ||
    (!systemId && quirksPublicIdPrefixesNoSystemId.some(prefix => publicId.startsWith(prefix)));
}

const RE_COMMENT_END = /--!?>/g;

/**
 * Where the comment opened at `start` ends: `<!-->` and `<!--->` are empty comments,
 * and besides `-->`, `--!>` ends one, too
 * https://html.spec.whatwg.org/multipage/parsing.html#comment-end-bang-state
 * @param {string} html
 * @param {number} start
 * @returns {{dataEnd: number, end: number} | null} Null when never closed
 */
function matchCommentEnd(html, start) {
  const dataStart = start + 4;
  if (html[dataStart] === '>') return { dataEnd: dataStart, end: dataStart + 1 };
  if (html.startsWith('->', dataStart)) return { dataEnd: dataStart, end: dataStart + 2 };
  RE_COMMENT_END.lastIndex = dataStart;
  const match = RE_COMMENT_END.exec(html);
  return match ? { dataEnd: match.index, end: match.index + match[0].length } : null;
}

const RE_DOCTYPE_AHEAD = /[ \n\r\t\f]*(<!doctype[^<>]*>)?/iy;

/**
 * The document mode as the parser determines it, for use ahead of parsing
 * @param {string} html
 * @param {boolean | undefined} noQuirksMode - Whether the doctype gets replaced by the HTML one
 * @returns {'' | 'quirks' | 'no-quirks'} Empty when unknown, without a doctype after nothing but comments and whitespace
 */
function findDocumentMode(html, noQuirksMode) {
  let pos = html.charCodeAt(0) === 0xFEFF ? 1 : 0;
  for (;;) {
    RE_DOCTYPE_AHEAD.lastIndex = pos;
    const doctype = RE_DOCTYPE_AHEAD.exec(html)?.[1];
    if (doctype) {
      return noQuirksMode || !isQuirksDoctype(doctype) ? 'no-quirks' : 'quirks';
    }
    pos = RE_DOCTYPE_AHEAD.lastIndex;
    const comment = html.startsWith('<!--', pos) ? matchCommentEnd(html, pos) : null;
    // What `htmlmin:ignore` comments enclose isn’t parsed, and may be the doctype
    if (!comment || html.slice(pos + 4, comment.dataEnd) === ' htmlmin:ignore ') {
      return '';
    }
    pos = comment.end;
  }
}

/**
 * The attribute of a name, however it is written—the first where it repeats, as in browsers
 * @template {{name: string}} T
 * @param {T[]} attrs
 * @param {string} name - In lowercase
 * @returns {T | undefined}
 */
function findAttr(attrs, name) {
  for (const attr of attrs) {
    if (attr.name.toLowerCase() === name) {
      return attr;
    }
  }
  return undefined;
}

export {
  findAttr,
  findDocumentMode,
  stableStringify,
  findTagEnd,
  LRU,
  OpenElementStack,
  MAX_CACHE_ENTRY_SIZE,
  uniqueId,
  escapeXML,
  replaceNUL,
  decodeForeignText,
  identity,
  isQuirksDoctype,
  isThenable,
  isWhitespaceCode,
  lowercase,
  matchCommentEnd,
  paramCase,
  replaceAsync,
  parseRegExp,
  embedSource,
  lostFlag,
  describeQuantifierRisk,
  describeDependencyFailure
};