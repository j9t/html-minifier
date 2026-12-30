/*
 * HTML Parser By John Resig (ejohn.org)
 * Modified by Juriy “kangax” Zaytsev and Jens Oliver Meiert
 * Original code by Erik Arvidsson, Mozilla Public License
 * http://erik.eae.net/simplehtmlparser/simplehtmlparser.js
 */

import { findAttr, isThenable, isQuirksDoctype, embedSource, lowercase, matchCommentEnd } from './lib/utils.js';
import { endlessRawTextElements, escapableRawTextElements, fallbackElements, formattingElements, genericRawTextElements, processingInstructionTag, RE_HTML_ENCODING, RE_WS_ONLY } from './lib/constants.js';
import { isAsciiWhitespace } from './lib/whitespace.js';

/** @import { HTMLAttribute } from './lib/attributes.js' */

/**
 * `start`, `chars`, and `comment` return `undefined` when their work needs no `await`
 * and a Promise when it does; the parse loop awaits only what it gets back. `end`,
 * `processingInstruction`, `doctype`, and `strayEnd` never suspend. `start` is
 * synchronous wherever it is passed no attributes, which is what keeps the calls
 * inside `parseEndTag` synchronous. `chars` is told by its sixth argument when
 * the text is all an SVG `script` or `style` element holds, and so its source.
 * @typedef {{
 *   start?: Function,
 *   end?: Function,
 *   chars?: Function,
 *   comment?: Function,
 *   processingInstruction?: Function,
 *   doctype?: Function,
 *   strayEnd?: Function,
 *   warn?: Function | undefined,
 *   parseError?: Function | undefined,
 *   continueOnParseError?: boolean | undefined,
 *   partialMarkup?: boolean | undefined,
 *   noQuirksMode?: boolean | undefined,
 *   wantsNextTag?: boolean | undefined,
 *   toSource?: ((text: string) => string) | undefined,
 *   selfClosingSlash?: boolean | undefined,
 *   customAttrSurround?: RegExp[][] | undefined,
 *   customAttrAssign?: RegExp[] | undefined
 * }} HTMLParserHandler
 */

/**
 * `written` is all that stands between name and end of a tag that is to be kept as written
 * @typedef {{tagName: string, lowerTagName: string, attrs: Array<Array<string | undefined>>, advance: number, unarySlash?: string, written?: string}} StartTagMatch
 */

/*
 * Use like so:
 *
 * HTMLParser(htmlString, {
 *   start: function(tag, attrs, unary) {},
 *   end: function(tag) {},
 *   chars: function(text) {},
 *   comment: function(text) {}
 * });
 */

