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
 * @typedef {{pairs: [string, string][], named: string[], opener: RegExp, reach: number, patterns: ReturnType<typeof toFragment>[], endsInSpace: boolean, key: string}} Delimiters
 * Opening and closing delimiters; `named` holds the opening ones of custom fragments,
 * `opener` finds an opening one, `reach` is how much of the text before other text may form
 * one with it, and `patterns` holds custom fragments without literal delimiters;
 * `endsInSpace` is whether any may end in whitespace, and `key` tells sets of them apart
 */

// What some template engines and server-side includes use, whether or not `ignoreCustomFragments`
// names it; what ordinary text and code hold, too (`$a`, `@a`, `{a}`), is for users to name.
// Opening delimiters decide, as closing ones have no meaning without them—except for `%>`, which
// EJS removes anywhere, joining what’s around it (`&%>lt;`), so it’s listed by itself.
//
// This is a convenience, not a guarantee (see SECURITY.md): Only add delimiters that ordinary
// text and code hardly hold, and that complete an engine’s coverage.
/** @type {[string, string][]} */
const pairsDefault = [
  ['<%', '%>'],
  ['%>', ''],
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
  ['!{', '}'],
  ['#[', ']'],
  ['@{', '}'],
  ['*{', '}'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['[%', '%]'],
  ['[#', ']'],
  ['[@', ']'],
  ['[=', ']']
];

// References to characters that template syntax may start with, whatever the engine; as HTML
// has no need for them, they’re likely there to escape such syntax
const RE_REFERENCE_SPECIAL = /&(?:#0*(?:33|35|36|64|91|123)(?!\d)|#x0*(?:21|23|24|40|5b|7b)(?![\da-f])|(?:commat|dollar|excl|lbrace|lbrack|lcub|lsqb|num)(?=;));?/i;
const RE_REFERENCES_SPECIAL = new RegExp(RE_REFERENCE_SPECIAL, 'gi');
const RE_REFERENCES_OR_SPECIAL = /&(?:#(?:\d+|x[\da-f]+)|[\da-z]+);?|[!#$@[{]/gi;

const MESSAGE_KEPT = 'Keeping CSS or JavaScript as written, as minifying would turn escaped text into template code';

const RE_LT = /</g;
const RE_SPACE = /\s+/g;
// What separates text and attribute values in SVG
const RE_SVG_BOUNDARY = /[<>"']/;
// Comments after an escape, which minifying removes
const RE_ESCAPE_COMMENTS = /(\\(?:[\da-f]{1,6}\s?|[^]))(?:\/\*[^]*?(?:\*\/|$))+/gi;
const fragmentStyle = toFragment(/<style[\s\S]*?<\/style>/);
const RE_REGEXP_SPECIAL = /[\\^$.*+?()[\]{}|]/g;
// Patterns starting with an opening delimiter from above (like the default for PHP),
// with nothing before their body that could match a closing one, and ending in one;
// digits after `{` would make for a quantifier
const RE_PATTERN_COVERED = /^(?:<(?:\\?[%#@]|\\\?)|\\?\{(?:\\?[{%#!]|\\\$)|(?:\\?[!#@]|\\[$*])\\?\{|\\?#\\\[|\\\[(?:\\?[%#@=]|\\[[(]))(?![?*{\d])(?:\\[$nrstw]|\[(?!\^)|[\w\t =|?:!()\]-])*(?:\[\\s\\S\]|\.|\[\^((?:\\[^]|[^\]\\])+)\])(?:[*+]|\{\d+,\d*\})(\??)((?:\\[^\w]|[%#!)}\]>])+)$/;
const RE_ESCAPE_PATTERN = /\\(?=[^\w])/g;

// How long matches of custom fragments without literal delimiters can’t be known,
// while looking at all text before would take quadratic time, so text following
// more than this is always escaped
const REACH_PATTERNS = 200;
// Character references and placeholders (for custom fragments and SVG text) escaping would break,
// and characters numeric references don’t stand for (`&#128;` is `€`)
const RE_UNESCAPABLE = /^(?:&#?\w+;?|[\x80-\x9f]|\s*u[\da-f]{32}\d+u[\da-f]{32}\t?|\/\*!u[\da-f]{32}\d+\*\/)+/;

/**
 * Find the default pair a custom fragment ends with, so that it matches nothing beyond it
 * @param {string} source
 */
function findCovering(source) {
  const [match, excluded = '', lazy, rawClose = ''] = RE_PATTERN_COVERED.exec(source) ?? [];
  if (match === undefined || hasTopLevelAlternation(source)) return undefined;
  const text = source.replace(RE_ESCAPE_PATTERN, '');
  const closePattern = rawClose.replace(RE_ESCAPE_PATTERN, '');
  // Other bodies run up to the last closing delimiter
  if (lazy !== '?' && ![...closePattern].some(char => excluded.includes(char))) return undefined;
  return pairsDefault.find(([open, close]) => close === closePattern && text.startsWith(open));
}

/**
 * @param {RegExp[]} [patterns] - `ignoreCustomFragments`
 * @returns {Delimiters}
 */
function createDelimiters(patterns = []) {
  const pairs = pairsDefault.slice();
  const named = [];
  const others = [];
  for (const pattern of patterns) {
    const fragment = toFragment(pattern);
    const covering = 'open' in fragment ? undefined : findCovering(pattern.source);
    if ('open' in fragment) {
      named.push(fragment.open);
      if (!pairs.some(([open, close]) => open === fragment.open && close === fragment.close)) {
        pairs.push([fragment.open, fragment.close]);
      }
    } else if (covering) {
      named.push(covering[0]);
    } else {
      others.push(fragment);
    }
  }
  const source = pairs.map(([open]) => open.replace(RE_REGEXP_SPECIAL, '\\$&')).join('|');
  const reach = Math.max(others.length ? REACH_PATTERNS : 0, ...pairs.map(([open]) => open.length - 1));
  return { pairs, named, opener: new RegExp(source), reach, patterns: others, endsInSpace: others.length > 0 || pairs.some(([open]) => /\s$/.test(open)), key: patterns.map(String).join() };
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
      formsDelimiters(source.replace(RE_SPACE, ''), output.replace(RE_SPACE, ''), delimiters)) ||
    (source.indexOf('\\') !== -1 &&
      revealsEscaped([source], [output], decodeEscapesCSS, (texts, decode) => findTemplateCode(texts, delimiters, decode)));
}

/**
 * Escape template delimiters in a value or text where all of them must come from escaped text,
 * or leave them where all of them must come from template code
 * @param {string} source
 * @param {string} output - With `&` and `<` escaped as needed
 * @param {Delimiters} delimiters
 * @param {(text: string) => string} decode
 * @returns {string | null} `null` if there’s no telling, or escaping isn’t possible
 */
function escapeDelimiters(source, output, delimiters, decode) {
  const holds = (/** @type {string} */ text) => delimiters.opener.test(text) || matchPatterns(text, delimiters).size > 0;
  if (!holds(output)) return output;
  if (holds(source)) {
    if (formsDelimiters(source, output, delimiters)) return null;
    const live = findTemplateCode([source], delimiters, decode);
    const all = findTemplateCode([decode(source)], delimiters);
    const code = findTemplateCode([output], delimiters, decode);
    return [...code.keys()].every(key => (live.get(key) ?? 0) >= Math.max(1, all.get(key) ?? 0)) ? output : null;
  }
  const escape = (/** @type {string} */ char) => char === '<' ? '&lt;' : `&#${char.codePointAt(0)};`;
  const escaped = replaceCustomFragments(
    output.replace(new RegExp(`(?=${delimiters.opener.source})[^&]`, 'gu'), escape),
    delimiters.patterns,
    match => match.replace(/[^\s&]/u, escape)
  );
  // Escaping can break character references, or have no reference to use
  return holds(escaped) || decode(escaped) !== decode(output) ? null : escaped;
}

/** @param {string} text */
function holdsSpecialReference(text) {
  return RE_REFERENCE_SPECIAL.test(text);
}

/**
 * Decode text except for references to characters that template syntax may start with
 * @param {string} text
 * @param {(text: string) => string} decode - Also escapes what needs to be
 */
function decodeAroundSpecial(text, decode) {
  let out = '';
  let position = 0;
  for (const match of text.matchAll(RE_REFERENCES_SPECIAL)) {
    const reference = match[0];
    // Without a semicolon, what’s decoded after it could become part of it
    out += decode(text.slice(position, match.index)) + reference + (reference.endsWith(';') ? '' : ';');
    position = match.index + reference.length;
  }
  return out + decode(text.slice(position));
}

/**
 * Escape characters again that the source only has as references
 * @param {string} source
 * @param {string} output - With `&` escaped as needed
 * @param {(text: string) => string} decode
 * @returns {string | null} `null` if the source also has them unescaped, so that there’s no telling
 */
function escapeSpecial(source, output, decode) {
  const escaped = new Set(Array.from(source.matchAll(RE_REFERENCES_SPECIAL), ([reference]) => decode(reference)));
  const isUnescaped = (/** @type {string} */ match) => escaped.has(match);
  const matches = new Set(output.match(RE_REFERENCES_OR_SPECIAL)?.filter(isUnescaped));
  if (!matches.size) return output;
  if (source.match(RE_REFERENCES_OR_SPECIAL)?.some(match => matches.has(match))) return null;
  return output.replace(RE_REFERENCES_OR_SPECIAL, match => isUnescaped(match) ? `&#${match.charCodeAt(0)};` : match);
}

/**
 * Escape the start of text that would form a template delimiter with the text it now follows,
 * or might, where that’s too long to tell
 * @param {string} before - As much of it as `reach` tells, and one more character if there is any
 * @param {string} text
 * @param {Delimiters} delimiters
 * @returns {string}
 */
function escapeJunction(before, text, delimiters) {
  const forms = (/** @type {string} */ after) => {
    const joined = before + after.slice(0, delimiters.reach);
    return delimiters.pairs.some(([open]) => {
      const start = joined.lastIndexOf(open, before.length - 1);
      return start !== -1 && start + open.length > before.length;
    }) || (delimiters.patterns.length > 0 &&
      holdsMore(matchPatterns(after, delimiters, identity, matchPatterns(before, delimiters)), matchPatterns(before + after, delimiters)));
  };
  if (!(delimiters.patterns.length && before.length > delimiters.reach) && !forms(text)) return text;
  const start = RE_UNESCAPABLE.exec(text)?.[0].length ?? 0;
  const code = text.codePointAt(start);
  const escaped = code === undefined ? text : `${text.slice(0, start)}&#${code};${text.slice(start + (code > 0xFFFF ? 2 : 1))}`;
  // Delimiters may end in what can’t be escaped, or hold references themselves, so something has
  // to separate them
  return forms(escaped) || formsDelimiters(text, escaped, delimiters) ? '<!---->' + text : escaped;
}

/**
 * Whether removing what separates two texts has them form an opening delimiter of a custom
 * fragment, or the end of a CDATA section
 * @param {string} before - As much of it as `reach` tells
 * @param {string} after
 * @param {Delimiters} delimiters
 */
function formsAcross(before, after, delimiters) {
  const { named, patterns } = delimiters;
  if (!before || !after) return false;
  const isSplit = (/** @type {string} */ part) => {
    for (let i = 1; i < part.length; i++) {
      if (before.endsWith(part.slice(0, i)) && after.startsWith(part.slice(i))) return true;
    }
    return false;
  };
  // One that the text after starts with is there already, as in `{` before `{{ a }}`
  if (isSplit(']]>') || named.some(open => !after.startsWith(open) && isSplit(open))) return true;
  if (!patterns.length) return false;
  return holdsMore(matchPatterns(after, delimiters, identity, matchPatterns(before, delimiters)), matchPatterns(before + after, delimiters));
}

/**
 * Write the end of a tag, which must not complete `%>` in a template
 * @param {string} text - The tag up to its `>`
 * @param {boolean | undefined} holdsTemplateCode
 */
function closeTag(text, holdsTemplateCode) {
  return text + (holdsTemplateCode && text.endsWith('%') ? ' >' : '>');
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
 * Whether escaped template code is gone where the same code is live, so that it may be
 * what was escaped: Counting live code alone doesn’t tell when the minifier also removed some
 * @param {string[]} before
 * @param {string[]} after
 * @param {(text: string) => string} decode
 * @param {(texts: string[], decode?: (text: string) => string) => Map<string, number>} find
 * @param {boolean} [joins] - Whether to also take what’s spread across texts as escaped
 */
function revealsEscaped(before, after, decode, find, joins = false) {
  const live = find(after, decode);
  if (!live.size) return false;
  const liveBefore = find(before, decode);
  const findAll = (/** @type {string[]} */ texts) => {
    const decoded = texts.map(decode);
    return find(joins ? [decoded.join('')] : decoded);
  };
  const all = findAll(after);
  const allBefore = findAll(before);
  for (const [key, count] of live) {
    const escapedBefore = (allBefore.get(key) ?? 0) - (liveBefore.get(key) ?? 0);
    if (escapedBefore > Math.max(0, (all.get(key) ?? 0) - count)) return true;
  }
  return false;
}

/**
 * Whether CSS has template delimiters its source doesn’t have outside of strings and URLs, as in
 * custom properties, where they’re only counted, as whitespace in template code may change
 * @param {string} source
 * @param {string} output
 * @param {Delimiters} delimiters
 */
function formsDelimitersInNames(source, output, delimiters) {
  // `<` before other characters, or `%>`, is nothing CSS uses
  if (delimiters.pairs.some(([open]) => (open.startsWith('<') || open === '%>') && countOf(output, open) > countOf(source, open))) return true;
  // Comments may have separated others, while whitespace doesn’t count, as in `.a\{ {`
  if (source.indexOf('/*') !== -1) {
    // Ordinary CSS holds `*{`, and `{#` without its closing delimiter (`@media print{#a{`)
    const pairs = delimiters.pairs.filter(([open]) => open !== '*{' && (open !== '{#' || output.indexOf('#}') !== -1));
    const others = { ...delimiters, pairs };
    if (formsDelimiters(source, output, others) &&
      formsDelimiters(source.replace(RE_SPACE, ''), output.replace(RE_SPACE, ''), others)) return true;
  }
  if (source.indexOf('\\') === -1) return false;
  return revealsEscaped([source], [output], css => decodeEscapesCSS(css.replace(RE_ESCAPE_COMMENTS, '$1')), ([css = '']) => {
    /** @type {Map<string, number>} */
    const counts = matchPatterns(css, delimiters, () => '');
    for (const [open] of delimiters.pairs) {
      const count = countOf(css, open);
      if (count) counts.set(open, count);
    }
    return counts;
  });
}

/**
 * Whether minified code holds template code in strings, regular expressions, and the like that its
 * source doesn’t; anywhere else, code may well hold the same characters (`[[1,2]]`, `class{#a}`),
 * but nothing escaped
 * @param {string} source
 * @param {unknown} output - Anything but a string, from a minifier of one’s own, passes
 * @param {Delimiters} delimiters
 * @returns {boolean}
 */
function formsTemplateCodeCSS(source, output, delimiters) {
  if (typeof output !== 'string' || output === source || !mayHoldTemplateCode(output, delimiters)) return false;
  const find = createLiteralSearch(delimiters);
  const literals = findLiteralsCSS(output);
  const literalsSource = findLiteralsCSS(source);
  return holdsMore(find(literalsSource, decodeEscapesCSS), find(literals, decodeEscapesCSS)) ||
    revealsEscaped(literalsSource, literals, decodeEscapesCSS, find) ||
    formsDelimitersInNames(source, output, delimiters);
}

/**
 * As `formsTemplateCodeCSS`, for JavaScript, also true where it can’t be told as the code
 * doesn’t parse
 * @param {string} source
 * @param {unknown} output - Anything but a string, from a minifier of one’s own, passes
 * @param {Delimiters} delimiters
 * @param {boolean} [inline] - Whether the code is an event handler
 * @param {boolean} [isModule]
 * @returns {Promise<boolean>}
 */
async function formsTemplateCodeJS(source, output, delimiters, inline = false, isModule = false) {
  if (typeof output !== 'string' || output === source || !mayHoldTemplateCode(output, delimiters)) return false;
  const find = createLiteralSearch(delimiters);
  const literals = await findLiteralsJS(output, inline, isModule);
  if (literals && !find(literals, decodeEscapesJS).size) return false;
  const literalsSource = await findLiteralsJS(source, inline, isModule);
  return !literals || !literalsSource || holdsMore(find(literalsSource, decodeEscapesJS), find(literals, decodeEscapesJS)) ||
    revealsEscaped(literalsSource, literals, decodeEscapesJS, find) ||
    revealsEscaped(literalsSource, literals, decodeEscapesJS, find, true);
}

/**
 * @param {string} code
 * @param {Delimiters} delimiters
 */
function mayHoldTemplateCode(code, delimiters) {
  return delimiters.opener.test(code) || delimiters.patterns.length > 0;
}

/** @param {Delimiters} delimiters */
function createLiteralSearch(delimiters) {
  return (/** @type {string[]} */ literals, /** @type {((text: string) => string) | undefined} */ decode) =>
    findTemplateCode(literals, delimiters, decode);
}

/**
 * Have a code minifier return its input where the output would turn escaped text into template code
 * @template {ProcessedOptions['minifyCSS'] | ProcessedOptions['minifyJS']} T
 * @param {T} minify
 * @param {boolean} isJS
 * @param {ProcessedOptions} options
 * @returns {T}
 */
function guardCodeMinifier(minify, isJS, options) {
  const settle = (/** @type {string} */ source, /** @type {unknown} */ output, /** @type {boolean} */ forms) => {
    if (!forms) return output;
    options.log(MESSAGE_KEPT);
    return source;
  };
  const check = (/** @type {string} */ source, /** @type {unknown} */ output, /** @type {any[]} */ args) => isJS
    // `args` are the inline and module flags `minifyJS` is called with
    ? formsTemplateCodeJS(source, output, options.delimiters, Boolean(args[0]), Boolean(args[1])).then(forms => settle(source, output, forms))
    : settle(source, output, formsTemplateCodeCSS(source, output, options.delimiters));
  return /** @type {T} */ ((/** @type {string} */ source, /** @type {any[]} */ ...args) => {
    const result = /** @type {Function} */ (minify)(source, ...args);
    return isThenable(result) ? Promise.resolve(result).then(output => check(source, output, args)) : check(source, result, args);
  });
}

export {
  MESSAGE_KEPT,
  closeTag,
  createDelimiters,
  decodeAroundSpecial,
  escapeDelimiters,
  escapeJunction,
  escapeSpecial,
  formsAcross,
  formsDelimiters,
  formsDelimitersEscaped,
  formsTemplateCode,
  formsTemplateCodeJS,
  formsTemplateCodeSVG,
  guardCodeMinifier,
  holdsSpecialReference
};