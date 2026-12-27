/**
 * Template delimiter detection, so that escaped delimiters don’t turn into template code
 *
 * Decoding character references as well as CSS and JavaScript escapes, folding strings, and
 * removing what separates characters can all write delimiters the source doesn’t have, as when
 * `\x7b\x7b` becomes `{{`. Where that would happen, the source stays as written: Escaping the
 * output instead could break actual template code next to it.
 */

import { findLiteralsCSS, findLiteralsJS, replaceCustomFragments, toFragment } from './fragments.js';
import { isThenable } from './utils.js';

/** @import { ProcessedOptions } from './options.js' */

/**
 * @typedef {{pairs: [string, string][], opener: RegExp, openerAll: RegExp, patterns: ReturnType<typeof toFragment>[]}} Delimiters
 *  Opening and closing delimiters; `opener` finds an opening one, `openerAll` all of them,
 *  overlapping ones included, and `patterns` holds custom fragments without literal delimiters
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
const RE_REGEXP_SPECIAL = /[\\^$.*+?()[\]{}|]/g;
// Patterns for what the defaults above cover (like the default for PHP)
const RE_PATTERN_COVERED = /^<(?:\\?%|\\\?)/;

// No opening delimiter is longer where text meets
const JUNCTION_LENGTH = 24;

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
    } else if (!RE_PATTERN_COVERED.test(pattern.source)) {
      others.push(fragment);
    }
  }
  const source = pairs.map(([open]) => open.replace(RE_REGEXP_SPECIAL, '\\$&')).join('|');
  return { pairs, opener: new RegExp(source), openerAll: new RegExp(`(?=${source})`, 'g'), patterns: others };
}

/**
 * @param {string} text
 * @param {Delimiters} delimiters
 */
function countOpeners(text, delimiters) {
  return delimiters.opener.test(text) ? text.match(delimiters.openerAll)?.length ?? 0 : 0;
}

/**
 * @param {string} text
 * @param {Delimiters} delimiters
 * @returns {string[]} What custom fragments without literal delimiters match
 */
function matchPatterns(text, delimiters) {
  /** @type {string[]} */
  const matches = [];
  if (delimiters.patterns.length) {
    replaceCustomFragments(text, delimiters.patterns, match => {
      matches.push(match.trim());
      return match;
    });
  }
  return matches;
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
  const count = countOpeners(output, delimiters);
  if (count && count > countOpeners(source, delimiters)) return true;
  const matches = matchPatterns(output, delimiters);
  if (!matches.length) return false;
  const known = new Set(matchPatterns(source, delimiters));
  return matches.some(match => !known.has(match));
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
 * As `formsDelimiters`, for markup in which code may have lost whitespace (`@media print { #a {`)
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 */
function formsDelimitersSpaced(source, output, delimiters) {
  return formsDelimiters(source, output, delimiters) &&
    formsDelimiters(source.replace(RE_SPACE, ''), output.replace(RE_SPACE, ''), delimiters);
}

/**
 * Escape the start of text that would form a template delimiter with the text it now follows
 * @param {string} before
 * @param {string} text
 * @param {Delimiters} delimiters
 * @returns {string}
 */
function escapeJunction(before, text, delimiters) {
  const end = before.slice(-JUNCTION_LENGTH);
  const start = text.slice(0, JUNCTION_LENGTH);
  return countOpeners(end + start, delimiters) > countOpeners(end, delimiters) + countOpeners(start, delimiters)
    ? `&#${text.charCodeAt(0)};${text.slice(1)}`
    : text;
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
 * delimiter, or the end of the literal
 * @param {string[]} literals
 * @param {Delimiters} delimiters
 * @param {(text: string) => string} decode
 * @returns {Set<string>}
 */
function findTemplateCode(literals, delimiters, decode) {
  const found = new Set();
  for (const literal of literals) {
    for (const match of matchPatterns(literal, delimiters)) found.add(decode(match));
    if (!delimiters.opener.test(literal)) continue;
    for (const [open, close] of delimiters.pairs) {
      let start = literal.indexOf(open);
      while (start !== -1) {
        const closeStart = literal.indexOf(close, start + open.length);
        const end = closeStart === -1 ? literal.length : closeStart + close.length;
        found.add(decode(literal.slice(start, end)));
        start = literal.indexOf(open, end);
      }
    }
  }
  return found;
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
      if (literals && literalsSource) {
        const known = findCode(literalsSource);
        if ([...findCode(literals)].every(code => known.has(code))) return output;
      }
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
  formsDelimitersSpaced,
  guardCodeMinifier
};