// Regular expressions for parsing tags and attributes, where only the whitespace of HTML separates:
// Browsers read what else `\s` matches as part of names
const singleAttrIdentifier = /([^ \t\n\f\r"'<>/=]+)/;
// Lenient attribute name pattern for `continueOnParseError`:
// Quotes in names are parse errors that browsers keep in the name
const singleAttrIdentifierLenient = /([^ \t\n\f\r<>/=]+)/;
const singleAttrAssigns = [/=/];
const singleAttrValues = [
  // Repeated closing quotes go with the value, unless they run into a name, which they then start
  /"([^"]*)"(?:"+(?![^ \t\n\f\r/>]))?/.source,
  /'([^']*)'(?:'+(?![^ \t\n\f\r/>]))?/.source,
  // Attr value, no quotes (strict: excludes `=` per HTML spec)
  /([^ \t\n\f\r"'`=<>]+)/.source
];
// Lenient unquoted value pattern for `continueOnParseError`: Allows `<`, `=`, backticks, and quotes
// per HTML error-recovery rules (all are parse errors in unquoted-attribute-value state but
// appended to the value), other than a quote at the start, which opens a quoted value
const singleAttrValueLenientUnquoted = /([^ \t\n\f\r"'>][^ \t\n\f\r>]*)/.source;
// The characters the lenient pattern takes in beyond the strict one, each a parse error
const RE_UNQUOTED_VALUE_ERROR = /[<=`"']/;
const RE_ATTR_NAME_QUOTE = /["']/;
// An attribute name and `=`, for reading a quoted value too long for the attribute pattern
const RE_ATTR_NAME_ASSIGN = /^[ \t\n\f\r]*([^ \t\n\f\r"'<>/=]+)[ \t\n\f\r]*=[ \t\n\f\r]*/;
// The rest of an unquoted value, strict and lenient, as one character class read in a single
// pass from where the attribute window cut the value short
const RE_UNQUOTED_VALUE_REST = new RegExp(/** @type {string} */ (singleAttrValues[2]).slice(1, -2) + '*', 'y');
const RE_UNQUOTED_VALUE_REST_LENIENT = /[^ \t\n\f\r>]*/y;
// https://www.w3.org/TR/1999/REC-xml-names-19990114/#NT-QName
const qnameCapture = (function () {
  // https://www.npmjs.com/package/ncname
  const combiningChar = '\u0300-\u0345\u0360\u0361\u0483-\u0486\u0591-\u05A1\u05A3-\u05B9\u05BB-\u05BD\u05BF\u05C1\u05C2\u05C4\u064B-\u0652\u0670\u06D6-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0901-\u0903\u093C\u093E-\u094D\u0951-\u0954\u0962\u0963\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB-\u09CD\u09D7\u09E2\u09E3\u0A02\u0A3C\u0A3E-\u0A42\u0A47\u0A48\u0A4B-\u0A4D\u0A70\u0A71\u0A81-\u0A83\u0ABC\u0ABE-\u0AC5\u0AC7-\u0AC9\u0ACB-\u0ACD\u0B01-\u0B03\u0B3C\u0B3E-\u0B43\u0B47\u0B48\u0B4B-\u0B4D\u0B56\u0B57\u0B82\u0B83\u0BBE-\u0BC2\u0BC6-\u0BC8\u0BCA-\u0BCD\u0BD7\u0C01-\u0C03\u0C3E-\u0C44\u0C46-\u0C48\u0C4A-\u0C4D\u0C55\u0C56\u0C82\u0C83\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5\u0CD6\u0D02\u0D03\u0D3E-\u0D43\u0D46-\u0D48\u0D4A-\u0D4D\u0D57\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EB9\u0EBB\u0EBC\u0EC8-\u0ECD\u0F18\u0F19\u0F35\u0F37\u0F39\u0F3E\u0F3F\u0F71-\u0F84\u0F86-\u0F8B\u0F90-\u0F95\u0F97\u0F99-\u0FAD\u0FB1-\u0FB7\u0FB9\u20D0-\u20DC\u20E1\u302A-\u302F\u3099\u309A';
  const digit = '0-9\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF\u0B66-\u0B6F\u0BE7-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\u0E50-\u0E59\u0ED0-\u0ED9\u0F20-\u0F29';
  const extender = '\xB7\u02D0\u02D1\u0387\u0640\u0E46\u0EC6\u3005\u3031-\u3035\u309D\u309E\u30FC-\u30FE';
  const letter = 'A-Za-z\xC0-\xD6\xD8-\xF6\xF8-\u0131\u0134-\u013E\u0141-\u0148\u014A-\u017E\u0180-\u01C3\u01CD-\u01F0\u01F4\u01F5\u01FA-\u0217\u0250-\u02A8\u02BB-\u02C1\u0386\u0388-\u038A\u038C\u038E-\u03A1\u03A3-\u03CE\u03D0-\u03D6\u03DA\u03DC\u03DE\u03E0\u03E2-\u03F3\u0401-\u040C\u040E-\u044F\u0451-\u045C\u045E-\u0481\u0490-\u04C4\u04C7\u04C8\u04CB\u04CC\u04D0-\u04EB\u04EE-\u04F5\u04F8\u04F9\u0531-\u0556\u0559\u0561-\u0586\u05D0-\u05EA\u05F0-\u05F2\u0621-\u063A\u0641-\u064A\u0671-\u06B7\u06BA-\u06BE\u06C0-\u06CE\u06D0-\u06D3\u06D5\u06E5\u06E6\u0905-\u0939\u093D\u0958-\u0961\u0985-\u098C\u098F\u0990\u0993-\u09A8\u09AA-\u09B0\u09B2\u09B6-\u09B9\u09DC\u09DD\u09DF-\u09E1\u09F0\u09F1\u0A05-\u0A0A\u0A0F\u0A10\u0A13-\u0A28\u0A2A-\u0A30\u0A32\u0A33\u0A35\u0A36\u0A38\u0A39\u0A59-\u0A5C\u0A5E\u0A72-\u0A74\u0A85-\u0A8B\u0A8D\u0A8F-\u0A91\u0A93-\u0AA8\u0AAA-\u0AB0\u0AB2\u0AB3\u0AB5-\u0AB9\u0ABD\u0AE0\u0B05-\u0B0C\u0B0F\u0B10\u0B13-\u0B28\u0B2A-\u0B30\u0B32\u0B33\u0B36-\u0B39\u0B3D\u0B5C\u0B5D\u0B5F-\u0B61\u0B85-\u0B8A\u0B8E-\u0B90\u0B92-\u0B95\u0B99\u0B9A\u0B9C\u0B9E\u0B9F\u0BA3\u0BA4\u0BA8-\u0BAA\u0BAE-\u0BB5\u0BB7-\u0BB9\u0C05-\u0C0C\u0C0E-\u0C10\u0C12-\u0C28\u0C2A-\u0C33\u0C35-\u0C39\u0C60\u0C61\u0C85-\u0C8C\u0C8E-\u0C90\u0C92-\u0CA8\u0CAA-\u0CB3\u0CB5-\u0CB9\u0CDE\u0CE0\u0CE1\u0D05-\u0D0C\u0D0E-\u0D10\u0D12-\u0D28\u0D2A-\u0D39\u0D60\u0D61\u0E01-\u0E2E\u0E30\u0E32\u0E33\u0E40-\u0E45\u0E81\u0E82\u0E84\u0E87\u0E88\u0E8A\u0E8D\u0E94-\u0E97\u0E99-\u0E9F\u0EA1-\u0EA3\u0EA5\u0EA7\u0EAA\u0EAB\u0EAD\u0EAE\u0EB0\u0EB2\u0EB3\u0EBD\u0EC0-\u0EC4\u0F40-\u0F47\u0F49-\u0F69\u10A0-\u10C5\u10D0-\u10F6\u1100\u1102\u1103\u1105-\u1107\u1109\u110B\u110C\u110E-\u1112\u113C\u113E\u1140\u114C\u114E\u1150\u1154\u1155\u1159\u115F-\u1161\u1163\u1165\u1167\u1169\u116D\u116E\u1172\u1173\u1175\u119E\u11A8\u11AB\u11AE\u11AF\u11B7\u11B8\u11BA\u11BC-\u11C2\u11EB\u11F0\u11F9\u1E00-\u1E9B\u1EA0-\u1EF9\u1F00-\u1F15\u1F18-\u1F1D\u1F20-\u1F45\u1F48-\u1F4D\u1F50-\u1F57\u1F59\u1F5B\u1F5D\u1F5F-\u1F7D\u1F80-\u1FB4\u1FB6-\u1FBC\u1FBE\u1FC2-\u1FC4\u1FC6-\u1FCC\u1FD0-\u1FD3\u1FD6-\u1FDB\u1FE0-\u1FEC\u1FF2-\u1FF4\u1FF6-\u1FFC\u2126\u212A\u212B\u212E\u2180-\u2182\u3007\u3021-\u3029\u3041-\u3094\u30A1-\u30FA\u3105-\u312C\u4E00-\u9FA5\uAC00-\uD7A3';
  const ncname = '[' + letter + '_][' + letter + digit + '\\.\\-_' + combiningChar + extender + ']*';
  return '((?:' + ncname + '\\:)?' + ncname + ')';
})();
// A `<` browsers read as the start of a start or end tag
const RE_TAG_START = /^<\/?[a-z]/i;
// …or of a tag, comment, or doctype
const RE_MARKUP_START = /^<(?:\/?[a-z]|!)/i;
// Markup past the start of the input
const RE_MARKUP_WITHIN = /<(?:\/|!|[a-z])/i;
// The rest of an attribute name the attribute window cut short
const RE_ATTR_NAME_REST = /[^ \t\n\f\r<>/=]*/y;
const RE_ASSIGN_IGNORE = /=\s*<!-- htmlmin:ignore -->/;
const RE_ATTR_NAME_END = /[ \t\n\f\r/>=]/;

/**
 * Find the `>` that ends a start or end tag for browsers, where only a quote right after a `=`
 * opens a value
 * https://html.spec.whatwg.org/multipage/parsing.html#before-attribute-name-state
 * @param {string} html
 * @param {number} pos - Position of the `<`
 * @returns {number} -1 if nothing ends it
 */
function findTagTextEnd(html, pos) {
  const { length } = html;
  const skip = (/** @type {RegExp} */ pattern, /** @type {boolean} */ matching) => {
    while (pos < length && pattern.test(html[pos] ?? '') === matching) pos++;
  };
  pos += 2;
  skip(/[ \t\n\f\r/>]/, false);
  while (pos < length) {
    skip(/[ \t\n\f\r/]/, true);
    if (html[pos] === '>') return pos;
    // A name may start with a `=`
    pos++;
    skip(RE_ATTR_NAME_END, false);
    skip(/[ \t\n\f\r]/, true);
    if (html[pos] !== '=') continue;
    pos++;
    skip(/[ \t\n\f\r]/, true);
    const quote = html[pos];
    if (quote === '"' || quote === "'") {
      const end = html.indexOf(quote, pos + 1);
      if (end === -1) return -1;
      pos = end + 1;
    } else {
      skip(/[ \t\n\f\r>]/, false);
    }
  }
  return -1;
}

// Empty elements
const empty = new Set(['area', 'base', 'basefont', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

// Elements that you can, intentionally, leave open (and which close themselves)
const closeSelf = new Set(['colgroup', 'dd', 'dt', 'li', 'option', 'p', 'td', 'tfoot', 'th', 'thead', 'tr', 'source']);

// Special elements (can contain anything)
const special = new Set(['script', 'style']);

// Where a CDATA section starts and ends, which holds text in foreign content
const cdataOpen = '<![CDATA[';
const cdataClose = ']]>';

// Elements whose children are HTML rather than foreign content, each only in
// the namespace it belongs to (`annotation-xml` is one, too, but only for some
// `encoding` values, so it is checked separately)
// https://html.spec.whatwg.org/multipage/parsing.html#html-integration-point
const svgIntegrationPoints = new Set(['foreignobject', 'desc', 'title']);
const mathIntegrationPoints = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);

// Start tags that close foreign content and are read as HTML (`font` only with
// `color`, `face`, or `size`)
// https://html.spec.whatwg.org/multipage/parsing.html#parsing-main-inforeign
const breaksOutOfForeignContent = new Set(['b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var']);
const RE_FONT_BREAKOUT_ATTR = /^(?:color|face|size)$/i;

// Elements that end the scope an open `p` is looked for in
// https://html.spec.whatwg.org/multipage/parsing.html#has-an-element-in-button-scope
const buttonScopeBoundaries = new Set(['applet', 'button', 'caption', 'html', 'marquee', 'object', 'table', 'td', 'template', 'th']);
// Start tags that close an open `p` (other start tags, like `meta` or `style`, go in it, or are
// ignored, like `td` outside a table)
// https://html.spec.whatwg.org/multipage/parsing.html#parsing-main-inbody
const closesP = new Set(['address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'listing', 'main', 'menu', 'nav', 'ol', 'p', 'plaintext', 'pre', 'search', 'section', 'summary', 'table', 'ul', 'xmp']);

const tableSectionElements = new Set(['tbody', 'tfoot', 'thead']);
const tablePartElements = new Set([...tableSectionElements, 'td', 'th', 'tr']);

// Elements that end the scope a formatting element’s end tag looks for it in,
// and those that make it leave the elements inside it open
// https://html.spec.whatwg.org/multipage/parsing.html#has-an-element-in-scope
const formattingScopeBoundaries = new Set(['applet', 'caption', 'html', 'marquee', 'object', 'table', 'td', 'template', 'th']);
// https://html.spec.whatwg.org/multipage/parsing.html#special
const specialElements = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'button', 'center', 'colgroup', 'dd', 'details', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'iframe', 'li', 'listing', 'main', 'menu', 'nav', 'noembed', 'noframes', 'noscript', 'ol', 'p', 'plaintext', 'pre', 'script', 'search', 'section', 'select', 'style', 'summary', 'tbody', 'textarea', 'tfoot', 'thead', 'title', 'tr', 'ul', 'xmp']);

// End tags browsers ignore unless the element is in scope, which ends at the boundaries below, at
// `button` for `p`, and at `ol` and `ul` for `li`. Cells and captions are left out, as they’re
// only open within a `table` that ends the scope anyway, and `form`, whose end tag has an effect
// even where it’s ignored (see `closeForm`).
// https://html.spec.whatwg.org/multipage/parsing.html#parsing-main-inbody
const scopedEndTagElements = new Set(['address', 'applet', 'article', 'aside', 'blockquote', 'button', 'center', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'li', 'listing', 'main', 'marquee', 'menu', 'nav', 'object', 'ol', 'p', 'pre', 'search', 'section', 'summary', 'ul']);
const endTagScopeBoundaries = new Set(['applet', 'html', 'marquee', 'object', 'table', 'template']);
// https://html.spec.whatwg.org/multipage/parsing.html#generate-implied-end-tags
const impliedEndTagElements = new Set(['dd', 'dt', 'li', 'optgroup', 'option', 'p', 'rb', 'rp', 'rt', 'rtc']);

const isSpecialOrBoundary = (/** @type {string} */ lowerTag) => specialElements.has(lowerTag) || formattingScopeBoundaries.has(lowerTag);

// A tag name ends at whitespace, a slash, or the closing bracket, so `</scriptx>` names a
// different element and does not end this one. (`NaN` past the end of the input.)
const endsTagName = (/** @type {number} */ code) =>
  code === 62 || code === 32 || code === 47 || code === 10 || code === 9 || code === 13 || code === 12 || code !== code;

// Fast path for tag names
/**
 * @param {string} html
 * @param {number} start - Position of the first name character (after `<` or `</`)
 * @returns {number} Name length from `start`, or -1 to fall back to the qname regex
 */
function scanAsciiTagName(html, start) {
  const first = html.charCodeAt(start);
  // First char: Letter or `_` (as for ncname)
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
    return -1;
  }
  let i = start + 1;
  for (;;) {
    const code = html.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 45 || code === 46) {
      i++;
    } else if (code === 58 || code >= 128) { // `:` or non-ASCII
      return -1;
    } else {
      return i - start;
    }
  }
}

/**
 * @param {string} text - The input the tag stands in
 * @param {number} pos - Position of the `<`
 * @returns {number} Position of the `>` that ends the tag, or -1 where none does
 */
function findEndTagClose(text, pos) {
  const close = text.indexOf('>', pos);
  // Only a quoted attribute value can hold a `>` that doesn’t end the tag
  for (let index = pos; index < close; index++) {
    const code = text.charCodeAt(index);
    if (code === 34 || code === 39) {
      return findTagTextEnd(text, pos);
    }
  }
  return close;
}

/**
 * @param {string} text - The input from the start of the content on
 * @param {string} tag - Lowercase element name
 * @returns {{content: string, length: number} | null} What the element holds and how far it
 *   reaches (-1 where its end tag is never closed), or `null` where no end tag of its own follows
 */
function findRawTextEnd(text, tag) {
  if (tag === 'script') {
    return findScriptEnd(text);
  }
  const nameEnd = tag.length + 2;
  for (let candidate = text.indexOf('</'); candidate !== -1; candidate = text.indexOf('</', candidate + 2)) {
    if (text.slice(candidate + 2, candidate + nameEnd).toLowerCase() !== tag || !endsTagName(text.charCodeAt(candidate + nameEnd))) {
      continue;
    }
    // What follows the name is not part of it, and the tag ends at the next bracket outside
    // its attribute values
    const end = findEndTagClose(text, candidate);
    return { content: text.slice(0, candidate), length: end === -1 ? -1 : end + 1 };
  }
  return null;
}

// What changes the state script content is read in; a tag name ends as in `endsTagName`,
// and `--!>` is left out as it only ends comments, not these states
const RE_SCRIPT_STATE = /<!--|-->|<\/?script(?=[ \t\n\f\r/>])/gi;

/**
 * Browsers read `<!--` in a script as opening an escaped state, in which
 * `<script` opens a double escaped one that an end tag only leaves again
 * https://html.spec.whatwg.org/multipage/parsing.html#script-data-escaped-state
 * @param {string} text - The input from the start of the content on
 * @returns {{content: string, length: number} | null} What the element holds and how far it
 *   reaches (-1 where its end tag is never closed), or `null` where no end tag of its own follows
 */
function findScriptEnd(text) {
  const DATA = 0;
  const ESCAPED = 1;
  const DOUBLE_ESCAPED = 2;
  let state = DATA;
  RE_SCRIPT_STATE.lastIndex = 0;
  for (let match = RE_SCRIPT_STATE.exec(text); match; match = RE_SCRIPT_STATE.exec(text)) {
    const token = match[0].toLowerCase();
    if (token === '<!--') {
      if (state === DATA) {
        state = ESCAPED;
        // The dashes can close what they open (`<!-->`)
        RE_SCRIPT_STATE.lastIndex = match.index + 2;
      }
    } else if (token === '-->') {
      state = DATA;
    } else if (token === '<script') {
      if (state === ESCAPED) {
        state = DOUBLE_ESCAPED;
      }
    } else if (state === DOUBLE_ESCAPED) {
      state = ESCAPED;
    } else {
      const end = findEndTagClose(text, match.index);
      return { content: text.slice(0, match.index), length: end === -1 ? -1 : end + 1 };
    }
  }
  return null;
}

/** @param {HTMLParserHandler} handler */
function buildAttrRegex(handler) {
  const unquotedValue = handler.continueOnParseError ? singleAttrValueLenientUnquoted : singleAttrValues[2];
  const attrValues = [singleAttrValues[0], singleAttrValues[1], unquotedValue];
  const attrName = handler.continueOnParseError ? singleAttrIdentifierLenient : singleAttrIdentifier;
  let pattern = attrName.source +
    '(?:[ \\t\\n\\f\\r]*(' + joinSingleAttrAssigns(handler) + ')' +
    '[ \\t\\n\\f\\r]*(?:' + attrValues.join('|') + '))?';
  if (handler.customAttrSurround) {
    if (!Array.isArray(handler.customAttrSurround)) {
      throw new Error('`customAttrSurround` must be an array of `[RegExp, RegExp]` pairs');
    }
    const attrClauses = [];
    for (let i = handler.customAttrSurround.length - 1; i >= 0; i--) {
      const pair = handler.customAttrSurround[i];
      if (!Array.isArray(pair) || !(pair[0] instanceof RegExp) || !(pair[1] instanceof RegExp)) {
        throw new Error('`customAttrSurround` entries must be `[RegExp, RegExp]` pairs');
      }
      attrClauses[i] = '(?:' +
        '(' + embedSource(pair[0]) + ')[ \\t\\n\\f\\r]*' +
        pattern +
        '[ \\t\\n\\f\\r]*(' + embedSource(pair[1]) + ')' +
        ')';
    }
    attrClauses.push('(?:' + pattern + ')');
    pattern = '(?:' + attrClauses.join('|') + ')';
  }
  return new RegExp('^[ \\t\\n\\f\\r]*' + pattern);
}

// Compiled attribute regexes, the sticky one (`y`) for matching at a position in the whole
// input: By handler where it holds custom patterns, else by the flags they depend on, as
// a handler lasts one parse only
/** @type {WeakMap<HTMLParserHandler, {attribute: RegExp, attributeY: RegExp}>} */
const attrRegexCache = new WeakMap();
/** @type {Map<number, {attribute: RegExp, attributeY: RegExp}>} */
const attrRegexPlainCache = new Map();

/** @param {unknown} value */
const isEmptyOption = value => !value || (Array.isArray(value) && !value.length);

/** @param {HTMLParserHandler} handler */
function getAttrRegexes(handler) {
  const plain = isEmptyOption(handler.customAttrAssign) && isEmptyOption(handler.customAttrSurround);
  // An empty `customAttrSurround` still shapes the pattern, if not what it matches
  const key = (handler.continueOnParseError ? 1 : 0) + (handler.customAttrSurround ? 2 : 0);
  const cached = plain ? attrRegexPlainCache.get(key) : attrRegexCache.get(handler);
  if (cached) return cached;
  const attribute = buildAttrRegex(handler);
  // Without the `^` anchor, as stickiness anchors it
  const compiled = { attribute, attributeY: new RegExp(attribute.source.slice(1), 'y') };
  if (plain) {
    attrRegexPlainCache.set(key, compiled);
  } else {
    attrRegexCache.set(handler, compiled);
  }
  return compiled;
}

/** @param {HTMLParserHandler} handler */
function joinSingleAttrAssigns(handler) {
  return singleAttrAssigns.concat(
    handler.customAttrAssign || []
  ).map(function (assign) {
    return '(?:' + embedSource(assign) + ')';
  }).join('|');
}

// Number of captured parts per `customAttrSurround` pattern
const NCP = 7;

export class HTMLParser {
  /**
   * @param {string} html
   * @param {HTMLParserHandler} handler
   */
  constructor(html, handler) {
    this.html = html;
    this.handler = handler;
  }

  async parse() {
    const handler = this.handler;
    const fullHtml = this.html;
    const fullLength = fullHtml.length;

    // `pScope` is the index of the `p` a start tag would close from within the entry, or -1.
    // An entry `closed` below others stays in place, so that no index changes, until those are
    // closed; the last entry is always open.
    // A `table` entry’s `impliedRow` and `impliedSection` say what is open without a start tag.
    /** @type {Array<{tag: string, lowerTag: string, attrs: HTMLAttribute[], namespace: string, pScope: number, index: number, indexed?: boolean, closed?: boolean, impliedRow?: boolean, impliedSection?: boolean}>} */
    const stack = [];
    // The entries by tag name and by kind (see `indexEntry`), for `findOpen`
    /** @type {Map<string, typeof stack>} */
    const entriesOpen = new Map();
    /** @type {string} */
    let lastTag = '';
    // The document mode, which only the first doctype sets, and only after
    // nothing but comments and whitespace (with `noQuirksMode`, to no-quirks,
    // as the doctype gets replaced by the HTML one): `table` closes an open `p`
    // in no-quirks mode but not in quirks mode; without such a doctype (as in a
    // fragment) the mode is unknown, so the `p` stays open as in quirks mode,
    // and its end tag, which no-quirks mode reads as stray, has to stay, too
    /** @type {'' | 'quirks' | 'no-quirks'} */
    let docMode = '';
    let docModeSettable = true;
    // Whether markup ended that, and whether a processing instruction came up: Unlike after text
    // or such an instruction, which template code may be, a later doctype is sure to be ignored
    let docStartsWithMarkup = false;
    let docHasInstruction = false;
    // Open `p` elements a `table` started in while the mode was unknown
    /** @type {WeakSet<object>} */
    const pHoldingTable = new WeakSet();
    // Lowercase counterpart of `lastTag`, kept in sync to avoid per-iteration lowercasing
    /** @type {string} */
    let lastTagLower = '';
    const { attribute, attributeY } = getAttrRegexes(handler);
    // Index of the attribute name in a match, after each `customAttrSurround` pattern’s captures
    const baseIndex = 1 + (handler.customAttrSurround ? handler.customAttrSurround.length * NCP : 0);
    /** @type {string | undefined} */
    let prevTag;
    /** @type {string | undefined} */
    let nextTag;
    // One shared empty array for the resets—nothing ever writes to `prevAttrs`/`nextAttrs`
    /** @type {HTMLAttribute[]} */
    const emptyAttrs = [];
    /** @type {HTMLAttribute[]} */
    let prevAttrs = emptyAttrs;
    /** @type {HTMLAttribute[]} */
    let nextAttrs = emptyAttrs;

    // Sticky regex versions for position-based matching (avoids string slicing)
    const tagNameY = new RegExp(qnameCapture, 'y');
    const doctypeY = /<!DOCTYPE[^<>]*>/iy;
    const commentTestY = /<!--/y;
    const conditionalTestY = /<!\[/y;
    const markupTextY = /<!(?:--|doctype)/iy;
    const processingInstructionY = /<\?([A-Za-z_][\w-]*)[\t\n\f\r ?>]/y;

    // Cached next-tag from lookahead (avoids re-parsing the same tag)
    let cachedNextStartTag = null;
    let cachedNextEndTag = null;

    // An attribute window shared by attributes, re-sliced only when parsing leaves it;
    // custom patterns rule it out, as where its edge cuts one off, an alternative can match
    const surroundOpen = isEmptyOption(handler.customAttrSurround)
      ? null
      : new RegExp('^[ \\t\\n\\f\\r]*(?:' + /** @type {RegExp[][]} */ (handler.customAttrSurround).map(pair => '(?:' + embedSource(/** @type {RegExp} */ (pair[0])) + ')').join('|') + ')');
    const sharesAttrWindow = isEmptyOption(handler.customAttrAssign) && isEmptyOption(handler.customAttrSurround);
    let attrWindowStart = -1;
    let attrWindowEnd = -1;
    let attrWindow = '';

    // Index-based parsing
    let pos = 0;
    let lastPos;

    // An end tag always ends at a `>`; without one ahead, matching the name would rescan the name
    // run at every position, O(n²) on a long unclosed name (`</aaaa…`). Tracking the next `>`
    // (`pos` only advances, so this stays O(n)) skips the match where the tag cannot be complete.
    let nextGtPos = fullHtml.indexOf('>');
    const hasCloseAtOrAfter = (/** @type {number} */ p) => {
      if (nextGtPos !== -1 && nextGtPos < p) {
        nextGtPos = fullHtml.indexOf('>', p);
      }
      return nextGtPos !== -1;
    };

    // A `-->` that the opener at `pos` does not find is not there for any later one, either,
    // and the same holds for the `]>` of a downlevel-revealed conditional comment. `pos`
    // only advances, so remembering the search that came up empty keeps the aggregate work
    // O(n), where searching again at every opener rescans the rest of the input each time.
    let commentEndAhead = true;
    let conditionalEndAhead = true;

    // The end of the processing instruction at `p`, or -1 where there is none: `xml` and
    // `xml-stylesheet` open a bogus comment instead, and one without a `>` is dropped
    // https://html.spec.whatwg.org/multipage/parsing.html#processing-instruction-open-state
    const matchProcessingInstruction = (/** @type {number} */ p) => {
      if (!hasCloseAtOrAfter(p)) return -1;
      processingInstructionY.lastIndex = p;
      const match = processingInstructionY.exec(fullHtml);
      if (!match) return -1;
      const target = (match[1] ?? '').toLowerCase();
      return target === 'xml' || target === 'xml-stylesheet' ? -1 : nextGtPos + 1;
    };

    // Where what `<?` at `p` opens ends, when it is not a processing instruction: A valid target
    // without a `>` is dropped (`dropped`), anything else is a bogus comment up to the next `>`
    const matchBogusProcessingInstruction = (/** @type {number} */ p) => {
      let i = p + 2;
      const nameCode = fullHtml.charCodeAt(i) | 32;
      let dropped = i >= fullLength;
      if (nameCode >= 97 && nameCode <= 122 || fullHtml[i] === '_') {
        while (i < fullLength && /[\w-]/.test(fullHtml[i] ?? '')) i++;
        const target = fullHtml.substring(p + 2, i).toLowerCase();
        dropped = i >= fullLength || (/[\t\n\f\r ?>]/.test(fullHtml[i] ?? '') && target !== 'xml' && target !== 'xml-stylesheet');
      }
      if (dropped) return { end: fullLength, dropped };
      return { end: hasCloseAtOrAfter(p + 2) ? nextGtPos + 1 : fullLength, dropped };
    };

    const advance = (/** @type {number} */ n) => {
      pos += n;
      // An end tag within a start tag is escaped in the output, so the next one counts
      if (pos > fallbackEnd && pos - n < fallbackEnd) {
        fallbackEnd = findFallbackEnd();
      }
    };

    // Where browsers end the `noscript`, `noframes`, or `noembed` element last entered: at the
    // first end tag of that name, also within nested raw text or comments (-1 before the first)
    let fallbackEnd = -1;
    let fallbackTag = '';
    const findFallbackEnd = () => {
      const pattern = new RegExp('</' + fallbackTag + '[ \\t\\n\\f\\r/>]', 'gi');
      pattern.lastIndex = pos;
      return pattern.exec(fullHtml)?.index ?? fullLength;
    };

    // Browsers drop an end tag that is never closed with all that follows
    const warnUnclosed = (/** @type {number} */ tagPos) => {
      if (!handler.warn) return;
      const { line, column } = getLineColumn(tagPos);
      handler.warn(`Kept everything from line ${line}, column ${column} as written, as the end tag there is never closed`);
    };

    // Keeps the rest of the input as written, without end tags for what is open
    const keepRest = (/** @type {string} */ rest = fullHtml.slice(pos)) => {
      // Without an `htmlmin:ignore` comment after a `=`, a quote that follows would open a value
      const source = sourceOf(rest);
      if (source && RE_ASSIGN_IGNORE.test(source)) rest = source;
      if (handler.processingInstruction) handler.processingInstruction(rest, true /* Rest of the input */);
      pos = fullLength;
      stack.length = 0;
      stackVersion++;
      lastTag = '';
      lastTagLower = '';
    };

    // Where markup up to `end` that isn’t a tag holds the end tag browsers go by, they read what
    // follows in another place than the parser does, so that only the source is safe to write
    const keepsRest = (/** @type {number} */ end) => {
      if (end <= fallbackEnd || pos > fallbackEnd) return false;
      if (handler.warn) {
        const { line, column } = getLineColumn(fallbackEnd);
        handler.warn(`Kept everything from line ${line}, column ${column} as written, as browsers end the \`${fallbackTag}\` element there`);
      }
      keepRest();
      return true;
    };

    // A custom fragment or `htmlmin:ignore` block may start in one value and end in another (as
    // when untrusted text holds the delimiters), so that browsers read the markup after it
    // differently than the parser does, and only the source is safe to write
    const keepsApart = () => {
      if (handler.warn) {
        const { line, column } = getLineColumn(pos);
        handler.warn(`Kept everything from line ${line}, column ${column} as written, as a custom fragment or \`htmlmin:ignore\` block there spans other markup`);
      }
      keepRest(sourceOf(fullHtml.slice(pos)) ?? undefined);
      return true;
    };

    // The source of text that holds placeholders, or `null` where it holds none
    const sourceOf = (/** @type {string} */ text) => {
      const source = handler.toSource ? handler.toSource(text) : text;
      return source === text ? null : source;
    };

    // For a start tag, which stays as written where a placeholder only spans parts of it
    const keepsApartTag = (/** @type {StartTagMatch} */ match) => {
      if (!handler.toSource) return false;
      // The `>` of an `htmlmin:ignore` comment ends the tag in an unquoted value
      const end = pos + match.advance;
      if (fullHtml.startsWith('-->', end - 3) && match.attrs[match.attrs.length - 1]?.[0]?.includes('=') &&
          handler.toSource(fullHtml.slice(pos, end)) !== handler.toSource(fullHtml.slice(pos, end - 1)) + '>') return keepsApart();
      if (!match.attrs.some(holdsOwnQuote)) return false;
      const source = handler.toSource(fullHtml.slice(pos, pos + match.advance));
      const close = findEndTagClose(source, 0);
      if (close === -1 || RE_MARKUP_WITHIN.test(source.slice(close + 1))) return keepsApart();
      match.written = fullHtml.slice(pos + 1 + match.tagName.length, pos + match.advance - 1);
      return false;
    };

    // Whether a placeholder hides the end the tag at `pos` has in the source
    const hidesTagEnd = () => {
      const source = RE_TAG_START.test(fullHtml.slice(pos, pos + 3)) ? sourceOf(fullHtml.slice(pos)) : null;
      const close = source ? findEndTagClose(source, 0) : -1;
      return close !== -1 && !fullHtml.startsWith((source ?? '').slice(0, close + 1), pos);
    };

    // Whether a placeholder in a value stands for text with the quote that ends the value, or, as
    // quoting the value could then end it early, with any quote where the value is unquoted
    const holdsOwnQuote = (/** @type {Array<string | undefined>} */ attr) => {
      for (let i = 1; i < attr.length; i++) {
        const value = attr[i];
        const source = value ? sourceOf(value) : null;
        if (!source) continue;
        const before = (attr[0] ?? '').slice(0, attr[0]?.lastIndexOf(/** @type {string} */ (value))).trimEnd();
        const quote = before[before.length - 1];
        if (quote === '"' || quote === "'" ? source.includes(quote) : quote === '=' && /["']/.test(source)) return true;
      }
      return false;
    };

    // An end tag that is dropped leaves no tag for the whitespace around it to go by
    let endTagDropped = false;
    const endTagTokenOf = (/** @type {string} */ lowerTagName) => endTagDropped ? '' : '/' + lowerTagName;

    // Lazy line/column calculation—only compute on actual errors
    const getLineColumn = (/** @type {number} */ position) => {
      let line = 1;
      let column = 1;
      for (let i = 0; i < position; i++) {
        if (fullHtml[i] === '\n') {
          line++;
          column = 1;
        } else {
          column++;
        }
      }
      return { line, column };
    };

    // Recoveries are reported in document order, so each picks up where the last left off
    let reportedPos = 0;
    let reportedLoc = { line: 1, column: 1 };
    const reportParseError = (/** @type {number} */ position, /** @type {string} */ recovery) => {
      if (!handler.parseError) return;
      if (position < reportedPos) {
        reportedPos = 0;
        reportedLoc = { line: 1, column: 1 };
      }
      let { line, column } = reportedLoc;
      for (let i = reportedPos; i < position; i++) {
        if (fullHtml.charCodeAt(i) === 10) {
          line++;
          column = 1;
        } else {
          column++;
        }
      }
      reportedPos = position;
      reportedLoc = { line, column };
      handler.parseError(`Parse error at line ${line}, column ${column}: ${recovery}`);
    };

    const sliceFromPos = (/** @type {number} */ startPos) => {
      return fullHtml.slice(startPos);
    };

    // `annotation-xml` holds HTML only where its `encoding` says so; with any other value,
    // and with none, its content stays MathML
    const annotationHoldsHTML = (/** @type {{attrs?: HTMLAttribute[]}} */ entry) => {
      return RE_HTML_ENCODING.test(findAttr(entry.attrs ?? [], 'encoding')?.value ?? '');
    };

    // Escapable raw text is an HTML rule, so what decides it is the namespace the element sits
    // in. Walking down from the root resolves that: `<svg>`/`<math>` lead out of HTML, an
    // integration point leads back in, and a name counts only in the namespace it belongs to
    // (`title` is one in SVG but not in MathML, `annotation-xml` one in MathML but not in SVG)
    /** @param {{lowerTag: string, namespace: string, attrs?: HTMLAttribute[]} | undefined} entry */
    const namespaceInside = (entry) => {
      if (!entry) {
        return '';
      }
      const { namespace, lowerTag } = entry;
      if (!namespace) {
        return lowerTag === 'svg' || lowerTag === 'math' ? lowerTag : '';
      }
      if (namespace === 'svg') {
        return svgIntegrationPoints.has(lowerTag) ? '' : namespace;
      }
      return mathIntegrationPoints.has(lowerTag) || (lowerTag === 'annotation-xml' && annotationHoldsHTML(entry)) ? '' : namespace;
    };

    // The element itself never decides this: `<svg><title>` is SVG, what it holds is HTML
    const inForeignContent = () => Boolean(stack[stack.length - 1]?.namespace);

    // The same question for a start tag, which is not on the stack yet: The element enters the
    // namespace its parent holds, except that `svg` and `math` lead out of HTML themselves
    const startsForeignContent = (/** @type {string} */ lowerTag) =>
      Boolean(namespaceInside(stack[stack.length - 1])) || lowerTag === 'svg' || lowerTag === 'math';

    // Whether the content of the element being parsed is read as text rather than
    // markup, which only HTML elements hold—in foreign content, `script` and `style`
    // hold markup, too
    const holdsRawText = (/** @type {string} */ tag) =>
      (special.has(tag) || genericRawTextElements.has(tag) || escapableRawTextElements.has(tag)) && !inForeignContent();

    // Where the content of the last SVG `script` or `style` start tag begins, which text
    // there is the source of when it runs up to the element’s end tag
    let sourcePos = -1;

    // Whether the text from `textStart` is all such an element holds; kept out of the parse
    // loop, which slows down with every line it grows by
    const isSource = (/** @type {number} */ textStart) =>
      sourcePos === textStart && fullHtml.charCodeAt(pos + 1) === 47 && lowercase(matchEndTag(pos)?.name ?? '') === lastTagLower;

    // In foreign content, text runs through CDATA sections, and one without an end to the
    // end of the input (-1)
    const skipCDATA = (/** @type {number} */ textEnd) => {
      while (textEnd !== -1 && fullHtml.startsWith(cdataOpen, textEnd)) {
        const cdataEnd = fullHtml.indexOf(cdataClose, textEnd + cdataOpen.length);
        textEnd = cdataEnd === -1 ? -1 : fullHtml.indexOf('<', cdataEnd + cdataClose.length);
      }
      return textEnd;
    };

    // The answer changes only when the top of the stack does, so it is recomputed per stack
    // change rather than per loop iteration (`stackVersion` covers same-named tags whose
    // namespace differs, as a name alone does not say which element sits on top)
    let stackVersion = 0;
    // Whether the form element pointer is set, which only an HTML `form` outside a `template` does
    let formPointer = false;
    let rawTextVersion = -1;
    let rawTextTag = '';
    let rawTextResult = false;
    const topHoldsRawText = () => {
      if (stackVersion !== rawTextVersion || lastTagLower !== rawTextTag) {
        rawTextResult = holdsRawText(lastTagLower);
        rawTextVersion = stackVersion;
        rawTextTag = lastTagLower;
      }
      return rawTextResult;
    };

    while (pos < fullLength) {
      lastPos = pos;

      // Make sure not to be in an element whose content is text, not markup
      if (!lastTagLower || !topHoldsRawText()) {
        let textEnd = fullHtml.indexOf('<', pos);
        if (textEnd !== -1 && lastTagLower && fullHtml.charCodeAt(textEnd + 1) === 33 && (inForeignContent() || lastTagLower === 'svg' || lastTagLower === 'math')) {
          textEnd = skipCDATA(textEnd);
        }

        if (textEnd === pos) {
          // Tag found at current position; the lookahead may have parsed it already
          if (cachedNextStartTag && cachedNextStartTag.pos === pos) {
            const startTagMatch = cachedNextStartTag.match;
            cachedNextStartTag = null;
            cachedNextEndTag = null;
            if (keepsApartTag(startTagMatch)) continue;
            advance(startTagMatch.advance);
            // Awaited only when the handler has reason to, which is what keeps a plain
            // document off the microtask queue once per tag
            const started = handleStartTag(startTagMatch);
            prevTag = isThenable(started) ? await started : started;
            continue;
          }
          if (cachedNextEndTag && cachedNextEndTag.pos === pos) {
            const endTagMatch = cachedNextEndTag.match;
            cachedNextStartTag = null;
            cachedNextEndTag = null;
            advance(endTagMatch.text.length);
            prevTag = endTagTokenOf(parseEndTag(endTagMatch.text, endTagMatch.name));
            prevAttrs = emptyAttrs;
            continue;
          }
          cachedNextStartTag = null;
          cachedNextEndTag = null;

          // Dispatch on the character after `<`: Each branch below can only match
          // with one leading character (`!` for markup declarations, `/` for end
          // tags, a name character for start tags), so the matchers that require
          // another one never run—a name lookup costs several regex executions
          const nextCode = fullHtml.charCodeAt(pos + 1);
          if (nextCode === 33) { // `!`
            commentTestY.lastIndex = pos;
            if (commentTestY.test(fullHtml)) {
              const comment = commentEndAhead ? matchCommentEnd(fullHtml, pos) : null;
              if (!comment) commentEndAhead = false;

              if (comment) {
                if (keepsRest(comment.end)) continue;
                // Without the `<`, as a comment may be a placeholder itself
                const source = sourceOf(fullHtml.slice(pos + 1, comment.end));
                if (source && matchCommentEnd('<' + source, 0)?.end !== source.length + 1 && keepsApart()) continue;
                if (handler.comment) {
                  const result = handler.comment(fullHtml.substring(pos + 4, comment.dataEnd));
                  if (isThenable(result)) await result;
                }
                advance(comment.end - pos);
                prevTag = '';
                prevAttrs = emptyAttrs;
                continue;
              }
            }

            // https://web.archive.org/web/20241201212701/https://en.wikipedia.org/wiki/Conditional_comment#Downlevel-revealed_conditional_comment
            conditionalTestY.lastIndex = pos;
            if (conditionalTestY.test(fullHtml)) {
              const conditionalEnd = conditionalEndAhead ? fullHtml.indexOf(']>', pos + 3) : -1;
              if (conditionalEnd === -1) conditionalEndAhead = false;

              if (conditionalEnd >= 0) {
                if (keepsRest(conditionalEnd + 2)) continue;
                if (handler.comment) {
                  const result = handler.comment(fullHtml.substring(pos + 2, conditionalEnd + 1), true /* Non-standard */);
                  if (isThenable(result)) await result;
                }
                advance(conditionalEnd + 2 - pos);
                prevTag = '';
                prevAttrs = emptyAttrs;
                continue;
              }
            }

            doctypeY.lastIndex = pos;
            const doctypeMatch = doctypeY.exec(fullHtml);
            if (doctypeMatch) {
              if (keepsRest(pos + doctypeMatch[0].length)) continue;
              const setsMode = docModeSettable;
              if (setsMode) {
                docMode = handler.noQuirksMode || !isQuirksDoctype(doctypeMatch[0]) ? 'no-quirks' : 'quirks';
                docModeSettable = false;
                docStartsWithMarkup = true;
              }
              if (handler.doctype) {
                handler.doctype(doctypeMatch[0], docMode === 'no-quirks', !setsMode && docStartsWithMarkup && !docHasInstruction);
              }
              advance(doctypeMatch[0].length);
              prevTag = '';
              prevAttrs = emptyAttrs;
              continue;
            }

            // Browsers read any other `<!` as a bogus comment up to the next `>` (comments that are
            // never closed and broken doctypes stay as written, with what follows)
            markupTextY.lastIndex = pos;
            if (handler.continueOnParseError && !markupTextY.test(fullHtml) && !(fullHtml[pos + 2] === '[' && inForeignContent())) {
              const bogusEnd = hasCloseAtOrAfter(pos + 2) ? nextGtPos : fullLength;
              if (keepsRest(bogusEnd)) continue;
              reportParseError(pos, 'Read `<!` without a comment or doctype as comment');
              if (handler.comment) {
                const result = handler.comment(fullHtml.substring(pos + 2, bogusEnd), false, fullHtml.substring(pos, bogusEnd + 1));
                if (isThenable(result)) await result;
              }
              advance(Math.min(bogusEnd + 1, fullLength) - pos);
              prevTag = '';
              prevAttrs = emptyAttrs;
              continue;
            }
          } else if (nextCode === 63) { // `?`
            const processingInstructionEnd = matchProcessingInstruction(pos);
            if (processingInstructionEnd !== -1) {
              if (keepsRest(processingInstructionEnd)) continue;
              docHasInstruction = true;
              if (handler.processingInstruction) {
                handler.processingInstruction(fullHtml.substring(pos, processingInstructionEnd));
              }
              advance(processingInstructionEnd - pos);
              prevTag = processingInstructionTag;
              prevAttrs = emptyAttrs;
              continue;
            }
            if (handler.continueOnParseError) {
              const { end, dropped } = matchBogusProcessingInstruction(pos);
              if (keepsRest(end)) continue;
              reportParseError(pos, dropped ? 'Dropped processing instruction without `>`' : 'Read `<?` without a processing instruction target as comment');
              if (!dropped && handler.comment) {
                // The data starts with the `?`, and the markup stays as written
                const data = fullHtml.substring(pos + 1, fullHtml[end - 1] === '>' ? end - 1 : end);
                const result = handler.comment(data, false, fullHtml.substring(pos, end));
                if (isThenable(result)) await result;
              }
              advance(end - pos);
              prevTag = '';
              prevAttrs = emptyAttrs;
              continue;
            }
          } else if (nextCode === 47) { // `/`
            // End tag—skip when no `>` lies ahead: The tag cannot be complete, and matching
            // its name at every position would cost O(n²) on a long unclosed name
            if (hasCloseAtOrAfter(pos)) {
              const endTagMatch = matchEndTag(pos);
              if (endTagMatch) {
                advance(endTagMatch.text.length);
                prevTag = endTagTokenOf(parseEndTag(endTagMatch.text, endTagMatch.name));
                prevAttrs = emptyAttrs;
                continue;
              }
              if (RE_TAG_START.test(fullHtml.slice(pos, pos + 3))) {
                warnUnclosed(pos);
                keepRest();
                continue;
              }
            }
            // Without a letter for a name, browsers drop `</>` and read anything else up to
            // the next `>` (or the end of the input) as a bogus comment, never as text
            const nameCode = fullHtml.charCodeAt(pos + 2) | 32;
            if (handler.continueOnParseError && pos + 2 < fullLength && !(nameCode >= 97 && nameCode <= 122)) {
              const bogusEnd = hasCloseAtOrAfter(pos + 2) ? nextGtPos : fullLength;
              if (keepsRest(bogusEnd)) continue;
              reportParseError(pos, bogusEnd === pos + 2 ? 'Dropped end tag without a name' : 'Read end tag without a name as comment');
              if (bogusEnd === pos + 2) {
                handler.strayEnd?.();
              } else if (handler.comment) {
                const result = handler.comment(fullHtml.substring(pos + 2, bogusEnd));
                if (isThenable(result)) await result;
              }
              advance(Math.min(bogusEnd + 1, fullLength) - pos);
              prevTag = '';
              prevAttrs = emptyAttrs;
              continue;
            }
          } else {
            const startTagMatch = parseStartTag(pos);
            if (startTagMatch) {
              if (keepsApartTag(startTagMatch)) continue;
              advance(startTagMatch.advance);
              const started = handleStartTag(startTagMatch);
              prevTag = isThenable(started) ? await started : started;
              continue;
            }
          }
          // Otherwise, the `<` is read as text
        }

        // Text only holds an end tag within CDATA sections
        if (keepsRest(textEnd >= 0 ? textEnd : fullLength)) continue;
        let text;
        if (textEnd >= 0) {
          text = fullHtml.substring(pos, textEnd);
          advance(textEnd - pos);
        } else {
          text = fullHtml.substring(pos);
          advance(fullLength - pos);
        }
        // Text keeps a later doctype from setting the mode (template code may render to text
        // or to nothing), except for whitespace and a byte order mark at the start, which
        // browsers strip (as it runs before the first tag only, this costs next to nothing)
        if (docModeSettable) {
          const bom = pos === text.length && text.charCodeAt(0) === 0xFEFF;
          const rest = bom ? text.slice(1) : text;
          if (rest && !RE_WS_ONLY.test(rest)) {
            docModeSettable = false;
          }
        }

        // Next tag for whitespace processing context
        if (handler.wantsNextTag) {
          // Same dispatch as above: A start tag cannot follow `<` + `/` or `!`,
          // an end tag requires `/`—the other matcher never runs
          const nextCode = fullHtml.charCodeAt(pos + 1);
          if (nextCode === 63) {
            nextTag = matchProcessingInstruction(pos) !== -1 ? processingInstructionTag : '';
            nextAttrs = emptyAttrs;
          } else if (nextCode !== 47 && nextCode !== 33) {
            const nextStartTagMatch = parseStartTag(pos);
            if (nextStartTagMatch) {
              // Lowercase, as `prevTag` is, so `SPAN` reads as `span` to the whitespace logic
              nextTag = nextStartTagMatch.lowerTagName;
              // Extract minimal attribute info for whitespace logic (just name/value pairs)—
              // only consulted next to an `input` (hidden inputs), so skip the extraction
              // for every other tag rather than allocating attribute objects for each
              nextAttrs = nextTag === 'input' ? extractAttrInfo(nextStartTagMatch.attrs) : emptyAttrs;
              cachedNextStartTag = { match: nextStartTagMatch, pos };
            } else {
              nextTag = '';
              nextAttrs = emptyAttrs;
            }
          } else if (nextCode === 47 && hasCloseAtOrAfter(pos)) {
            const nextEndTagMatch = matchEndTag(pos);
            if (nextEndTagMatch) {
              nextTag = isDroppedEndTag(lowercase(nextEndTagMatch.name)) ? '' : '/' + lowercase(nextEndTagMatch.name);
              nextAttrs = emptyAttrs;
              cachedNextEndTag = { match: nextEndTagMatch, pos };
            } else {
              nextTag = '';
              nextAttrs = emptyAttrs;
            }
          } else {
            nextTag = '';
            nextAttrs = emptyAttrs;
          }
        }

        if (handler.chars) {
          // An element whose end tag follows its start tag’s text alone has that text for content;
          // the last two arguments say whether the text starts or ends the input
          const result = handler.chars(text, prevTag, nextTag, prevAttrs, nextAttrs, sourcePos !== -1 && isSource(pos - text.length), pos === text.length, pos === fullLength);
          if (isThenable(result)) await result;
        }
        prevTag = '';
        prevAttrs = emptyAttrs;
      } else {
        const stackedTag = lastTagLower;
        const isEscapableRawText = escapableRawTextElements.has(stackedTag);

        const remaining = sliceFromPos(pos);
        // Where the raw text has no end, no end tag of its own ends the element either
        const rawText = endlessRawTextElements.has(stackedTag) ? null : findRawTextEnd(remaining, stackedTag);
        if (keepsRest(rawText ? pos + rawText.content.length : fullLength)) continue;
        if (rawText?.length === -1) {
          warnUnclosed(pos + rawText.content.length);
          keepRest();
          continue;
        }
        const source = endlessRawTextElements.has(stackedTag) ? null : sourceOf(rawText ? remaining.slice(0, rawText.length) : remaining);
        if (source && findRawTextEnd(source, stackedTag)?.length !== (rawText ? source.length : undefined) && keepsApart()) continue;
        if (rawText) {
          const text = rawText.content;
          if (handler.chars) {
            // Escapable raw text is a text node like any other, so the handler gets the tags
            // around it—it collapses and trims whitespace by what stands next to the text
            const result = isEscapableRawText
              ? handler.chars(text, stackedTag, '/' + stackedTag, prevAttrs, [])
              : handler.chars(text);
            if (isThenable(result)) await result;
          }
          // Advance HTML past the matched special tag content and its closing tag
          advance(rawText.length);
          parseEndTag('</' + stackedTag + '>', stackedTag);
          // What follows stands after that end tag, not after the start tag still named here—
          // whitespace next to `textarea` stays verbatim only while the element is open
          prevTag = '/' + stackedTag;
          prevAttrs = emptyAttrs;
        } else {
          // Without an end tag of its own, the element holds the rest of the input as text
          if (handler.chars && remaining) {
            const result = isEscapableRawText
              ? handler.chars(remaining, stackedTag, '', prevAttrs, [])
              : handler.chars(remaining);
            if (isThenable(result)) await result;
          }
          advance(remaining.length);
          if (endlessRawTextElements.has(stackedTag)) {
            // Nothing that stands behind the start tag is markup, so no end tag may be
            // generated for the element, or for anything it stands in
            stack.length = 0;
            stackVersion++;
            lastTag = '';
            lastTagLower = '';
          }
        }
      }

      if (pos === lastPos) {
        if (handler.continueOnParseError) {
          // Keep the problematic character as text and move on
          docModeSettable = false;
          // Changing what follows a `<` that browsers read as markup, or writing that `<` as
          // text, could bring to life what they read as part of it
          if (RE_MARKUP_START.test(fullHtml.slice(pos, pos + 3))) {
            reportParseError(pos, 'Kept everything from here as written');
            keepRest();
            continue;
          }
          reportParseError(pos, `Kept \`${fullHtml[pos]}\` as text`);
          if (handler.chars) {
            const result = handler.chars(fullHtml[pos], prevTag, '', prevAttrs, []);
            if (isThenable(result)) await result;
          }
          advance(1);
          prevTag = '';
          prevAttrs = emptyAttrs;
          continue;
        }
        if (hidesTagEnd() && keepsApart()) continue;
        const loc = getLineColumn(pos);
        // Include some context before the error position so the snippet contains the offending
        // markup plus preceding characters (e.g., `invalid<tag`)
        const CONTEXT_BEFORE = 50;
        const startPos = Math.max(0, pos - CONTEXT_BEFORE);
        const snippet = fullHtml.slice(startPos, startPos + 200).replace(/\n/g, ' ');
        throw new Error(`Parse error at line ${loc.line}, column ${loc.column}:\n${snippet}${fullHtml.length > startPos + 200 ? '…' : ''}`);
      }
    }

    if (!handler.partialMarkup) {
      // Clean up any remaining tags
      parseEndTag('', '');
    }

    // Whether `=` follows a bare attribute name ending at `posAfterName`
    function isAssignAfter(/** @type {number} */ posAfterName) {
      return /^[ \t\n\f\r]*=/.test(fullHtml.slice(posAfterName, posAfterName + 50));
    }

    // Whether something other than `=` follows a bare attribute name ending at `posAfterName`,
    // within the same look-ahead, so that no value can belong to it
    function isBareNameEnded(/** @type {number} */ posAfterName) {
      return /^[ \t\n\f\r]*[^ \t\n\f\r=]/.test(fullHtml.slice(posAfterName, posAfterName + 50));
    }

    // A quoted attribute read from the full input, where the attribute pattern’s window cuts it off
    function readLongQuotedAttr(/** @type {number} */ attrPos, /** @type {string} */ searchStr) {
      const nameMatch = searchStr.match(RE_ATTR_NAME_ASSIGN);
      if (!nameMatch) return null;
      const valueStart = attrPos + nameMatch[0].length;
      const quoteChar = fullHtml[valueStart];
      if (quoteChar !== '"' && quoteChar !== "'") return null;
      const closeQuote = fullHtml.indexOf(quoteChar, valueStart + 1);
      if (closeQuote === -1) return null;
      // Repeated closing quotes belong to the attribute, as in the attribute pattern
      let attrEnd = closeQuote + 1;
      while (fullHtml[attrEnd] === quoteChar) attrEnd++;
      const codeAfter = fullHtml.charCodeAt(attrEnd);
      if (attrEnd < fullLength && !isAsciiWhitespace(codeAfter) && codeAfter !== 47 && codeAfter !== 62) {
        attrEnd = closeQuote + 1;
      }
      /** @type {Array<string | undefined>} */
      const attr = [];
      attr[0] = fullHtml.substring(attrPos, attrEnd);
      attr[baseIndex] = nameMatch[1];
      attr[baseIndex + 1] = '='; // `customAssign` falls back to `=` for huge attributes
      // Double-quoted values go to `baseIndex + 2`, single-quoted ones to `+ 3`
      attr[quoteChar === '"' ? baseIndex + 2 : baseIndex + 3] = fullHtml.substring(valueStart + 1, closeQuote);
      return attr;
    }

    // Minimal attribute info (name/value pairs) from raw matches, for whitespace collapsing
    function extractAttrInfo(/** @type {Array<Array<string | undefined>>} */ rawAttrs) {
      if (!rawAttrs || !rawAttrs.length) return [];

      return /** @type {HTMLAttribute[]} */ (rawAttrs.map((/** @type {Array<string | undefined>} */ args) => {
        const name = args[baseIndex];
        // Double-quoted (`baseIndex + 2`), single-quoted (`+ 3`), or unquoted (`+ 4`)
        const value = args[baseIndex + 2] ?? args[baseIndex + 3] ?? args[baseIndex + 4];
        return { name: lowercase(name ?? ''), value };
      }).filter(attr => attr.name));
    }

    /**
     * @param {number} nameStart
     * @returns {string} The tag name standing there, or an empty string
     */
    function readTagName(nameStart) {
      const scanned = scanAsciiTagName(fullHtml, nameStart);
      let nameEnd = nameStart + scanned;
      if (scanned === -1) {
        tagNameY.lastIndex = nameStart;
        if (!tagNameY.test(fullHtml)) {
          return '';
        }
        nameEnd = tagNameY.lastIndex;
      }
      // Browsers take in all that follows but these characters (`<noscript@x>` is no `noscript`)
      while (!endsTagName(fullHtml.charCodeAt(nameEnd))) nameEnd++;
      return fullHtml.slice(nameStart, nameEnd);
    }

    /**
     * @param {number} startPos
     * @returns {{text: string, name: string} | null} The end tag standing there, or `null`
     *   where none is complete
     */
    function matchEndTag(startPos) {
      const name = readTagName(startPos + 2);
      if (!name) {
        return null;
      }
      const nameEnd = startPos + 2 + name.length;
      const close = fullHtml.charCodeAt(nameEnd) === 62 /* > */ ? nameEnd : findEndTagClose(fullHtml, startPos);
      return close === -1 ? null : { text: fullHtml.slice(startPos, close + 1), name };
    }

    // Where a tag ends: After optional whitespace, at `>` or `/>`. Scanned by hand in one pass, as
    // a regex costs an execution per attribute; the result packs length and slash into one number
    // (`length << 1 | hasSlash`, 0 for no match), so the per-attribute loop allocates nothing.
    function matchTagClose(/** @type {number} */ currentPos) {
      let scan = currentPos;
      let code = fullHtml.charCodeAt(scan);
      while (isAsciiWhitespace(code)) {
        code = fullHtml.charCodeAt(++scan);
      }
      if (code === 62) { // `>`
        return (scan - currentPos + 1) << 1;
      }
      if (code === 47 && fullHtml.charCodeAt(scan + 1) === 62) { // `/>`
        return ((scan - currentPos + 2) << 1) | 1;
      }
      return 0;
    }

    function parseStartTag(/** @type {number} */ startPos) {
      const tagName = readTagName(startPos + 1);
      if (!tagName) {
        return undefined;
      }
      /** @type {StartTagMatch} */
      const match = {
        tagName,
        // Once per tag, for the look-ahead as well as for the start tag itself
        lowerTagName: lowercase(tagName),
        attrs: [],
        advance: 0
      };
      let consumed = 1 + tagName.length;
      let currentPos = startPos + consumed;
      let close, attr;
      // Up to where the window reached that an opening `customAttrSurround` pattern was read in
      // without its closing one, which may be past it
      let surroundWindowEnd = Infinity;

      // Caps the input the attribute regex sees, against catastrophic backtracking on huge values
      const MAX_ATTR_PARSE_LENGTH = 20000; // 20 KB should be enough for any reasonable tag

      while (true) {
        close = matchTagClose(currentPos);
        if (close) {
          break;
        }

        const remainingLen = fullLength - currentPos;
        const isLimited = remainingLen > MAX_ATTR_PARSE_LENGTH;

        if (!isLimited) {
          // Common case: Use sticky regex directly on full string (no slicing)
          attributeY.lastIndex = currentPos;
          attr = attributeY.exec(fullHtml);
        } else {
          attr = null;
          if (sharesAttrWindow) {
            if (currentPos < attrWindowStart || currentPos >= attrWindowEnd) {
              attrWindowStart = currentPos;
              attrWindow = fullHtml.substring(currentPos, currentPos + MAX_ATTR_PARSE_LENGTH);
              attrWindowEnd = currentPos + MAX_ATTR_PARSE_LENGTH;
            }
            attributeY.lastIndex = currentPos - attrWindowStart;
            const attrCandidate = attributeY.exec(attrWindow);
            // A match well before the edge is the one an own window would give, unless it is a
            // bare name that only `=` or whitespace follows, whose value the edge may have cut off
            if (attrCandidate && currentPos - attrWindowStart + attrCandidate[0].length <= attrWindow.length - 100 &&
                (attrCandidate[baseIndex + 1] !== undefined || isBareNameEnded(currentPos + attrCandidate[0].length))) {
              attr = attrCandidate;
            }
          }
          if (!attr) {
            // Create a temporary substring only for attribute parsing (limited for safety)
            let searchStr = fullHtml.substring(currentPos, currentPos + MAX_ATTR_PARSE_LENGTH);
            attr = searchStr.match(attribute);

            // A name up to the window’s end is read again whole, and with what follows,
            // as its rest would otherwise become another attribute
            if (attr && attr[baseIndex + 1] === undefined && attr[0].length > searchStr.length - 100) {
              RE_ATTR_NAME_REST.lastIndex = currentPos + attr[0].length;
              const nameRest = RE_ATTR_NAME_REST.exec(fullHtml)?.[0] ?? '';
              searchStr = fullHtml.substring(currentPos, currentPos + attr[0].length + nameRest.length + MAX_ATTR_PARSE_LENGTH);
              attr = searchStr.match(attribute);
            }

            if (surroundOpen && attr?.[baseIndex] !== undefined && surroundOpen.test(searchStr)) {
              surroundWindowEnd = Math.min(surroundWindowEnd, currentPos + searchStr.length);
            }

            // If input was limited and there’s a match, check if the value might be truncated
            if (attr) {
              const attrEnd = attr[0].length;
              const unquotedValue = attr[baseIndex + 4];
              if (unquotedValue !== undefined && attrEnd === searchStr.length) {
                // An unquoted value running into the window’s end is read on past it
                const unquotedRest = handler.continueOnParseError ? RE_UNQUOTED_VALUE_REST_LENIENT : RE_UNQUOTED_VALUE_REST;
                unquotedRest.lastIndex = currentPos + attrEnd;
                const rest = unquotedRest.exec(fullHtml)?.[0] ?? '';
                attr[0] += rest;
                attr[baseIndex + 4] = unquotedValue + rest;
              } else if (attrEnd > searchStr.length - 100) {
                // If the match ends near the limit, a quoted value might be truncated,
                // so extract the attribute manually
                attr = readLongQuotedAttr(currentPos, searchStr) ?? attr;
              } else if (attr[baseIndex + 1] === undefined && isAssignAfter(currentPos + attrEnd)) {
                // If attr has no value assign but `=` follows in `fullHtml`,
                // the value would be cut off—reset to trigger manual extraction below
                attr = null;
              }
            }

            if (!attr) {
              // If input was limited and there’s no match, a quoted value may exceed
              // `MAX_ATTR_PARSE_LENGTH`, so try manual extraction
              attr = readLongQuotedAttr(currentPos, searchStr);
            }
          }
        }

        if (!attr) {
          break;
        }

        const attrLen = /** @type {string} */ (attr[0]).length;
        currentPos += attrLen;
        consumed += attrLen;
        match.attrs.push(attr);
      }

      if (close) {
        match.unarySlash = (close & 1) ? '/' : '';
        consumed += close >> 1;
        match.advance = consumed;
        if (startPos + consumed > surroundWindowEnd) {
          match.written = fullHtml.slice(startPos + 1 + tagName.length, startPos + consumed - 1);
        }
        return match;
      }
      return undefined;
    }

    // `needle` must already be lowercase
    function findTagInCurrentTable(/** @type {string} */ needle) {
      const stackIndex = findTag(needle);
      return stackIndex >= findTag('table') ? stackIndex : -1;
    }

    function parseEndTagAt(/** @type {number} */ stackIndex, autoGenerated = true) {
      // Close all open elements up to `stackIndex` (mirrors `parseEndTag`’s core branch);
      // `end` handlers are synchronous—invoked without awaiting, as in `parseEndTag`
      for (let i = stack.length - 1; i >= stackIndex; i--) {
        const entry = /** @type {NonNullable<(typeof stack)[number]>} */ (stack[i]);
        if (handler.end && !entry.closed) {
          handler.end(entry.tag, entry.attrs, autoGenerated, '', entry.lowerTag === 'p' && pHoldingTable.has(entry));
        }
      }
      truncateStack(stackIndex);
    }

    // Takes off the entries from `stackIndex` on, and those below them closed already
    function truncateStack(/** @type {number} */ stackIndex) {
      while (stackIndex && stack[stackIndex - 1]?.closed) {
        stackIndex--;
      }
      stack.length = stackIndex;
      stackVersion++;
      lastTag = stackIndex ? (stack[stackIndex - 1]?.tag ?? '') : '';
      lastTagLower = stackIndex ? (stack[stackIndex - 1]?.lowerTag ?? '') : '';
    }

    function closeIfFoundInCurrentTable(/** @type {string} */ tagName) {
      const stackIndex = findTagInCurrentTable(tagName);
      if (stackIndex >= 0) {
        // Close at the specific index to avoid re-searching
        parseEndTagAt(stackIndex);
        return true;
      }
      return false;
    }

    function closeCellInCurrentTable() {
      return closeIfFoundInCurrentTable('td') || closeIfFoundInCurrentTable('th');
    }

    // Browsers open a row for a cell and a section for a row where the source has no start tag
    // for them, and those stay open until an end tag or the next row or section closes them
    function noteImpliedTableParts(/** @type {string} */ lowerTagName) {
      const table = stack[findTagInCurrentTable('table')];
      if (!table) {
        return;
      }
      if (lowerTagName === 'tbody' || lowerTagName === 'tfoot' || lowerTagName === 'thead') {
        table.impliedRow = false;
        table.impliedSection = false;
        return;
      }
      table.impliedRow = lowerTagName !== 'tr' && (table.impliedRow || findTagInCurrentTable('tr') < 0);
      table.impliedSection = findTagInCurrentTable('tbody') < 0 && findTagInCurrentTable('tfoot') < 0 && findTagInCurrentTable('thead') < 0;
    }

    // The lenient attribute pattern takes characters into unquoted values that the strict
    // one rejects; the start tag has just been consumed, so it ends right before `pos`
    function reportUnquotedValueErrors(/** @type {{attrs: Array<Array<string | undefined>>, advance: number}} */ match) {
      let attrPos = pos - match.advance;
      for (const attr of match.attrs) {
        const text = attr[0] ?? '';
        attrPos = fullHtml.indexOf(text, attrPos);
        const surroundCount = handler.customAttrSurround ? handler.customAttrSurround.length : 0;
        const attrName = attr[baseIndex] ?? '';
        const nameQuote = attrName.includes('"') || attrName.includes("'") ? attrName.search(RE_ATTR_NAME_QUOTE) : -1;
        if (nameQuote !== -1) {
          reportParseError(attrPos + text.indexOf(attrName) + nameQuote, `Kept \`${attrName[nameQuote]}\` in attribute name`);
        }
        for (let i = 0; i <= surroundCount; i++) {
          // Unquoted values sit at index 5 of each surround block, and 4 behind the plain name
          const value = i < surroundCount ? attr[1 + i * NCP + 5] : attr[1 + surroundCount * NCP + 4];
          const errorIndex = value ? value.search(RE_UNQUOTED_VALUE_ERROR) : -1;
          if (value && errorIndex !== -1) {
            reportParseError(attrPos + text.lastIndexOf(value) + errorIndex, `Kept \`${value[errorIndex]}\` in unquoted attribute value`);
          }
        }
        attrPos += text.length;
      }
    }

    // Returns the lowercase name for the parse loop, or a Promise of it
    // when `handler.start` awaits (which only happens with attributes)
    function handleStartTag(/** @type {StartTagMatch} */ match) {
      const tagName = match.tagName;
      const lowerTagName = match.lowerTagName;
      let unarySlash = match.unarySlash;

      docStartsWithMarkup ||= docModeSettable;
      docModeSettable = false;
      if (handler.parseError) reportUnquotedValueErrors(match);
      // A plain loop, so a tag costs no closure allocation per attribute
      const rawAttrs = match.attrs;
      /** @type {HTMLAttribute[]} */
      const attrs = [];
      for (let i = 0; i < rawAttrs.length; i++) {
        const args = /** @type {Array<string | undefined>} */ (rawAttrs[i]);
        /** @type {string | undefined} */
        let name, value, customOpen, customClose, customAssign, quote;

        // Where `customAssign` sits; the value is in one of the three slots after it
        let assignIndex = -1;
        let j = 1;
        if (handler.customAttrSurround) {
          for (let s = 0, l = handler.customAttrSurround.length; s < l; s++, j += NCP) {
            name = args[j + 1];
            if (name) {
              assignIndex = j + 2;
              customOpen = args[j];
              customClose = args[j + 6];
              break;
            }
          }
        }

        if (!name && (name = args[j])) {
          assignIndex = j + 1;
        }

        if (name) {
          customAssign = args[assignIndex];
          if (typeof (value = args[assignIndex + 1]) !== 'undefined') {
            quote = '"';
          } else if (typeof (value = args[assignIndex + 2]) !== 'undefined') {
            quote = '\'';
          } else {
            value = args[assignIndex + 3];
            quote = '';
          }
        }

        attrs.push({
          name: name ?? '',
          value,
          customAssign: customAssign || '=',
          customOpen: customOpen || '',
          customClose: customClose || '',
          quote: quote || ''
        });
      }

      // HTML reads these as its own, so the foreign elements open end here
      if (namespaceInside(stack[stack.length - 1]) && (breaksOutOfForeignContent.has(lowerTagName) ||
          (lowerTagName === 'font' && attrs.some(attr => RE_FONT_BREAKOUT_ATTR.test(attr.name))))) {
        closeForeignContent();
      }

      const pIndex = stack.length ? (stack[stack.length - 1]?.pScope ?? -1) : -1;
      if (pIndex >= 0 && closesP.has(lowerTagName)) {
        if (lowerTagName !== 'table' || docMode === 'no-quirks') {
          parseEndTag('', stack[pIndex]?.tag ?? 'p');
        } else if (!docMode) {
          pHoldingTable.add(/** @type {object} */ (stack[pIndex]));
        }
      }
      // A row or cell start tag closes the row or cell still open in the same table,
      // which may sit deeper down the stack than the element that was opened last
      if (lowerTagName === 'tr') {
        if (!closeIfFoundInCurrentTable('tr')) {
          closeCellInCurrentTable();
        }
      } else if (lowerTagName === 'td' || lowerTagName === 'th') {
        closeCellInCurrentTable();
      } else if (lowerTagName === 'tbody' || lowerTagName === 'tfoot' || lowerTagName === 'thead') {
        if (!closeIfFoundInCurrentTable('tr')) {
          closeCellInCurrentTable();
        }
      }
      if (tablePartElements.has(lowerTagName)) {
        noteImpliedTableParts(lowerTagName);
      }
      if (lowerTagName === 'tbody') {
        if (!closeIfFoundInCurrentTable('tfoot')) {
          closeIfFoundInCurrentTable('thead');
        }
      } else if (lowerTagName === 'tfoot') {
        if (!closeIfFoundInCurrentTable('tbody')) {
          closeIfFoundInCurrentTable('thead');
        }
      } else if (lowerTagName === 'thead') {
        if (!closeIfFoundInCurrentTable('tbody')) {
          closeIfFoundInCurrentTable('tfoot');
        }
      }
      if (lowerTagName === 'col' && findTagInCurrentTable('colgroup') < 0) {
        lastTag = 'colgroup';
        lastTagLower = 'colgroup';
        pushOpenElement(lastTag, 'colgroup', []);
        if (handler.start) {
          handler.start(lastTag, [], false, '', true);
        }
      } else if (lowerTagName !== 'col' && lastTagLower === 'colgroup') {
        // Auto-close synthetic `<colgroup>` when a non-`col` element starts
        parseEndTag('', 'colgroup');
      }

      if (closeSelf.has(lowerTagName) && lastTagLower === lowerTagName) {
        parseEndTag('', tagName);
      }

      // Handle `dt`/`dd` cross-closing: `dt` followed by `dd`, or `dd` followed by `dt`
      if ((lowerTagName === 'dt' || lowerTagName === 'dd') && (lastTagLower === 'dt' || lastTagLower === 'dd')) {
        parseEndTag('', lastTag);
      }

      // HTML ignores the slash on a start tag—only in SVG and MathML does it close the
      // element, which `selfClosingSlash` extends back to every element
      const selfClosed = !!unarySlash && (handler.selfClosingSlash || startsForeignContent(lowerTagName));
      const unary = empty.has(lowerTagName) || (lowerTagName === 'html' && lastTagLower === 'head') || selfClosed;

      if (!unary) {
        const namespace = pushOpenElement(tagName, lowerTagName, attrs);
        lastTag = tagName;
        lastTagLower = lowerTagName;
        unarySlash = '';
        if (namespace === 'svg' && special.has(lowerTagName)) {
          sourcePos = pos;
        }
      }

      // `prevAttrs` feeds whitespace collapsing
      prevAttrs = attrs;

      // The name is returned so the parse loop can skip lowercasing it again
      const started = handler.start?.(tagName, attrs, unary, unarySlash, false, match.written);
      // What a slash closes reads as ended to the whitespace logic
      const token = selfClosed ? '/' + lowerTagName : lowerTagName;
      return isThenable(started) ? started.then(() => token) : token;
    }

    // Pushes an open element, noting the `p` in scope from within it: its own index
    // for a `p`, none past a scope boundary, foreign element, or `noscript` (which
    // holds text with scripting), and otherwise its parent’s; returns the namespace it sits in
    function pushOpenElement(/** @type {string} */ tag, /** @type {string} */ lowerTag, /** @type {HTMLAttribute[]} */ attrs) {
      const parent = stack.length ? stack[stack.length - 1] : undefined;
      // An `svg` start tag leads out of MathML from `annotation-xml`, as it does from HTML
      const namespace = lowerTag === 'svg' && parent?.lowerTag === 'annotation-xml' ? '' : namespaceInside(parent);
      let pScope = -1;
      if (!namespace) {
        if (lowerTag === 'p') {
          pScope = stack.length;
        } else if (parent && parent.pScope !== -1 && !buttonScopeBoundaries.has(lowerTag) && lowerTag !== 'svg' && lowerTag !== 'math' && lowerTag !== 'noscript') {
          // Most elements sit outside any `p`, so the boundary checks only run inside one
          pScope = parent.pScope;
        }
      }
      if (lowerTag === 'form' && !namespace && findTag('template') < 0) {
        formPointer = true;
      }
      if (!namespace && pos > fallbackEnd && fallbackElements.has(lowerTag)) {
        fallbackTag = lowerTag;
        fallbackEnd = findFallbackEnd();
      }
      stack.push({ tag, lowerTag, attrs, namespace, pScope, index: stack.length });
      stackVersion++;
      return namespace;
    }

    // `needle` must already be lowercase
    function findTag(/** @type {string} */ needle) {
      // The element opened last is the likeliest match
      const top = stack.length - 1;
      return stack[top]?.lowerTag === needle ? top : findOpen(needle);
    }

    // The index of the innermost open element of a name or kind, or `-1`; walking down the stack
    // instead would take quadratic time on stray end tags in deeply nested elements.
    // Entries are indexed once searched for, and those closed since are only taken out here.
    function findOpen(/** @type {string} */ key) {
      let i = stack.length;
      while (i && !stack[i - 1]?.indexed) {
        i--;
      }
      for (; i < stack.length; i++) {
        indexEntry(/** @type {NonNullable<(typeof stack)[number]>} */ (stack[i]));
      }
      const entries = entriesOpen.get(key);
      return entries ? dropClosed(entries) : -1;
    }

    function dropClosed(/** @type {typeof stack} */ entries) {
      let last = entries[entries.length - 1];
      while (last && (last.closed || stack[last.index] !== last)) {
        entries.pop();
        last = entries[entries.length - 1];
      }
      return last ? last.index : -1;
    }

    // Kinds start with a slash, which no tag name holds; each but `/form` takes in
    // all foreign elements, as these end every search for a scope
    function indexEntry(/** @type {NonNullable<(typeof stack)[number]>} */ entry) {
      const { lowerTag, namespace } = entry;
      entry.indexed = true;
      addOpen(lowerTag, entry);
      if (namespace || isSpecialOrBoundary(lowerTag)) {
        addOpen('/special', entry);
      }
      if (namespace || formattingScopeBoundaries.has(lowerTag)) {
        addOpen('/formatting', entry);
      }
      if (namespace || endTagScopeBoundaries.has(lowerTag)) {
        addOpen('/scope', entry);
      }
      if (namespace === 'svg' ? svgIntegrationPoints.has(lowerTag)
        : namespace ? mathIntegrationPoints.has(lowerTag) || lowerTag === 'annotation-xml'
          : endTagScopeBoundaries.has(lowerTag)) {
        addOpen('/form', entry);
      }
    }

    function addOpen(/** @type {string} */ key, /** @type {NonNullable<(typeof stack)[number]>} */ entry) {
      const entries = entriesOpen.get(key);
      if (entries) {
        dropClosed(entries);
        entries.push(entry);
      } else {
        entriesOpen.set(key, [entry]);
      }
    }

    // Closes the foreign elements open down to the nearest HTML element or
    // integration point, writing their end tags so that an SVG stays well-formed
    // for SVGO (none of them is an HTML `p`, so none can hold a table). This
    // doesn’t share the closing loop of `parseEndTag`, as that costs the hot
    // function about 1%.
    function closeForeignContent() {
      let stackIndex = stack.length;
      while (stackIndex && namespaceInside(stack[stackIndex - 1])) {
        stackIndex--;
      }
      parseEndTagAt(stackIndex, false);
    }

    // What a formatting element’s end tag meets among the elements open inside it
    //
    // @@ Reopen formatting on whitespace (`<p><a><div></div> <div>` should stay as is)
    function readFormattingScope(/** @type {number} */ stackIndex) {
      const boundary = findOpen('/formatting');
      if (boundary > stackIndex) {
        return stack[boundary]?.namespace ? 'foreign' : 'boundary';
      }
      return findOpen('/special') > stackIndex ? 'special' : '';
    }

    // A formatting element’s end tag leaves open the first special element in it, and is ignored
    // from beyond a scope boundary; returns whether either applied, or `false` to close as usual
    // https://html.spec.whatwg.org/multipage/parsing.html#adoption-agency-algorithm
    function closeFormattingElement(/** @type {number} */ stackIndex, /** @type {string} */ rest) {
      const scope = readFormattingScope(stackIndex);
      if (scope === 'boundary') {
        endTagDropped = true;
        handler.strayEnd?.();
        return true;
      }
      if (scope !== 'special') {
        return false;
      }
      closeOnly(stackIndex, rest);
      return true;
    }

    // What `</form>` does with the HTML `form` at `stackIndex` open: `'drop'` where browsers
    // ignore it, `'keep'` where it closes nothing but stays to clear the form element pointer,
    // and `''` where it closes the `form`
    // https://html.spec.whatwg.org/multipage/parsing.html#parsing-main-inbody
    function readFormEnd(/** @type {number} */ stackIndex, /** @type {boolean} */ inTemplate) {
      if (!inTemplate && !formPointer) {
        return 'drop';
      }
      if (findOpen('/form') > stackIndex) {
        return inTemplate ? 'drop' : 'keep';
      }
      return '';
    }

    // Outside a `template`, `</form>` closes the elements with implied end tags open
    // in the `form`, then the `form` alone; returns whether it did, or `readFormEnd`
    // dropped or kept it, or `false` to close as usual
    function closeForm(/** @type {number} */ stackIndex, /** @type {string} */ rest) {
      const inTemplate = findTag('template') >= 0;
      const action = readFormEnd(stackIndex, inTemplate);
      if (!inTemplate) {
        formPointer = false;
      }
      if (action === 'drop') {
        endTagDropped = true;
        handler.strayEnd?.();
        return true;
      }
      if (action === 'keep') {
        handler.end?.(stack[stackIndex]?.tag ?? 'form', [], false, rest);
        return true;
      }
      if (inTemplate) {
        return false;
      }
      let top = stack.length - 1;
      while (top > stackIndex && (stack[top]?.closed || (!stack[top]?.namespace && impliedEndTagElements.has(stack[top]?.lowerTag ?? '')))) {
        top--;
      }
      if (top === stackIndex) {
        return false;
      }
      if (top < stack.length - 1) {
        parseEndTagAt(top + 1);
      }
      closeOnly(stackIndex, rest);
      return true;
    }

    // Closes the element at `stackIndex`, which can’t be the last, leaving open what is open in it
    function closeOnly(/** @type {number} */ stackIndex, /** @type {string} */ rest) {
      const entry = /** @type {NonNullable<(typeof stack)[number]>} */ (stack[stackIndex]);
      handler.end?.(entry.tag, entry.attrs, false, rest, false, true);
      entry.closed = true;
      stackVersion++;
    }

    // Browsers ignore the end tag of an ordinary element with a special one open inside it
    function isBehindSpecialElement(/** @type {number} */ stackIndex) {
      const target = /** @type {NonNullable<(typeof stack)[number]>} */ (stack[stackIndex]);
      // `dialog` isn’t special, but its end tag closes what is open in it nevertheless
      if (target.namespace || isSpecialOrBoundary(target.lowerTag) || formattingElements.has(target.lowerTag) || tablePartElements.has(target.lowerTag) || ['dialog', 'math', 'svg'].includes(target.lowerTag)) {
        return false;
      }
      const boundary = findOpen('/special');
      return boundary > stackIndex && !stack[boundary]?.namespace;
    }

    // An end tag for a row or section whose start tag is implied by the cell or row open in it;
    // closes what is open within it (returning whether there is such a part)
    function closeImpliedTablePart(/** @type {string} */ lowerTagName) {
      if (!isImpliedTablePart(lowerTagName)) {
        return false;
      }
      const table = /** @type {NonNullable<(typeof stack)[number]>} */ (stack[findTagInCurrentTable('table')]);
      if (lowerTagName === 'tr') {
        closeCellInCurrentTable();
      } else {
        if (!closeIfFoundInCurrentTable('tr')) {
          closeCellInCurrentTable();
        }
        table.impliedSection = false;
      }
      table.impliedRow = false;
      return true;
    }

    function isImpliedTablePart(/** @type {string} */ lowerTagName) {
      const table = stack[findTagInCurrentTable('table')];
      return lowerTagName === 'tr' ? Boolean(table?.impliedRow) : tableSectionElements.has(lowerTagName) && Boolean(table?.impliedSection);
    }

    // Whether `parseEndTag` would drop this end tag, for the look-ahead
    function isDroppedEndTag(/** @type {string} */ lowerTagName) {
      const stackIndex = findEndTagTarget(lowerTagName);
      if (stackIndex >= 0) {
        if (lowerTagName === 'form' && !stack[stackIndex]?.namespace) {
          return readFormEnd(stackIndex, findTag('template') >= 0) === 'drop';
        }
        if (stackIndex === stack.length - 1) {
          return false;
        }
        if (formattingElements.has(lowerTagName) && !stack[stackIndex]?.namespace && readFormattingScope(stackIndex) === 'boundary') {
          return true;
        }
        return isBehindSpecialElement(stackIndex);
      }
      return !handler.partialMarkup && !formattingElements.has(lowerTagName) && lowerTagName !== 'br' && lowerTagName !== 'p' && !isImpliedTablePart(lowerTagName);
    }

    // Table parts end within their own table only
    function findEndTagTarget(/** @type {string} */ lowerTagName) {
      const stackIndex = stack.length - 1;
      if (stack[stackIndex]?.lowerTag === lowerTagName) {
        return stackIndex;
      }
      if (tablePartElements.has(lowerTagName) || lowerTagName === 'caption') {
        return findTagInCurrentTable(lowerTagName);
      }
      const target = findTag(lowerTagName);
      return target >= 0 && isOutOfScope(lowerTagName, target) ? -1 : target;
    }

    function isOutOfScope(/** @type {string} */ lowerTagName, /** @type {number} */ stackIndex) {
      if (!scopedEndTagElements.has(lowerTagName) || stack[stackIndex]?.namespace) {
        return false;
      }
      const boundary = Math.max(
        findOpen('/scope'),
        lowerTagName === 'p' ? findTag('button') : -1,
        lowerTagName === 'li' ? Math.max(findTag('ol'), findTag('ul')) : -1
      );
      return boundary > stackIndex && !stack[boundary]?.namespace;
    }

    function parseEndTag(/** @type {string} */ tag, /** @type {string} */ tagName) {
      docStartsWithMarkup ||= docModeSettable;
      docModeSettable = false;
      endTagDropped = false;
      let stackIndex;
      const lowerTagName = lowercase(tagName);

      // As with the start tags that break out of foreign content
      if (tag && (lowerTagName === 'p' || lowerTagName === 'br') && namespaceInside(stack[stack.length - 1])) {
        closeForeignContent();
      }

      // Find the closest opened tag of the same type
      if (tagName) {
        stackIndex = tag ? findEndTagTarget(lowerTagName) : findTag(lowerTagName);
      } else { // If no tag name is provided, clean shop
        stackIndex = 0;
      }

      // Whatever follows the name, which browsers drop but a custom fragment may stand in for
      const rest = tag.length > tagName.length + 3 ? tag.slice(tagName.length + 2, -1) : '';

      const closesTop = stackIndex === stack.length - 1;
      if (tag && !closesTop && stackIndex >= 0 && formattingElements.has(lowerTagName) && !stack[stackIndex]?.namespace && closeFormattingElement(stackIndex, rest)) {
        return lowerTagName;
      }
      if (tag && stackIndex >= 0 && lowerTagName === 'form' && !stack[stackIndex]?.namespace && closeForm(stackIndex, rest)) {
        return lowerTagName;
      }
      if (tag && !closesTop && stackIndex >= 0 && isBehindSpecialElement(stackIndex)) {
        endTagDropped = true;
        handler.strayEnd?.();
        return lowerTagName;
      }

      if (stackIndex >= 0) {
        // Close all the open elements, up the stack
        for (let i = stack.length - 1; i >= stackIndex; i--) {
          const entry = stack[i];
          if (handler.end && !entry?.closed) {
            handler.end(entry?.tag, entry?.attrs, i > stackIndex || !tag, i === stackIndex ? rest : '', entry?.lowerTag === 'p' && pHoldingTable.has(entry));
          }
        }

        truncateStack(stackIndex);
      } else if ((handler.partialMarkup || formattingElements.has(lowerTagName)) && tagName) {
        // In partial markup mode, preserve stray end tags, and those of formatting elements always;
        // a `</p>` isn’t optional then, as browsers may read it as an empty paragraph
        if (handler.end) {
          handler.end(tagName, [], false, rest, lowerTagName === 'p');
        }
      } else if (tag && closeImpliedTablePart(lowerTagName)) {
        if (handler.end) {
          handler.end(tagName, [], false, rest);
        }
      } else if (lowerTagName === 'br') {
        if (handler.start) {
          handler.start(tagName, [], true, '');
        }
      } else if (lowerTagName === 'p') {
        if (handler.start) {
          handler.start(tagName, [], false, '', true);
        }
        if (handler.end) {
          handler.end(tagName, []);
        }
      } else {
        // An end tag with nothing to close is dropped
        endTagDropped = Boolean(tag);
        handler.strayEnd?.();
      }
      // Returned so the parse loop can skip lowercasing the name again
      return lowerTagName;
    }
  }
}