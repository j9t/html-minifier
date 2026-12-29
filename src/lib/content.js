/**
 * CSS and script content wrapping for minification
 */

import {
  RE_CHARACTER_INVALID,
  RE_ESCAPE_LT,
  RE_FALLBACK_END,
  RE_STYLE_END,
  jsonScriptTypes
} from './constants.js';
import { isExecutableScript } from './attributes.js';
import { formsDelimitersEscaped } from './delimiters.js';
import { isJSON } from './fragments.js';
import { findAttr, findTagEnd } from './utils.js';
import { trimWhitespace } from './whitespace.js';

/** @import { ProcessedOptions } from './options.js' */

/**
 * Escape characters HTML doesn’t allow, which minifiers write in place of their escapes. Where the
 * source has any as such, they stay, as they may be where an escape means something else.
 * @param {string} output
 * @param {string} source
 * @param {'css' | 'js' | 'json'} language
 * @returns {string}
 */
function escapeInvalidCharacters(output, source, language) {
  if (output.search(RE_CHARACTER_INVALID) === -1 || source.search(RE_CHARACTER_INVALID) !== -1) {
    return output;
  }
  return output.replace(RE_CHARACTER_INVALID, character => {
    // Only from a `preamble`, where it may be whitespace or in a string,
    // so neither an escape nor a space is safe
    if (language === 'js' && character === '\v') return character;
    if (language === 'css') return `\\${character.codePointAt(0)?.toString(16)} `;
    // By code unit, as not every escape takes a code point
    return character.split('').map(unit => {
      const hex = unit.charCodeAt(0).toString(16);
      return language === 'js' && hex.length < 3 ? '\\x' + hex.padStart(2, '0') : '\\u' + hex.padStart(4, '0');
    }).join('');
  });
}

// CSS processing

// Give bare declarations and media queries a parseable context for CSS minifiers
/**
 * @param {string} text
 * @param {string} [type]
 */
function wrapCSS(text, type) {
  switch (type) {
    case 'inline':
      return '*{' + text + '}';
    case 'media':
      return '@media ' + text + '{a{top:0}}';
    default:
      return text;
  }
}

/**
 * @param {string} text
 * @param {string} [type]
 */
function unwrapCSS(text, type) {
  let matches;
  switch (type) {
    case 'inline':
      matches = text.match(/^\*\{([\s\S]*)\}$/);
      break;
    case 'media':
      matches = text.match(/^@media ([\s\S]*?)(?<!\s)\s*{[\s\S]*}$/);
      break;
  }
  return matches ? matches[1] ?? text : text;
}

// Script processing

/** @param {number} code */
function isJsonWhitespace(code) {
  return code === 32 || code === 10 || code === 13 || code === 9;
}

// Remove whitespace between tokens of valid JSON in one pass, copying strings as written
// unless they hold escapes (re-serialized to shorten them, except where that would write
// template delimiters) or `<` (escaped)
/**
 * @param {string} text
 * @param {ProcessedOptions['delimiters']} delimiters
 */
function stripJsonWhitespace(text, delimiters) {
  const length = text.length;
  let out = '';
  let start = 0;
  let i = 0;
  while (i < length) {
    const code = text.charCodeAt(i);
    if (code === 34) { // `"`
      let end = i + 1;
      let hasEscape = false;
      let hasLt = false;
      while (end < length) {
        const c = text.charCodeAt(end);
        if (c === 34) break;
        if (c === 92) { // `\`
          hasEscape = true;
          end += 2;
          continue;
        }
        if (c === 60) hasLt = true; // `<`
        end++;
      }
      if (hasEscape || hasLt) {
        let string = text.slice(i, end + 1);
        if (hasEscape) {
          const serialized = escapeInvalidCharacters(JSON.stringify(JSON.parse(string)), string, 'json');
          if (!formsDelimitersEscaped(string, serialized, delimiters)) string = serialized;
        }
        out += text.slice(start, i) + string.replace(RE_ESCAPE_LT, '\\u003C');
        start = end + 1;
      }
      i = end + 1;
    } else if (isJsonWhitespace(code)) {
      out += text.slice(start, i);
      do i++;
      while (i < length && isJsonWhitespace(text.charCodeAt(i)));
      start = i;
    } else {
      i++;
    }
  }
  return out + text.slice(start);
}

