/**
 * Template delimiter detection, so that escaped delimiters don’t turn into template code
 *
 * Decoding character references as well as CSS and JavaScript escapes, folding strings, and
 * removing what separates characters can all write delimiters the source doesn’t have, as when
 * `\x7b\x7b` becomes `{{`. Where that would happen, the source stays as written: Escaping the
 * output instead could break actual template code next to it.
 */

import { findLiteralsCSS, findLiteralsJS, hasTopLevelAlternation, replaceCustomFragments, toFragment } from './fragments.js';
import { identity, isThenable } from './utils.js';

/** @import { ProcessedOptions } from './options.js' */

/**
 * @typedef {{pairs: [string, string][], opener: RegExp, reach: number, patterns: ReturnType<typeof toFragment>[]}} Delimiters
 *  Opening and closing delimiters; `opener` finds an opening one, `reach` is how much of the text
 *  before other text may form one with it, and `patterns` holds custom fragments without literal
 *  delimiters
 */

// What common template engines and server-side includes use, whether or not `ignoreCustomFragments`
// names it; opening delimiters decide, as closing ones have no meaning without them
/** @type {[string, string][]} */
const pairsDefault = [
  ['<%', '%>'],
  ['<?', '?>'],
  ['<#', '>'],
  ['<@', '>'],
  ['<!--#', '-->'],
  ['<!-- htmlmin:ignore -->', '<!-- htmlmin:ignore -->'],
  ['{{', '}}'],
  ['{%', '%}'],
  ['{#', '#}'],
  ['{!', '!}'],
  ['{$', '}'],
  ['${', '}'],
  ['#{', '}'],
  ['@{', '}'],
  ['*{', '}'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['[%', '%]'],
  ['[#', ']']
];

const RE_LT = /</g;
const RE_SPACE = /\s+/g;
// What separates text and attribute values in SVG
const RE_SVG_BOUNDARY = /[<>"']/;
const fragmentStyle = toFragment(/<style[\s\S]*?<\/style>/);
const RE_REGEXP_SPECIAL = /[\\^$.*+?()[\]{}|]/g;
// Patterns for what the defaults above cover (like the default for PHP)
const RE_PATTERN_COVERED = /^<(?:\\?%|\\\?)(?![?*{])/;

// How long matches of custom fragments without literal delimiters can’t be known,
// while looking at all text before would take quadratic time
const REACH_PATTERNS = 200;

/**
 * @param {RegExp[]} [patterns] - `ignoreCustomFragments`
 * @returns {Delimiters}
 */
function createDelimiters(patterns = []) {
  const pairs = pairsDefault.slice();
  const others = [];
  for (const pattern of patterns) {
    const fragment = toFragment(pattern);
    if ('open' in fragment) {
      if (!pairs.some(([open, close]) => open === fragment.open && close === fragment.close)) {
        pairs.push([fragment.open, fragment.close]);
      }
    } else if (!RE_PATTERN_COVERED.test(pattern.source) || hasTopLevelAlternation(pattern.source)) {
      others.push(fragment);
    }
  }
  const source = pairs.map(([open]) => open.replace(RE_REGEXP_SPECIAL, '\\$&')).join('|');
  const reach = Math.max(others.length ? REACH_PATTERNS : 0, ...pairs.map(([open]) => open.length - 1));
  return { pairs, opener: new RegExp(source), reach, patterns: others };
}

/**
 * Count occurrences, overlapping ones included
 * @param {string} text
 * @param {string} part
 */
function countOf(text, part) {
  let count = 0;
  for (let index = text.indexOf(part); index !== -1; index = text.indexOf(part, index + 1)) count++;
  return count;
}

/**
 * @param {Map<string, number>} counts
 * @param {string} key
 */
function increment(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/**
 * Whether anything is there more often than before
 * @param {Map<string, number>} before
 * @param {Map<string, number>} after
 */
function holdsMore(before, after) {
  for (const [key, count] of after) {
    if (count > (before.get(key) ?? 0)) return true;
  }
  return false;
}

/**
 * @param {string} text
 * @param {Delimiters} delimiters
 * @param {(text: string) => string} [decode]
 * @param {Map<string, number>} [counts]
 * @returns {Map<string, number>} What custom fragments without literal delimiters match, and how often
 */
function matchPatterns(text, delimiters, decode = identity, counts = new Map()) {
  if (delimiters.patterns.length) {
    replaceCustomFragments(text, delimiters.patterns, match => {
      increment(counts, decode(match.trim()));
      return match;
    });
  }
  return counts;
}

/**
 * Whether text has template delimiters its source doesn’t have, where all that may have happened
 * to it is that references were decoded and characters removed
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 * @returns {boolean}
 */
function formsDelimiters(source, output, delimiters) {
  if (source === output) return false;
  if (delimiters.opener.test(output) && delimiters.pairs.some(([open]) => countOf(output, open) > countOf(source, open))) {
    return true;
  }
  const matches = matchPatterns(output, delimiters);
  return matches.size > 0 && holdsMore(matchPatterns(source, delimiters), matches);
}

/**
 * Whether text has template code its source doesn’t have, where delimiters may also be gone, so
 * that counting them wouldn’t tell
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 * @returns {boolean}
 */
function formsTemplateCode(source, output, delimiters) {
  if (source === output) return false;
  const code = findTemplateCode([output], delimiters);
  return code.size > 0 && holdsMore(findTemplateCode([source], delimiters), code);
}

/**
 * As `formsDelimiters`, for text and values that have every `<` escaped when written
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 */
function formsDelimitersEscaped(source, output, delimiters) {
  return formsDelimiters(source.replace(RE_LT, '&lt;'), output.replace(RE_LT, '&lt;'), delimiters);
}

/**
 * As `formsTemplateCode`, for text and attribute values in SVG, while style sheets, which may
 * hold the same characters once they lose whitespace (`@media print { #a {`), only have
 * delimiters counted
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 */
function formsTemplateCodeSVG(source, output, delimiters) {
  if (!delimiters.opener.test(output) && !delimiters.patterns.length) return false;
  const findCode = (/** @type {string} */ svg) =>
    findTemplateCode(replaceCustomFragments(svg, [fragmentStyle], () => ' ').split(RE_SVG_BOUNDARY), delimiters);
  return holdsMore(findCode(source), findCode(output)) ||
    (formsDelimiters(source, output, delimiters) &&
      formsDelimiters(source.replace(RE_SPACE, ''), output.replace(RE_SPACE, ''), delimiters));
}

/**
 * Escape the start of text that would form a template delimiter with the text it now follows
 * @param {string} before - As much of it as `reach` tells
 * @param {string} text
 * @param {Delimiters} delimiters
 * @returns {string}
 */
function escapeJunction(before, text, delimiters) {
  const joined = before + text.slice(0, delimiters.reach);
  const forms = delimiters.pairs.some(([open]) => {
    const start = joined.lastIndexOf(open, before.length - 1);
    return start !== -1 && start + open.length > before.length;
  }) || (delimiters.patterns.length > 0 &&
    holdsMore(matchPatterns(text, delimiters, identity, matchPatterns(before, delimiters)), matchPatterns(before + text, delimiters)));
  if (!forms) return text;
  const code = /** @type {number} */ (text.codePointAt(0));
  return `&#${code};${text.slice(code > 0xFFFF ? 2 : 1)}`;
}

// Minifiers change how code in literals is escaped, so it’s compared with its escapes decoded
const decodeEscapesCSS = (/** @type {string} */ text) => text.indexOf('\\') === -1 ? text : text.replace(
  /\\(?:([0-9a-f]{1,6})\s?|(\n)|([^]))/gi,
  (_match, code, lineBreak, char) => code ? toCharacter(parseInt(code, 16)) : lineBreak ? '' : char
);
/** @type {Record<string, string>} */
const escapesJS = { 0: '\0', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\n': '' };
const decodeEscapesJS = (/** @type {string} */ text) => text.indexOf('\\') === -1 ? text : text.replace(
  /\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|u\{([0-9a-f]+)\}|([^]))/gi,
  (_match, hex, unicode, codePoint, char) => char === undefined ? toCharacter(parseInt(hex ?? unicode ?? codePoint, 16)) : escapesJS[char] ?? char
);

/** @param {number} code */
function toCharacter(code) {
  return code <= 0x10FFFF ? String.fromCodePoint(code) : '\uFFFD';
}

/**
 * What template engines would read as template code in literals, each piece up to its closing
 * delimiter, or the end of the literal, and how often
 * @param {string[]} literals
 * @param {Delimiters} delimiters
 * @param {(text: string) => string} [decode]
 * @returns {Map<string, number>}
 */
function findTemplateCode(literals, delimiters, decode = identity) {
  /** @type {Map<string, number>} */
  const found = new Map();
  for (const literal of literals) {
    matchPatterns(literal, delimiters, decode, found);
    if (!delimiters.opener.test(literal)) continue;
    for (const [open, close] of delimiters.pairs) {
      let start = literal.indexOf(open);
      while (start !== -1) {
        const closeStart = literal.indexOf(close, start + open.length);
        const end = closeStart === -1 ? literal.length : closeStart + close.length;
        increment(found, decode(literal.slice(start, end)));
        start = literal.indexOf(open, end);
      }
    }
  }
  return found;
}

/**
 * Whether CSS has template delimiters its source doesn’t have outside of strings and URLs,
 * as in custom properties: Characters that were escaped keep a backslash there, while `<`
 * before others is nothing CSS uses. Whitespace doesn’t count, as in `.a\* {`.
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 */
function formsDelimitersInNames(source, output, delimiters) {
  const sourceDense = output.indexOf('\\') === -1 ? '' : source.replace(RE_SPACE, '');
  return delimiters.pairs.some(([open]) => countOf(output, '\\' + open) > countOf(sourceDense, '\\' + open) ||
    (open.startsWith('<') && countOf(output, open) > countOf(source, open)));
}

/**
 * Have a code minifier return its input where the output would hold template code in strings,
 * regular expressions, and the like that the input doesn’t; anywhere else, code may well hold
 * the same characters (`[[1,2]]`, `class{#a}`), but nothing escaped
 * @template {ProcessedOptions['minifyCSS'] | ProcessedOptions['minifyJS']} T
 * @param {T} minify
 * @param {boolean} isJS
 * @param {ProcessedOptions} options
 * @returns {T}
 */
function guardCodeMinifier(minify, isJS, options) {
  const { delimiters } = options;
  const findCode = (/** @type {string[]} */ literals) => findTemplateCode(literals, delimiters, isJS ? decodeEscapesJS : decodeEscapesCSS);
  const check = (/** @type {string} */ source, /** @type {unknown} */ output, /** @type {any[]} */ args) => {
    if (typeof output !== 'string' || output === source || (!delimiters.opener.test(output) && !delimiters.patterns.length)) {
      return output;
    }
    const settle = (/** @type {string[] | null} */ literals, /** @type {string[] | null} */ literalsSource) => {
      if (literals && literalsSource && !holdsMore(findCode(literalsSource), findCode(literals)) &&
        (isJS || !formsDelimitersInNames(source, /** @type {string} */ (output), delimiters))) return output;
      options.log('Keeping CSS or JavaScript as written, as minifying would turn escaped text into template code');
      return source;
    };
    if (!isJS) return settle(findLiteralsCSS(output), findLiteralsCSS(source));
    // `args` are the inline and module flags `minifyJS` is called with
    const read = (/** @type {string} */ code) => findLiteralsJS(code, Boolean(args[0]), Boolean(args[1]));
    return read(output).then(literals =>
      literals && !findCode(literals).size ? output : read(source).then(literalsSource => settle(literals, literalsSource)));
  };
  return /** @type {T} */ ((/** @type {string} */ source, /** @type {any[]} */ ...args) => {
    const result = /** @type {Function} */ (minify)(source, ...args);
    return isThenable(result) ? Promise.resolve(result).then(output => check(source, output, args)) : check(source, result, args);
  });
}

export {
  createDelimiters,
  escapeJunction,
  formsDelimiters,
  formsDelimitersEscaped,
  formsTemplateCode,
  formsTemplateCodeSVG,
  guardCodeMinifier
};