// Minify JSON script content, keeping `<` escaped—parsing only validates,
// as serializing the parsed value would change some values (e.g., large numbers)
/**
 * Minify JSON around `htmlmin:ignore` blocks, unless these start or end strings or escapes
 * @param {string} text
 * @param {ProcessedOptions} options
 * @param {{marker: string, contents: string[]}} ignored
 */
function minifyJsonIgnoring(text, options, { marker, contents }) {
  const pattern = new RegExp('<!--' + marker + '(\\d+)-->', 'g');
  JSON.parse(text.replace(pattern, (_match, index) => contents[+index] ?? ''));

  const splitsEscape = new RegExp('\\\\(?:u[\\da-f]{0,3})?<!--' + marker, 'i').test(text);
  const masked = text.replace(pattern, (_match, index) => {
    const content = contents[+index] ?? '';
    // Without these, content can’t start or end a string, so a digit can stand for it anywhere;
    // with them, it has to be values, for which `"0"` isn’t valid within a string
    if (!/["\\]/.test(content)) return '0';
    return isJSON('[' + content + ']') ? '"0"' : '\0'; // Valid nowhere
  });
  if (splitsEscape || !isJSON(masked)) {
    options.log('Keeping JSON as written, as minifying could break an `htmlmin:ignore` block');
    return text;
  }
  return stripJsonWhitespace(text, options.delimiters).replaceAll('\\u003C!--' + marker, '<!--' + marker);
}

/**
 * @param {string} text
 * @param {ProcessedOptions} options
 * @param {{marker: string, contents: string[]}} [ignored] - `htmlmin:ignore` placeholders
 */
function minifyJson(text, options, ignored) {
  try {
    if (ignored && text.includes(ignored.marker)) return minifyJsonIgnoring(text, options, ignored);
    JSON.parse(text);
    return stripJsonWhitespace(text, options.delimiters);
  }
  catch (err) {
    if (!options.continueOnMinifyError) {
      throw err;
    }
    options.log(err);
    return text;
  }
}

function isJsonScriptType(attrValue = '') {
  return jsonScriptTypes.has(trimWhitespace(attrValue.split(';', 1)[0] ?? '').toLowerCase());
}

/** @param {Array<{name: string, value?: string}>} attrs */
function hasJsonScriptType(attrs) {
  return isJsonScriptType(findAttr(attrs, 'type')?.value);
}

// Whether content would end the `script` or `style` element holding it (or, for `style`,
// a fallback element like `noscript` around it), or, by way of `<script` after an open
// `<!--`, keep a `script` element from ending at its end tag
// https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements
/**
 * @param {string} content
 * @param {string} tag
 */
function breaksRawText(content, tag) {
  if (tag !== 'script') {
    return content.search(RE_STYLE_END) !== -1;
  }
  if (content.search(RE_SCRIPT_END) !== -1) {
    return true;
  }
  let start = 0;
  while ((start = content.indexOf('<!--', start)) !== -1) {
    // The dashes of `<!--` may be those of `-->`, too (`<!-->`)
    const end = content.indexOf('-->', start + 2);
    if (/<script[\s/>]/i.test(content.slice(start, end === -1 ? undefined : end))) {
      return true;
    }
    if (end === -1) {
      return false;
    }
    start = end + 3;
  }
  return false;
}

/**
 * @param {string} text
 * @param {ProcessedOptions} options
 * @param {string} tag
 * @param {Array<{name: string, value?: string | undefined}>} currentAttrs
 * @param {Function} minifyHTML
 * @param {boolean} insideFallback - Whether an element around it, like `noscript`, ends at its end tag here, too
 * @param {((text: string) => string) | undefined} toSource - Puts back what placeholders stand for
 * @param {{marker: string, contents: string[]}} [ignored] - `htmlmin:ignore` placeholders
 */
async function processScript(text, options, tag, currentAttrs, minifyHTML, insideFallback, toSource, ignored) {
  const type = findAttr(currentAttrs, 'type')?.value;
  if (tag === 'script' && isJsonScriptType(type)) {
    return options.minifyJSON ? minifyJson(text, options, ignored) : text;
  }
  if (options.processScripts && type && options.processScripts.indexOf(type) > -1) {
    // Minifying may decode what the template escapes for the element around it;
    // placeholders are put back, as what the markup holds is read with its own
    const minified = await minifyHTML(toSource ? toSource(text) : text, options);
    return breaksRawText(minified, tag) || (insideFallback && minified.search(RE_FALLBACK_END) !== -1) ? text : minified;
  }
  return text;
}

// A `script` element is walked in three steps rather than matched by one pattern—
// a pattern spanning the whole element rescans the same text for every candidate
// tag, which turns markup repeating `<script` or `</script` into a quadratic scan
const RE_SCRIPT_START = /<script\b/gi;
// A tag name ends at whitespace, a slash, or the closing bracket, so `</scriptx>` names a
// different element and leaves the body running, as it does for the parser
const RE_SCRIPT_END = /<\/script(?=[\s/>])/gi;
const RE_TYPE_ATTRIBUTE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const RE_LANGUAGE_ATTRIBUTE = /(?:^|\s)language\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/**
 * Collects the bodies of executable inline scripts, in document order, so they can be
 * minified as one batch ahead of the parse. Duplicates are dropped: The minifier is
 * content-keyed, so the same body only needs dispatching once.
 * @param {string} html
 * @returns {Array<{code: string, isModule: boolean}>}
 */
function extractScriptBodies(html) {
  /** @type {Array<{code: string, isModule: boolean}>} */
  const bodies = [];
  const seen = new Set();

  RE_SCRIPT_START.lastIndex = 0;
  let startTag;
  while ((startTag = RE_SCRIPT_START.exec(html))) {
    const tagEnd = findTagEnd(html, RE_SCRIPT_START.lastIndex);
    if (tagEnd === -1) {
      break;
    }
    // Script content is raw text, so the body runs to the first `</script`—
    // no nesting to account for
    RE_SCRIPT_END.lastIndex = tagEnd + 1;
    const endTag = RE_SCRIPT_END.exec(html);
    if (!endTag) {
      break;
    }
    const closeEnd = html.indexOf('>', RE_SCRIPT_END.lastIndex);
    if (closeEnd === -1) {
      break;
    }
    // Resuming past the element is what keeps every character visited once
    RE_SCRIPT_START.lastIndex = closeEnd + 1;

    const code = html.slice(tagEnd + 1, endTag.index);
    // Whitespace-only and external scripts carry no work the minifier would do
    if (!code.trim()) {
      continue;
    }

    const tagAttrs = html.slice(startTag.index + '<script'.length, tagEnd);
    /** @type {Array<{name: string, value: string}>} */
    const attrs = [];
    for (const [name, pattern] of /** @type {Array<[string, RegExp]>} */ ([['type', RE_TYPE_ATTRIBUTE], ['language', RE_LANGUAGE_ATTRIBUTE]])) {
      const match = pattern.exec(tagAttrs);
      if (match) {
        attrs.push({ name, value: match[1] ?? match[2] ?? match[3] ?? '' });
      }
    }
    if (!isExecutableScript('script', attrs) || hasJsonScriptType(attrs)) {
      continue;
    }

    // Module and classic scripts minify differently, so identical bodies in the two
    // modes stay separate entries
    const isModule = attrs[0]?.name === 'type' && trimWhitespace(attrs[0].value).toLowerCase() === 'module';
    const key = (isModule ? 'm|' : '|') + code;
    if (!seen.has(key)) {
      seen.add(key);
      bodies.push({ code, isModule });
    }
  }

  return bodies;
}

export {
  escapeInvalidCharacters,

  // CSS
  wrapCSS,
  unwrapCSS,

  // Scripts
  hasJsonScriptType,
  extractScriptBodies,
  processScript
};