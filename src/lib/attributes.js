/**
 * HTML attribute parsing, decoding, and minification
 */

import {
  RE_FALLBACK_END,
  RE_EVENT_ATTR_DEFAULT,
  RE_CAN_REMOVE_ATTR_QUOTES,
  RE_AMP_REFERENCE_ATTR,
  RE_CR,
  RE_ATTR_SELECTOR,
  RE_BASE_ELEMENT,
  RE_ATTR_WS_CHECK,
  RE_ATTR_WS_COLLAPSE,
  RE_STYLE_WS_COLLAPSE,
  RE_TABS_ONLY,
  RE_WS_CHAR,
  generalDefaults,
  tagDefaults,
  metaHttpEquivNoEffect,
  metaNamesNoEffect,
  targetSelfElements,
  tagDefaultsSVG,
  svgElementsInheritingByReference,
  namespaceHTML,
  namespaceSVG,
  namespaceMathML,
  namespaceXLink,
  executableScriptsMimetypes,
  keepScriptsMimetypes,
  isSimpleBoolean,
  isBooleanValue,
  collapsibleValues,
  srcsetElements,
  RE_EMPTY_ATTRIBUTE,
  RE_STYLE_ELEMENT,
  RE_STYLE_TAG
} from './constants.js';
import { trimWhitespace, collapseWhitespaceAll } from './whitespace.js';
import { shouldMinifyInnerHTML } from './options.js';
import { collectUsage } from './unused-css.js';
import { decodeAroundSpecial, escapeDelimiters, escapeSpecial, formsDelimiters, formsDelimitersEscaped, holdsSpecialReference } from './delimiters.js';
import { escapeXML, findAttr, identity, isThenable, lowercase, uniqueId } from './utils.js';

/** @import { ProcessedOptions } from './options.js' */

/**
 * @typedef {{ name: string, value?: string | undefined, quote?: string, customAssign?: string, customOpen?: string, customClose?: string }} HTMLAttribute
 *  Internal counterpart of the public typedef in htmlminifier.js—keep in sync.
 */

// Lazy-load entities (used for `decodeEntities`, event-handler attribute decoding
// before `minifyJS`, `srcdoc` decoding, and values SVGO reads)

/** @type {Promise<(text: string) => string> | undefined} */
let decodeHTMLAttributePromise;
/** @type {((text: string) => string) | undefined} The resolved `decodeHTMLAttribute`, once the lazy import above has settled */
let decodeHTMLAttributeFn;
async function getDecodeHTMLAttribute() {
  if (!decodeHTMLAttributePromise) {
    decodeHTMLAttributePromise = import('entities').then(m => (decodeHTMLAttributeFn = m.decodeHTMLAttribute));
  }
  return decodeHTMLAttributePromise;
}

const RE_ATTRIBUTE_ESCAPE = /["&\u00A0]/g;
const attributeEscapes = { '"': '&quot;', '&': '&amp;', '\u00A0': '&nbsp;' };

/**
 * Escapes a quoted attribute value, keeping `<` and `>` (unlike `entities` 9’s `escapeAttribute`)
 * @param {string} value
 * @returns {string}
 */
function escapeAttribute(value) {
  return value.replace(RE_ATTRIBUTE_ESCAPE, char => attributeEscapes[/** @type {'"' | '&' | '\u00A0'} */ (char)]);
}

/**
 * Escape the ampersands that browsers would read as starting a character reference
 * @param {string} value - Attribute value, decoded
 */
function escapeReferences(value) {
  return value && value.indexOf('&') !== -1 ? value.replace(RE_AMP_REFERENCE_ATTR, '&amp;') : value;
}

// In attribute values, names followed by `=` are no references
const RE_REFERENCE = /&(?:#[0-9]+|#x[0-9a-f]+|[0-9a-z]+(?![0-9a-z=]));?/gi;

/**
 * Decode an attribute value except for what may be part of template delimiters
 * @param {string} value - Attribute value, as written
 * @param {(text: string) => string} decode - `decodeHTMLAttribute`
 * @param {ProcessedOptions['delimiters']} delimiters
 */
function decodeAroundDelimiters(value, decode, delimiters) {
  // Custom fragments without literal delimiters don’t tell what they consist of
  if (delimiters.patterns.length) return value;
  const uid = uniqueId(value);
  /** @type {string[]} */
  const references = [];
  // The placeholders start and end so that they don’t affect how references next to them are read
  const masked = value.replace(RE_REFERENCE, reference => {
    if (!delimiters.pairs.some(([open]) => open.includes(decode(reference)))) return reference;
    // Without a semicolon, what’s decoded after it could become part of it
    return `<${uid}${references.push(reference.endsWith(';') ? reference : reference + ';') - 1}>`;
  });
  return escapeReferences(decode(masked)).replace(RE_CR, '&#13;')
    .replace(new RegExp(`<${uid}([0-9]+)>`, 'g'), (match, index) => references[+index] ?? match);
}

/**
 * Whether an escaped ampersand runs into a placeholder, for which a template may render the
 * rest of a character reference (e.g., `&amp;<?= $a ?>`), so that it has to stay escaped
 * @param {string} value - Attribute value, as written
 * @param {string[]} markers - What custom fragment and `htmlmin:ignore` placeholders hold
 * @param {(text: string) => string} toSource - Puts back what placeholders stand for
 */
function holdsOpenReference(value, markers, toSource) {
  if (value.indexOf('&') === -1) {
    return false;
  }
  return markers.some(marker => {
    if (value.indexOf(marker) === -1) {
      return false;
    }
    const pattern = new RegExp(`&(?:amp|#0*38|#x0*26);?#?[0-9a-z]*((?:\\t|<!--)${marker}[0-9]+(?:${marker}|-->))`, 'gi');
    // Placeholders include the whitespace around what they stand for
    return Array.from(value.matchAll(pattern)).some(match => !/^\s/.test(toSource(/** @type {string} */ (match[1]))));
  });
}

// Validators

/**
 * @param {string} text
 * @param {ProcessedOptions} options
 */
function isIgnoredComment(text, options) {
  for (const pattern of options.ignoreCustomComments) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * @param {string} attrName
 * @param {{customEventAttributes?: RegExp[]}} options
 * @param {string} [attrNameOut] - The name as written, for the patterns
 */
function isEventAttribute(attrName, options, attrNameOut = attrName) {
  const patterns = options.customEventAttributes;
  if (patterns) {
    for (const pattern of patterns) {
      if (pattern.test(attrNameOut)) {
        return true;
      }
    }
    return false;
  }
  return RE_EVENT_ATTR_DEFAULT.test(attrName);
}

/** @param {string} value */
function canRemoveAttributeQuotes(value) {
  // https://mathiasbynens.be/notes/unquoted-attribute-values
  return RE_CAN_REMOVE_ATTR_QUOTES.test(value);
}

/**
 * Remove duplicate attributes from an attribute list.
 * Per HTML spec, when an attribute appears multiple times, the first occurrence wins.
 * Duplicate attributes result in invalid HTML, so only the first is kept.
 * Names are compared as browsers do, regardless of case, in SVG and MathML, too.
 * @param {HTMLAttribute[]} attrs - Array of attribute objects with `name` property
 * @returns {HTMLAttribute[]} Deduplicated attribute array (modifies in place and returns)
 */
function deduplicateAttributes(attrs) {
  if (attrs.length < 2) {
    return attrs;
  }

  // Duplicates are rare, so the check allocates nothing. Most tags hold a few attributes,
  // which are faster compared with each other than in a set
  let hasDuplicates = false;
  if (attrs.length <= 8) {
    for (let i = 1; i < attrs.length && !hasDuplicates; i++) {
      const name = /** @type {HTMLAttribute} */ (attrs[i]).name;
      for (let j = 0; j < i; j++) {
        const other = /** @type {HTMLAttribute} */ (attrs[j]).name;
        if (name === other || (name.length === other.length && lowercase(name) === lowercase(other))) {
          hasDuplicates = true;
          break;
        }
      }
    }
  } else {
    const seen = new Set();
    for (const attr of attrs) {
      const key = lowercase(attr.name);
      if (seen.has(key)) {
        hasDuplicates = true;
        break;
      }
      seen.add(key);
    }
  }
  if (!hasDuplicates) {
    return attrs;
  }

  const seen = new Set();
  let writeIndex = 0;

  for (let i = 0; i < attrs.length; i++) {
    const attr = /** @type {HTMLAttribute} */ (attrs[i]);
    const key = lowercase(attr.name);

    if (!seen.has(key)) {
      seen.add(key);
      attrs[writeIndex++] = attr;
    }
  }

  attrs.length = writeIndex;
  return attrs;
}

// Names that can have a general or tag-specific default value, for the fast pre-check
// in `isAttributeRedundant` (a Set lookup beats two `Object.hasOwn` plus property reads);
// the legacy rules (`script[language|charset]`, `a[name]`) are named here explicitly
const redundantDefaultNames = new Set([...Object.keys(generalDefaults), 'language', 'charset', 'name']);
for (const defaults of Object.values(tagDefaults)) {
  for (const name of Object.keys(defaults)) {
    redundantDefaultNames.add(name);
  }
}

/**
 * Whether `xmlns` or `xmlns:xlink` repeats the namespace HTML puts the element or its
 * attributes in anyway
 * @param {string} attrName - In lowercase
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 */
function isNamespaceRedundant(attrName, attrValue, options) {
  // XML, which SVGO reads, needs the declarations, which go after it (see `minifySVG`)
  if (options.insideSVG && options.minifySVG) {
    return false;
  }
  if (attrName === 'xmlns') {
    if (!options.insideForeignContent) {
      return attrValue === namespaceHTML;
    }
    return attrValue === (options.namespaceForeign === 'math' ? namespaceMathML : namespaceSVG);
  }
  return Boolean(options.insideForeignContent) && attrValue === namespaceXLink;
}

/**
 * Whether `target=_self` is redundant, which it is not where a `base` element may set another
 * target—as far as the document shows, which partial markup does not
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 */
function isTargetSelfRedundant(attrValue, options) {
  // Matched as is, as padded it names a browsing context of its own
  if (options.partialMarkup || attrValue.toLowerCase() !== '_self') {
    return false;
  }
  // Written as markup or within a value
  const state = options.baseState;
  return !state || !(state.hasBase ??= RE_BASE_ELEMENT.test(state.source));
}

/**
 * The attribute names `style` elements in `source` select on, in lowercase
 * @param {string} source
 * @returns {Set<string>}
 */
function findSelectedAttributes(source) {
  /** @type {Set<string>} */
  const names = new Set();
  if (!RE_STYLE_ELEMENT.test(source)) {
    return names;
  }
  const addSelected = (/** @type {number} */ start, /** @type {number} */ end) => {
    for (const selector of source.slice(start, end).toLowerCase().matchAll(RE_ATTR_SELECTOR)) {
      names.add(/** @type {string} */ (selector[1]));
    }
  };
  // Scanned rather than matched, as a lazy pattern is quadratic on `style` tags left open
  let start = -1;
  RE_STYLE_TAG.lastIndex = 0;
  for (let match = RE_STYLE_TAG.exec(source); match; match = RE_STYLE_TAG.exec(source)) {
    if (match[0][1] !== '/') {
      if (start === -1) start = match.index;
    } else if (start !== -1) {
      addSelected(start, match.index);
      start = -1;
    }
  }
  // Browsers apply a `style` element the document ends in, but not one that is script text,
  // with a script’s end tag after it (without, `<script` before it is text of some other kind)
  if (start !== -1) {
    const before = source.slice(0, start).toLowerCase();
    if (before.lastIndexOf('<script') <= before.lastIndexOf('</script') || !source.slice(start).toLowerCase().includes('</script')) {
      addSelected(start, source.length);
    }
  }
  return names;
}

/**
 * Whether a style sheet of the document selects on the attribute, which removing it would break
 * @param {string} attrName
 * @param {ProcessedOptions} options
 */
function isAttributeSelected(attrName, options) {
  const state = options.baseState;
  return state !== undefined && (state.selectedAttrs ??= findSelectedAttributes(state.source)).has(attrName.toLowerCase());
}

/**
 * @param {string} tag - In lowercase
 * @param {string} attrName - In lowercase
 * @param {string} attrValue
 * @param {HTMLAttribute[]} attrs
 */
function isAttributeRedundantSVG(tag, attrName, attrValue, attrs) {
  const defaults = Object.hasOwn(tagDefaultsSVG, tag)
    ? /** @type {Record<string, string | string[]>} */ (/** @type {Record<string, unknown>} */ (tagDefaultsSVG)[tag])
    : undefined;
  const value = defaults && Object.hasOwn(defaults, attrName) ? defaults[attrName] : undefined;
  if (value === undefined) {
    return false;
  }
  if (svgElementsInheritingByReference.has(tag) && attrs.some(a => {
    const name = a.name.toLowerCase();
    return name === 'href' || name === 'xlink:href';
  })) {
    return false;
  }
  attrValue = trimWhitespace(attrValue.toLowerCase());
  return typeof value === 'string' ? attrValue === value : value.includes(attrValue);
}

/**
 * @param {string} tag
 * @param {string} attrName
 * @param {string} attrValue
 * @param {HTMLAttribute[]} attrs
 * @param {ProcessedOptions} options
 */
function isAttributeRedundant(tag, attrName, attrValue, attrs, options) {
  // Foreign names are as written (`viewBox`, `viewbox`), which the HTML parser reads alike
  if (options.insideForeignContent) {
    const attrNameLower = attrName.toLowerCase();
    if (attrNameLower === 'xmlns' || attrNameLower === 'xmlns:xlink') {
      return isNamespaceRedundant(attrNameLower, attrValue, options);
    }
    if (options.namespaceForeign !== 'svg') {
      return false;
    }
    const tagLower = tag.toLowerCase();
    if (tagLower === 'a' && attrNameLower === 'target') {
      return isTargetSelfRedundant(attrValue, options);
    }
    return isAttributeRedundantSVG(tagLower, attrNameLower, attrValue, attrs);
  }
  if (attrName === 'xmlns') {
    return isNamespaceRedundant(attrName, attrValue, options);
  }
  if (attrName === 'target' && targetSelfElements.has(tag)) {
    return isTargetSelfRedundant(attrValue, options);
  }
  // Without effect in HTML (unlike in foreign content, where it’s in the XML namespace)
  if (attrName === 'xml:lang') {
    return true;
  }

  // Fast path: Check if this element–attribute combination can possibly be redundant before
  // normalizing the value; own properties only, so `constructor` has no default
  if (!redundantDefaultNames.has(attrName)) {
    return false;
  }
  const generalDefault = Object.hasOwn(generalDefaults, attrName)
    ? /** @type {Record<string, string>} */ (generalDefaults)[attrName]
    : undefined;
  const tagAttrDefaults = Object.hasOwn(tagDefaults, tag)
    ? /** @type {Record<string, string>} */ (/** @type {Record<string, unknown>} */ (tagDefaults)[tag])
    : undefined;
  const tagDefault = tagAttrDefaults && Object.hasOwn(tagAttrDefaults, attrName) ? tagAttrDefaults[attrName] : undefined;

  // As written, for browsers match fragments case-sensitively and without trimming
  if (tag === 'a' && attrName === 'name') {
    const id = findAttr(attrs, 'id');
    const idValue = id?.value ?? '';
    // With `decodeEntities`, the name is decoded by now, the ID isn’t
    if (id === undefined || (options.decodeEntities && idValue.indexOf('&') !== -1)) {
      return false;
    }
    return options.collapseAttributeWhitespace ? collapseAttributeValue(idValue) === collapseAttributeValue(attrValue) : idValue === attrValue;
  }

  const isLegacyAttr = tag === 'script' && (attrName === 'language' || attrName === 'charset');

  // Without a default for this very attribute, nor a legacy rule, the value cannot be redundant
  if (generalDefault === undefined && tagDefault === undefined && !isLegacyAttr) {
    return false;
  }

  // As written, for a padded `language` makes a data block
  if (tag === 'script' && attrName === 'language') {
    return attrValue?.toLowerCase() === 'javascript';
  }

  // Value needs to be checked, so normalize it
  attrValue = attrValue ? trimWhitespace(attrValue.toLowerCase()) : '';

  if (tag === 'script' && attrName === 'charset' && !findAttr(attrs, 'src')) {
    return true;
  }
  if (tag === 'ol' && attrName === 'start' && findAttr(attrs, 'reversed')) {
    return false;
  }

  return attrValue === generalDefault || attrValue === tagDefault;
}

// Keywords like `module`, which browsers match as written, unlike MIME types
const scriptTypeKeywords = new Set(['module', 'importmap', 'speculationrules']);

function isPaddedScriptTypeKeyword(attrValue = '') {
  const trimmed = trimWhitespace(attrValue);
  return trimmed !== attrValue && scriptTypeKeywords.has(trimmed.toLowerCase());
}

// Whether trimming a `script` type would make a data block run
function isScriptTypeKeptAsWritten(attrValue = '') {
  return attrValue !== '' && (!trimWhitespace(attrValue) || isPaddedScriptTypeKeyword(attrValue));
}

// Types are matched as browsers do: With parameters, of only whitespace,
// or as a padded keyword, a type makes a data block
// https://html.spec.whatwg.org/multipage/scripting.html#prepare-the-script-element
function isScriptTypeAttribute(attrValue = '') {
  return attrValue === '' || (executableScriptsMimetypes.has(trimWhitespace(attrValue).toLowerCase()) && !isPaddedScriptTypeKeyword(attrValue));
}

// Whether SVGO would make a `script` data block run: It reads character references,
// and takes out whitespace that browsers match on, also other than ASCII whitespace
function isScriptTypeChangedBySVGO(attrValue = '') {
  if (isScriptTypeAttribute(attrValue)) {
    return false;
  }
  if (attrValue.indexOf('&') !== -1) {
    return true;
  }
  const compact = attrValue.replace(/\s+/g, '');
  return compact !== attrValue && (isScriptTypeAttribute(compact) || scriptTypeKeywords.has(compact.toLowerCase()));
}

// Whether a script without a `type` runs, its `language` being matched as written, too
function isScriptLanguageAttribute(attrValue = '') {
  return attrValue === '' || executableScriptsMimetypes.has(`text/${attrValue.toLowerCase()}`);
}

/**
 * @param {HTMLAttribute[]} attrs
 */
function hasExecutableScriptLanguage(attrs) {
  return isScriptLanguageAttribute(findAttr(attrs, 'language')?.value);
}

function keepScriptTypeAttribute(attrValue = '') {
  return keepScriptsMimetypes.has(trimWhitespace(attrValue).toLowerCase());
}

// Whether a `type` makes a classic script, which it can then be left out for
function isClassicScriptType(attrValue = '') {
  return isScriptTypeAttribute(attrValue) && !keepScriptTypeAttribute(attrValue);
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 */
function isExecutableScript(tag, attrs) {
  if (tag !== 'script') {
    return false;
  }
  const type = findAttr(attrs, 'type');
  return type ? isScriptTypeAttribute(type.value) : hasExecutableScriptLanguage(attrs);
}

// Attributes that decide whether something runs or applies (or, for `srcdoc`, hold markup)
const attributesDeciding = new Set(['attributename', 'http-equiv', 'language', 'rel', 'sandbox', 'shadowrootmode', 'srcdoc', 'type']);
// Elements whose unknown types aren’t those that load images or submit
const RE_CONTROL = /^(?:button|input)$/i;
// Within lists, too, as in `values`; browsers drop line breaks and tabs
const RE_SCRIPT_URL = /(?:^|[;=])[\0-\x20]*javascript:/i;
const RE_DATA_URL = /^[\0-\x20]*data:/i;

/**
 * Whether removing `htmlmin:ignore` comments from a value, where they’re text to browsers, may
 * have something run that doesn’t with them
 * @param {string} tag
 * @param {string} name
 * @param {string} value - With the comments
 * @param {string} valueOut - Without them
 * @param {(text: string) => string} decode - `decodeHTMLAttribute`
 */
function runsWithoutIgnoreComments(tag, name, value, valueOut, decode) {
  const nameLower = name.toLowerCase();
  // Other types of buttons and fields are harmless
  if (nameLower === 'type' && RE_CONTROL.test(tag)) return /image|submit/i.test(decode(valueOut));
  if (attributesDeciding.has(nameLower)) return true;
  const isScriptURL = (/** @type {string} */ text) => {
    const url = decode(text).replace(/[\t\n\r]+/g, '');
    return RE_SCRIPT_URL.test(url) || (tag.toLowerCase() === 'script' && RE_DATA_URL.test(url));
  };
  return isScriptURL(valueOut) && !isScriptURL(value);
}

// A `style` type is matched as written, a `link` type trimmed
function isStyleLinkTypeAttribute(attrValue = '', tag = 'style') {
  if (tag === 'link') {
    attrValue = trimWhitespace(attrValue);
  }
  return attrValue === '' || attrValue.toLowerCase() === 'text/css';
}

// @@ Check occasionally (next: end of 2027) if Angular still writes `ng-app-id` and needs support
/**
 * Whether a `style` element is one Angular rendered on the server, whose text has to stay
 * as written: Angular reuses it only where the text matches a component’s styles exactly
 *
 * @param {Array<{name: string}>} attrs
 */
function isAngularServerStyle(attrs) {
  return findAttr(attrs, 'ng-app-id') !== undefined;
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 */
function isStyleElement(tag, attrs) {
  if (tag !== 'style') {
    return false;
  }
  return isStyleLinkTypeAttribute(findAttr(attrs, 'type')?.value);
}

/**
 * Whether an attribute collapses to its name; lower-cases the value only for the few names
 * that depend on it
 *
 * @param {string} name - In lowercase
 * @param {string} attrValue
 * @param {string} tag
 * @param {string[]} markers - What custom fragment and `htmlmin:ignore` placeholders hold
 */
function collapsesToBooleanName(name, attrValue, tag, markers) {
  const simple = isSimpleBoolean.has(name);
  if (!simple && name !== 'hidden' && name !== 'draggable' && !collapsibleValues.has(name)) {
    return false;
  }
  // Custom elements define what their attributes mean, and `marquee` counts its loops
  if (tag.includes('-') || (name === 'loop' && tag.toLowerCase() === 'marquee')) {
    return false;
  }
  // Template code and ignored markup are not the minifier’s to remove
  if (markers.some(marker => attrValue.indexOf(marker) !== -1)) {
    return false;
  }
  if (simple) {
    return true;
  }
  const values = collapsibleValues.get(name);
  if (values) {
    return values.has(attrValue.toLowerCase());
  }
  // What a reference decodes to, the value as written doesn’t show
  if ((name === 'hidden' || name === 'draggable') && attrValue.indexOf('&') !== -1) {
    return false;
  }
  // Any other value means the hidden state, which the bare attribute does, too
  if (name === 'hidden') {
    return attrValue.toLowerCase() !== 'until-found';
  }
  return name === 'draggable' && !isBooleanValue.has(attrValue.toLowerCase());
}

const uriTypeAttributes = new Map([
  ['a', new Set(['href'])],
  ['area', new Set(['href'])],
  ['audio', new Set(['src'])],
  ['base', new Set(['href'])],
  ['blockquote', new Set(['cite'])],
  ['button', new Set(['formaction'])],
  ['del', new Set(['cite'])],
  ['embed', new Set(['src'])],
  ['form', new Set(['action'])],
  ['frame', new Set(['longdesc', 'src'])],
  ['head', new Set(['profile'])],
  ['iframe', new Set(['src'])],
  ['img', new Set(['longdesc', 'src', 'usemap'])],
  ['input', new Set(['formaction', 'src', 'usemap'])],
  ['ins', new Set(['cite'])],
  ['link', new Set(['href'])],
  ['object', new Set(['classid', 'codebase', 'data', 'usemap'])],
  ['q', new Set(['cite'])],
  ['script', new Set(['src'])],
  ['source', new Set(['src'])],
  ['track', new Set(['src'])],
  ['video', new Set(['poster', 'src'])]
]);

/**
 * @param {string} attrName
 * @param {string} tag
 */
function isUriTypeAttribute(attrName, tag) {
  const set = uriTypeAttributes.get(tag);
  return set ? set.has(attrName) : false;
}

const numberTypeAttributes = new Map([
  ['a', new Set(['tabindex'])],
  ['area', new Set(['tabindex'])],
  ['button', new Set(['tabindex'])],
  ['col', new Set(['span'])],
  ['colgroup', new Set(['span'])],
  ['input', new Set(['maxlength', 'tabindex'])],
  ['object', new Set(['tabindex'])],
  ['select', new Set(['size', 'tabindex'])],
  ['td', new Set(['colspan', 'rowspan'])],
  ['textarea', new Set(['cols', 'rows', 'tabindex'])],
  ['th', new Set(['colspan', 'rowspan'])]
]);

/**
 * @param {string} attrName
 * @param {string} tag
 */
function isNumberTypeAttribute(attrName, tag) {
  const set = numberTypeAttributes.get(tag);
  return set ? set.has(attrName) : false;
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 * @param {string} value - In lowercase
 */
function isLinkType(tag, attrs, value) {
  if (tag !== 'link') return false;
  return (findAttr(attrs, 'rel')?.value ?? '').toLowerCase().split(/\s+/).includes(value);
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 * @param {string} attrName
 */
function isMediaQuery(tag, attrs, attrName) {
  return attrName === 'media' && (isLinkType(tag, attrs, 'stylesheet') || isStyleElement(tag, attrs));
}

/**
 * @param {string} attrName
 * @param {string} tag
 */
function isSrcset(attrName, tag) {
  return (attrName === 'srcset' && srcsetElements.has(tag)) ||
    (attrName === 'imagesrcset' && tag === 'link');
}

// Whitespace (as `\s`) and comma for the `srcset` parser, with ASCII checked by code first
/** @param {number} code */
function isWsChar(code) {
  return code === 32 || (code >= 9 && code <= 13) ||
    (code > 127 && RE_WS_CHAR.test(String.fromCharCode(code)));
}

/** @param {number} code */
function isWsOrComma(code) {
  return code === 44 /* , */ || isWsChar(code);
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 */
function isMetaViewport(tag, attrs) {
  return tag === 'meta' && findAttr(attrs, 'name')?.value?.toLowerCase() === 'viewport';
}

/**
 * @param {string} tag
 * @param {HTMLAttribute[]} attrs
 */
function isContentSecurityPolicy(tag, attrs) {
  return tag === 'meta' && findAttr(attrs, 'http-equiv')?.value?.toLowerCase() === 'content-security-policy';
}

/**
 * Whether a `meta` element has no effect in any current browser, holding no more than the
 * `http-equiv` or `name` that says so, and `content`
 * @param {HTMLAttribute[]} attrs - Deduplicated
 * @param {string[]} markers - What custom fragment and `htmlmin:ignore` placeholders hold
 */
function isMetaWithoutEffect(attrs, markers) {
  let hasKey = false;
  for (const attr of attrs) {
    const name = attr.name.toLowerCase();
    const value = attr.value ?? '';
    if (attr.customOpen || attr.customClose || markers.some(marker => value.indexOf(marker) !== -1)) {
      return false;
    }
    if (name === 'http-equiv' || name === 'name') {
      if (!(name === 'name' ? metaNamesNoEffect : metaHttpEquivNoEffect).has(value.toLowerCase())) {
        return false;
      }
      hasKey = true;
    } else if (name !== 'content') {
      return false;
    }
  }
  return hasKey;
}

/**
 * The charset a `content` value declares, as browsers extract it, if any
 * https://html.spec.whatwg.org/multipage/urls-and-fetching.html#algorithm-for-extracting-a-character-encoding-from-a-meta-element
 * @param {string} value
 * @returns {string | undefined}
 */
function extractCharset(value) {
  const re = /charset[\t\n\f\r ]*(=)?[\t\n\f\r ]*/gi;
  let match;
  while ((match = re.exec(value))) {
    if (!match[1]) {
      continue;
    }
    const start = re.lastIndex;
    const quote = value.charAt(start);
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, start + 1);
      return end === -1 ? undefined : value.slice(start + 1, end);
    }
    return value.slice(start).split(/[\t\n\f\r ;]/, 1)[0];
  }
  return undefined;
}

/**
 * Replace a `meta` element’s `http-equiv=Content-Type` and `content` with the `charset` they
 * declare, which browsers read the same
 * @param {HTMLAttribute[]} attrs - Deduplicated; changed in place
 * @param {string[]} markers - What custom fragment and `htmlmin:ignore` placeholders hold
 */
function replaceContentTypePragma(attrs, markers) {
  if (attrs.length !== 2 || attrs.some(attr => attr.customOpen || attr.customClose)) {
    return;
  }
  const httpEquiv = findAttr(attrs, 'http-equiv');
  const content = findAttr(attrs, 'content');
  if (!httpEquiv || !content || (httpEquiv.value ?? '').toLowerCase() !== 'content-type') {
    return;
  }
  const value = content.value ?? '';
  // Character references are left to the attribute, which browsers decode before extracting
  const charset = value.indexOf('&') !== -1 || markers.some(marker => value.indexOf(marker) !== -1) ? undefined : extractCharset(value);
  if (charset && trimWhitespace(charset)) {
    attrs.splice(0, 2, { ...content, name: 'charset', value: charset });
  }
}

/**
 * A `rel` value without repeated keywords, nor ones others imply
 * @param {string} tag - In lowercase
 * @param {string} attrValue
 */
function cleanRelKeywords(tag, attrValue) {
  const keywords = trimWhitespace(attrValue).split(RE_ATTR_WS_COLLAPSE);
  const seen = new Set();
  for (const keyword of keywords) {
    seen.add(keyword.toLowerCase());
  }
  // Only Internet Explorer needed `shortcut`; `noreferrer` implies `noopener` (as does
  // `target=_blank`, but only since Chrome 88, Firefox 79, and Safari 12.1 [TBC])
  const implied = tag === 'link' && seen.has('icon')
    ? 'shortcut'
    : (tag === 'a' || tag === 'area' || tag === 'form') && seen.has('noreferrer') ? 'noopener' : '';
  if (seen.size === keywords.length && !seen.has(implied)) {
    return attrValue;
  }
  seen.clear();
  return keywords.filter(keyword => {
    const keywordLower = keyword.toLowerCase();
    if (keywordLower === implied || seen.has(keywordLower)) {
      return false;
    }
    seen.add(keywordLower);
    return true;
  }).join(' ');
}

/**
 * @param {string} tag
 * @param {string} attrName
 * @param {string | undefined} attrValue
 * @param {{removeEmptyAttributes?: boolean | Function}} options
 * @param {string} [tagOut] - The tag name as written, for the hook
 * @param {string} [attrNameOut] - The attribute name as written, for the hook
 */
function canDeleteEmptyAttribute(tag, attrName, attrValue, options, tagOut = tag, attrNameOut = attrName) {
  const isValueEmpty = !attrValue || attrValue.trim() === '';
  if (!isValueEmpty) {
    return false;
  }
  if (typeof options.removeEmptyAttributes === 'function') {
    return options.removeEmptyAttributes(attrNameOut, tagOut);
  }
  // Browsers add attributes of a later `html` or `body` start tag that the first one lacks
  if ((tag === 'html' || tag === 'body') && attrName.startsWith('on')) return false;
  return (tag === 'input' && attrName === 'value') || RE_EMPTY_ATTRIBUTE.test(attrName);
}

/**
 * The name to write and to hand to hooks: as in the source for HTML names under
 * `caseSensitive`, as named otherwise (foreign names are named as written anyway)
 * @param {HTMLAttribute} attr
 * @param {string} attrName
 * @param {ProcessedOptions} options
 */
function nameAttrOut(attr, attrName, options) {
  return options.namesAsWritten && options.name === lowercase ? attr.name : attrName;
}

/**
 * Whether `removeEmptyAttributes` removes the attribute
 * @param {string} tag
 * @param {string} attrName
 * @param {string | undefined} attrValue
 * @param {ProcessedOptions} options
 * @param {string} [tagOut]
 * @param {string} [attrNameOut]
 */
function removesEmptyAttribute(tag, attrName, attrValue, options, tagOut = tag, attrNameOut = attrName) {
  return Boolean(options.removeEmptyAttributes) &&
    canDeleteEmptyAttribute(tag, attrName, attrValue, options, tagOut, attrNameOut) &&
    !isAttributeSelected(attrName, options);
}

// Cleaners

const collapseAttributeWhitespaceExempt = new Set(['pattern', 'placeholder', 'title']);
// `value` whitespace matters only on form-submission and machine-readable elements
const valueWhitespaceExemptElements = new Set(['button', 'data', 'input', 'option', 'param']);

const RE_CSS_STRING_CLOSED = /"[^"\n\r\f]*"|'[^'\n\r\f]*'/g;
// Where quotes may not delimit strings: escapes, comments, other references, and unquoted URLs
const RE_CSS_STRINGS_UNCLEAR = /\\|\/\*|&(?!(?:amp|gt|lt|nbsp);)|url\([ \n\r\t\f]*[^ \n\r\t\f"']/i;
const RE_CSS_ESCAPE_END = /(?:\\|&(?:bsol|#0*92|#x0*5c);?)$/i;

/**
 * Whether CSS may have quotes that don’t pair up as strings
 * @param {string} value
 */
function holdsUnclearStrings(value) {
  if (!/["'&]/.test(value)) return false;
  const css = value.replace(/&(?:quot|#0?34|#x22);/gi, '"').replace(/&(?:apos|#0?39|#x27);/gi, '\'');
  return RE_CSS_STRINGS_UNCLEAR.test(css) || /["']/.test(css.replace(RE_CSS_STRING_CLOSED, ''));
}

/**
 * Whether collapsing whitespace outside of strings could still change how browsers read the CSS
 * @param {string} value
 */
function isStyleWhitespaceUnclear(value) {
  return /[\\&]/.test(value) || holdsUnclearStrings(value);
}

/**
 * Whether SVGO, which collapses whitespace in attributes, could change how browsers read the CSS
 * @param {string} value
 */
function isStyleChangedBySVGO(value) {
  return /\s{2}|[\n\r\t\f]|&/.test(value) && (value.includes('\\') || holdsUnclearStrings(value));
}

/**
 * Trim a `style` value, except for an end that an unclosed string or URL, or an escape, may hold
 * @param {string} value
 */
function trimStyle(value) {
  const trimmed = trimWhitespace(value);
  if (!trimmed || value.endsWith(trimmed)) return trimmed;
  const keepsEnd = RE_CSS_ESCAPE_END.test(trimmed) || holdsUnclearStrings(trimmed) ||
    trimmed.toLowerCase().lastIndexOf('url(') > trimmed.lastIndexOf(')');
  return keepsEnd ? value.slice(value.indexOf(trimmed)) : trimmed;
}

/**
 * Whether `collapseAttributeWhitespace` goes for an attribute, event handlers aside
 * @param {string} tag
 * @param {string} attrName
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 */
function canCollapseAttributeWhitespace(tag, attrName, attrValue, options) {
  return Boolean(options.collapseAttributeWhitespace) && !collapseAttributeWhitespaceExempt.has(attrName) &&
    !(attrName === 'value' && valueWhitespaceExemptElements.has(tag)) &&
    !(attrName.toLowerCase() === 'encoding' && tag.toLowerCase() === 'annotation-xml') &&
    !(attrName.toLowerCase() === 'type' && (tag === 'style' || RE_CONTROL.test(tag))) && !(tag === 'script' && attrName === 'language') &&
    !(attrName.toLowerCase() === 'style' && isStyleWhitespaceUnclear(attrValue));
}

/**
 * Whether whitespace within an attribute’s value stays as written
 * @param {string} tag
 * @param {string} attrName
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 * @param {string} attrNameOut - The name as written, for the patterns
 */
function keepsAttributeWhitespace(tag, attrName, attrValue, options, attrNameOut) {
  return attrName !== 'class' && (!canCollapseAttributeWhitespace(tag, attrName, attrValue, options) || isEventAttribute(attrName, options, attrNameOut));
}

/**
 * @param {string} value
 * @param {string[]} [markers] - What custom fragment and `htmlmin:ignore` placeholders hold
 * @param {boolean} [isStyle] - Whether to keep whitespace in CSS strings
 * @returns {string}
 */
function collapseAttributeValue(value, markers = [], isStyle = false) {
  // Fast path: Only process if whitespace exists (avoids regex overhead on clean values)
  if (!RE_ATTR_WS_CHECK.test(value)) {
    return value;
  }
  value = trimWhitespace(value);
  if (!markers.some(marker => value.indexOf(marker) !== -1)) {
    return isStyle
      ? value.replace(RE_STYLE_WS_COLLAPSE, run => /^["']/.test(run) ? run : ' ')
      : value.replace(RE_ATTR_WS_COLLAPSE, ' ');
  }
  // Placeholders come padded with a tab on each side, which restoring them drops; as spaces,
  // they would stay, while other tabs (e.g., decoded ones) must become a space that stays
  return value.replace(isStyle ? RE_STYLE_WS_COLLAPSE : RE_ATTR_WS_COLLAPSE, (run, offset) => {
    if (/^["']/.test(run)) return run;
    if (!RE_TABS_ONLY.test(run)) {
      return ' ';
    }
    const paddingBefore = markers.some(marker => value.endsWith(marker, offset)) ? '\t' : '';
    const paddingAfter = markers.some(marker => value.startsWith(marker, offset + run.length)) ? '\t' : '';
    return run.length > paddingBefore.length + paddingAfter.length ? paddingBefore + ' ' + paddingAfter : run;
  });
}

/**
 * Drop repeated names from a whitespace-separated class list, keeping the first of each.
 * @param {string} value
 * @returns {string}
 */
function dedupeClassNames(value) {
  if (!RE_ATTR_WS_CHECK.test(value)) {
    return value;
  }
  const names = value.split(RE_ATTR_WS_COLLAPSE);
  // As with attributes, a short list is faster checked name by name than through a set
  if (names.length <= 16) {
    for (let i = 1; i < names.length; i++) {
      if (names.lastIndexOf(/** @type {string} */ (names[i]), i - 1) !== -1) {
        return [...new Set(names)].join(' ');
      }
    }
    return value;
  }
  const unique = new Set(names);
  return unique.size === names.length ? value : [...unique].join(' ');
}

// Returns the cleaned attribute value directly (sync) or as a Promise (async);
// callers must handle both cases—use `isThenable()` to distinguish
/**
 * @param {string} tag
 * @param {string} attrName
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 * @param {HTMLAttribute[]} attrs
 * @param {Function} minifyHTMLSelf
 * @param {string[]} [markers] - What custom fragment and `htmlmin:ignore` placeholders hold
 * @param {string} [attrNameOut] - The name as written, for the patterns
 */
function cleanAttributeValue(tag, attrName, attrValue, options, attrs, minifyHTMLSelf, markers = [], attrNameOut = attrName) {
  const isEventAttr = isEventAttribute(attrName, options, attrNameOut);

  // Emptied, a `script` type of only whitespace would make the data block run,
  // as would a padded keyword when trimmed
  if (tag === 'script' && attrName === 'type' && isScriptTypeKeptAsWritten(attrValue)) {
    return trimWhitespace(attrValue) ? attrValue : ' ';
  }

  // Special spaces (no-break space, hair space, etc.) stay, for consistency
  // with `collapseWhitespace`; an `annotation-xml` encoding is matched as written,
  // and with spaces taken out could make the element hold HTML, as are a `style` type
  // and a `script` language, which could make the style sheet apply and the script run
  if (canCollapseAttributeWhitespace(tag, attrName, attrValue, options) && !isEventAttr) {
    attrValue = collapseAttributeValue(attrValue, markers, attrName.toLowerCase() === 'style');
  }

  if (isEventAttr) {
    attrValue = trimWhitespace(attrValue).replace(/^javascript:\s*/i, '');
    if (options.minifyJS === identity) {
      return attrValue;
    }
    const minifyHandler = (/** @type {string} */ code) => {
      const result = options.minifyJS(code, true);
      // With `decodeEntities`, `normalizeAttrFinish` escapes the value
      const finish = (/** @type {string} */ minified) => options.decodeEntities ? minified : escapeReferences(minified);
      if (isThenable(result)) {
        return result.then(finish, (/** @type {Error} */ err) => {
          if (!options.continueOnMinifyError) throw err;
          options.log(err);
          return attrValue;
        });
      }
      return finish(result);
    };
    // Browsers decode attribute values before running event-handler JS—
    // decode first so the minifier gets valid JavaScript
    if (!options.decodeEntities && attrValue.indexOf('&') !== -1) {
      return getDecodeHTMLAttribute().then(decode => minifyHandler(decode(attrValue)));
    }
    return minifyHandler(attrValue);
  }

  if (attrName === 'class') {
    attrValue = trimWhitespace(attrValue);
    // Names around a fragment placeholder (`ignoreCustomFragments`, `htmlmin:ignore`)
    // may not repeat once a template renders
    const holdsFragment = markers.some(marker => attrValue.indexOf(marker) !== -1);
    if (options.sortClassNames) {
      // `createSortFns` has replaced any truthy non-function value by now
      attrValue = /** @type {(value: string) => string} */ (options.sortClassNames)(attrValue);
    } else {
      attrValue = collapseWhitespaceAll(attrValue);
    }
    return holdsFragment ? attrValue : dedupeClassNames(attrValue);
  }

  if (isUriTypeAttribute(attrName, tag)) {
    attrValue = trimWhitespace(attrValue);
    if (isLinkType(tag, attrs, 'canonical')) {
      return attrValue;
    }
    const result = options.minifyURLs(attrValue);
    if (isThenable(result)) {
      return result
        .then((/** @type {unknown} */ out) => typeof out === 'string' ? out : attrValue)
        .catch((/** @type {Error} */ err) => {
          if (!options.continueOnMinifyError) throw err;
          options.log(err);
          return attrValue;
        });
    }
    return typeof result === 'string' ? result : attrValue;
  }

  if (isNumberTypeAttribute(attrName, tag)) {
    return trimWhitespace(attrValue);
  }

  if (attrName === 'style') {
    attrValue = trimStyle(attrValue);
    if (attrValue) {
      if (attrValue.endsWith(';') && !/&#?[0-9a-zA-Z]+;$/.test(attrValue)) {
        attrValue = trimStyle(attrValue.slice(0, -1)) + ';';
      }
      // CSS of nothing but properties without values (`color:`, `margin:;padding:`) is empty,
      // except for custom properties (`--x:`)
      const dropEmpty = (/** @type {string} */ css) => css && /^(?:(?!--)[a-z-]+:[;\s]*)+$/i.test(css) ? '' : css;
      if (options.minifyCSS === identity) {
        return dropEmpty(attrValue);
      }
      const minifyStyle = async (/** @type {string} */ code) => {
        try {
          const result = await options.minifyCSS(code, 'inline', options.cssContext) ?? code;
          // Left alone (e.g., by `canMinifyCSS`), the value stays as written
          if (result === code) return dropEmpty(attrValue);
          const minified = dropEmpty(result);
          // With `decodeEntities`, `normalizeAttrFinish` escapes the value
          return options.decodeEntities ? minified : escapeReferences(minified);
        } catch (err) {
          if (!options.continueOnMinifyError) throw err;
          options.log(/** @type {Error} */ (err));
          return attrValue;
        }
      };
      // As with event handlers, minify what browsers read
      if (!options.decodeEntities && attrValue.indexOf('&') !== -1) {
        return getDecodeHTMLAttribute().then(decode => minifyStyle(decode(attrValue)));
      }
      return minifyStyle(attrValue);
    }
    return attrValue;
  }

  if (isSrcset(attrName, tag)) {
    // Split into image candidate strings following the spec parsing algorithm
    // (https://html.spec.whatwg.org/multipage/images.html#parsing-a-srcset-attribute);
    // a naive split on commas would corrupt URLs that contain commas
    const value = trimWhitespace(attrValue);
    /** @type {string[]} */
    const candidates = [];
    let pos = 0;
    while (pos < value.length) {
      // Skip whitespace and separator commas
      while (pos < value.length && isWsOrComma(value.charCodeAt(pos))) pos++;
      if (pos >= value.length) break;
      const start = pos;
      // URL: a run of non-whitespace characters (which may contain commas)
      while (pos < value.length && !isWsChar(value.charCodeAt(pos))) pos++;
      if (value.charAt(pos - 1) === ',') {
        // Trailing comma(s) end the candidate—a URL without descriptor
        candidates.push(value.slice(start, pos).replace(/(?<!,),+$/, ''));
        continue;
      }
      // Descriptor: everything up to the next comma outside parentheses
      let inParens = false;
      while (pos < value.length) {
        const code = value.charCodeAt(pos);
        if (!inParens && code === 44 /* , */) break;
        if (code === 40 /* ( */) inParens = true;
        else if (code === 41 /* ) */) inParens = false;
        pos++;
      }
      candidates.push(trimWhitespace(value.slice(start, pos)));
    }
    const processed = candidates.map(candidate => {
      let url = candidate;
      let descriptor = '';
      const match = candidate.match(/(?<!\s)\s+([1-9][0-9]*w|[0-9]+(?:\.[0-9]+)?x)$/);
      if (match) {
        url = url.slice(0, -match[0].length);
        const group = match[1] ?? '';
        const num = +group.slice(0, -1);
        const suffix = group.slice(-1);
        if (num !== 1 || suffix !== 'x') {
          descriptor = ' ' + num + suffix;
        }
      }
      const out = options.minifyURLs(url);
      if (isThenable(out)) {
        return out
          .then((/** @type {unknown} */ result) => (typeof result === 'string' ? result : url) + descriptor)
          .catch((/** @type {Error} */ err) => {
            if (!options.continueOnMinifyError) throw err;
            options.log(err);
            return url + descriptor;
          });
      }
      return (typeof out === 'string' ? out : url) + descriptor;
    });
    if (processed.some(isThenable)) {
      return Promise.all(processed).then(results => results.join(', '));
    }
    return processed.join(', ');
  }

  if (attrName === 'rel' && options.removeRedundantAttributes && !options.insideForeignContent) {
    // Which keywords a template renders, the value doesn’t show
    return markers.some(marker => attrValue.indexOf(marker) !== -1) ? attrValue : cleanRelKeywords(tag, attrValue);
  }

  if (attrName === 'content' && isMetaViewport(tag, attrs)) {
    const collapsed = attrValue.replace(/\s+/g, '').replace(/(?<![0-9])[0-9]+\.[0-9]+/g, function (numString) {
      // 0.90000 → 0.9
      // 1.0 → 1
      // 1.0001 → 1.0001 (unchanged)
      return (+numString).toString();
    });
    return formsDelimiters(attrValue, collapsed, options.delimiters) ? attrValue : collapsed;
  }

  if (attrName.toLowerCase() === 'content' && isContentSecurityPolicy(tag, attrs)) {
    return collapseWhitespaceAll(attrValue);
  }

  if (options.customAttrCollapse && options.customAttrCollapse.test(attrNameOut)) {
    const collapsed = trimWhitespace(attrValue.replace(/ ?[\n\r]+ ?/g, '').replace(/\s{2,}/g, options.conservativeCollapse ? ' ' : ''));
    return formsDelimiters(attrValue, collapsed, options.delimiters) ? attrValue : collapsed;
  }

  if (tag === 'script' && attrName === 'type') {
    return trimWhitespace(attrValue.replace(/;\s+/g, ';').replace(/(?<!\s)\s+;/g, ';'));
  }

  if (isMediaQuery(tag, attrs, attrName)) {
    attrValue = trimWhitespace(attrValue);
    // Only media queries with features (in parentheses) need minifying; media types like `all`,
    // `screen`, or `print` are minimal already
    if (!/[()]/.test(attrValue)) {
      return attrValue;
    }
    const originalAttrValue = attrValue;
    const cssResult = options.minifyCSS(attrValue, 'media', options.cssContext);
    if (isThenable(cssResult)) {
      return cssResult.catch((/** @type {Error} */ err) => {
        if (!options.continueOnMinifyError) throw err;
        options.log(err);
        return originalAttrValue;
      });
    }
    return cssResult ?? attrValue;
  }

  if (tag === 'iframe' && attrName === 'srcdoc') {
    // Fast path: Skip if nothing would change
    if (!shouldMinifyInnerHTML(options)) {
      return attrValue;
    }
    // What placeholders stand for is not decoded, so how browsers read it is unknown
    if (markers.some(marker => attrValue.indexOf(marker) !== -1)) {
      options.log('Keeping a `srcdoc` attribute as written, as it holds a custom fragment or `htmlmin:ignore` block');
      return attrValue;
    }
    return minifySrcdoc(attrValue, options, minifyHTMLSelf);
  }

  return attrValue;
}

/**
 * Recursively minify the document an `iframe srcdoc` attribute holds.
 *
 * Browsers resolve character references before parsing `srcdoc`, so an
 * entity-encoded document is decoded first (unless `decodeEntities` already
 * did) and re-encoded afterwards—but only then; in a literal value, only
 * ampersands that would start a character reference are escaped.
 *
 * @param {string} attrValue
 * @param {ProcessedOptions} options
 * @param {Function} minifyHTMLSelf
 * @returns {Promise<string>}
 */
async function minifySrcdoc(attrValue, options, minifyHTMLSelf) {
  let markup = attrValue;
  let wasEncoded = false;
  if (!options.decodeEntities && attrValue.indexOf('&') !== -1) {
    const decode = await getDecodeHTMLAttribute();
    markup = decode(attrValue);
    wasEncoded = markup !== attrValue;
  }

  // The inner document sees none of the parent’s markup, so its `base` element is its own,
  // and its style sheets minify against the symbols the `srcdoc` content references itself
  const srcdocOptions = { ...options, baseState: { hasBase: undefined, source: markup }, insideSrcdoc: true };
  if (options.removeUnusedCSS && RE_STYLE_ELEMENT.test(markup)) {
    const decode = markup.indexOf('&') !== -1 ? await getDecodeHTMLAttribute() : undefined;
    srcdocOptions.cssContext = {
      warned: options.cssContext ? options.cssContext.warned : new Set(),
      // `srcdoc` documents are always in no-quirks mode, so case counts
      ...collectUsage(markup, options.removeUnusedCSS.scripts, /** @type {((text: string) => string) | undefined} */ (decode), false)
    };
  }

  try {
    const minified = await minifyHTMLSelf(markup, srcdocOptions, true);
    if (wasEncoded) return escapeAttribute(minified);
    // Minifying may have written references, too (e.g., from CSS and JavaScript escapes)
    return options.decodeEntities ? minified : escapeReferences(minified);
  } catch (err) {
    if (!options.continueOnMinifyError) throw err;
    options.log(/** @type {Error} */ (err));
    return attrValue;
  }
}

/**
 * Choose appropriate quote character for an attribute value
 * @param {string} attrValue - The attribute value
 * @param {{quoteCharacter?: string}} options - Minifier options
 * @returns {string} The chosen quote character (`"` or `'`)
 */
function chooseAttributeQuote(attrValue, options) {
  if (typeof options.quoteCharacter !== 'undefined') {
    return options.quoteCharacter === '\'' ? '\'' : '"';
  }

  // Rarely does a value hold double quotes, which the count is only needed for
  if (attrValue.indexOf('"') === -1) return '"';

  let apos = 0, quot = 0;
  for (let i = 0; i < attrValue.length; i++) {
    if (attrValue[i] === "'") apos++;
    else if (attrValue[i] === '"') quot++;
  }
  return apos < quot ? '\'' : '"';
}

/**
 * Whether a value is minified as browsers read it, with its character references decoded
 * @param {string} tag
 * @param {string} attrName
 * @param {string} attrNameOut
 * @param {ProcessedOptions} options
 */
function minifiesDecodedValue(tag, attrName, attrNameOut, options) {
  if (isEventAttribute(attrName, options, attrNameOut)) return options.minifyJS !== identity;
  if (attrName === 'style') return options.minifyCSS !== identity;
  return tag === 'iframe' && attrName === 'srcdoc' && shouldMinifyInnerHTML(options);
}

// Returns the normalized attribute object directly (sync) or as a Promise (async);
// callers must handle both cases—use `isThenable()` to distinguish
/**
 * @param {HTMLAttribute} attr
 * @param {HTMLAttribute[]} attrs
 * @param {string} tag
 * @param {string} tagOut - The tag name as written, for hooks
 * @param {ProcessedOptions} options
 * @param {Function} minifyHTML
 * @param {string[]} [markers] - What custom fragment and `htmlmin:ignore` placeholders hold
 * @param {(text: string) => string} [toSource] - Puts back what placeholders stand for
 */
function normalizeAttr(attr, attrs, tag, tagOut, options, minifyHTML, markers, toSource) {
  const attrName = options.name(attr.name);
  const attrNameOut = nameAttrOut(attr, attrName, options);
  const attrValue = attr.value;

  // What SVGO reads is decoded and has all its ampersands escaped
  if (attrValue && markers?.length && toSource && !(options.insideSVG && options.minifySVG)) {
    const minifiesDecoded = isEventAttribute(attrName, options, attrNameOut)
      ? options.minifyJS !== identity
      : attrName === 'style' && options.minifyCSS !== identity;
    if ((minifiesDecoded || options.decodeEntities) && holdsOpenReference(attrValue, markers, toSource)) {
      if (minifiesDecoded) {
        return { attr, name: attrNameOut, value: attrValue.replace(RE_FALLBACK_END, '&lt;') };
      }
      options = { ...options, decodeEntities: false };
    }
  }

  // Entity decoding requires a lazy import—async only while that import is unresolved
  if (attrValue && attrValue.indexOf('&') !== -1 && (options.decodeEntities || minifiesDecodedValue(tag, attrName, attrNameOut, options))) {
    const settle = (/** @type {(text: string) => string} */ decode) => {
      const decoded = decode(attrValue);
      // SVGO writes every `<` escaped
      const readAsXML = Boolean(options.insideSVG && options.minifySVG);
      const forms = readAsXML ? formsDelimitersEscaped : formsDelimiters;
      const isCode = readAsXML || minifiesDecodedValue(tag, attrName, attrNameOut, options);
      const normalized = normalizeAttrContinue(attrName, attrNameOut, options.decodeEntities ? decoded : attrValue, attr, attrs, tag, tagOut, options, minifyHTML, markers);
      const formsAny = forms(attrValue, decoded, options.delimiters);
      // SVGO would decode these references, too
      const holdsSpecial = !readAsXML && holdsSpecialReference(attrValue);
      if (!formsAny && !holdsSpecial) return normalized;
      const guardDelimiters = (/** @type {ReturnType<typeof normalizeAttrFinish>} */ result) => {
        if (!formsAny || !result?.value) return result;
        const escaped = escapeDelimiters(attrValue, result.value, options.delimiters, decode);
        if (escaped !== null) return { ...result, value: escaped, keepsDelimiters: escaped !== result.value };
        const value = isCode ? attrValue : decodeAroundDelimiters(attrValue, decode, options.delimiters);
        return { attr, name: attrNameOut, value: value.replace(RE_FALLBACK_END, '&lt;'), keepsDelimiters: true };
      };
      const guard = (/** @type {ReturnType<typeof normalizeAttrFinish>} */ normalizedAttr) => {
        const result = guardDelimiters(normalizedAttr);
        if (!holdsSpecial || !result?.value) return result;
        let value = escapeSpecial(attrValue, result.value, decode);
        if (value === null) {
          value = isCode ? attrValue : decodeAroundSpecial(attrValue, text => escapeReferences(decode(text)).replace(RE_CR, '&#13;'));
          if (forms(attrValue, value, options.delimiters)) value = decodeAroundDelimiters(attrValue, decode, options.delimiters);
          value = value.replace(RE_FALLBACK_END, '&lt;');
        }
        return { ...result, value };
      };
      return isThenable(normalized) ? normalized.then(guard) : guard(normalized);
    };
    return decodeHTMLAttributeFn ? settle(decodeHTMLAttributeFn) : getDecodeHTMLAttribute().then(decode => settle(/** @type {(text: string) => string} */ (decode)));
  }

  return normalizeAttrContinue(attrName, attrNameOut, attrValue, attr, attrs, tag, tagOut, options, minifyHTML, markers);
}

// Internal: Handles attribute normalization after entity decoding (if any)
/**
 * @param {string} attrName
 * @param {string} attrNameOut
 * @param {string | undefined} attrValue
 * @param {HTMLAttribute} attr
 * @param {HTMLAttribute[]} attrs
 * @param {string} tag
 * @param {string} tagOut
 * @param {ProcessedOptions} options
 * @param {Function} minifyHTML
 * @param {string[]} [markers] - What custom fragment and `htmlmin:ignore` placeholders hold
 */
function normalizeAttrContinue(attrName, attrNameOut, attrValue, attr, attrs, tag, tagOut, options, minifyHTML, markers) {
  if (((options.removeRedundantAttributes &&
       isAttributeRedundant(tag, attrName, attrValue ?? '', attrs, options)) ||
      (options.removeDefaultTypeAttributes && attrName === 'type' && (
        ((tag === 'style' || tag === 'link') && isStyleLinkTypeAttribute(attrValue, tag)) ||
        (tag === 'script' && isClassicScriptType(attrValue) && hasExecutableScriptLanguage(attrs))
      ))) && !isAttributeSelected(attrName, options)) {
    return;
  }

  if (attrValue) {
    const cleaned = cleanAttributeValue(tag, attrName, attrValue, options, attrs, minifyHTML, markers, attrNameOut);
    if (isThenable(cleaned)) {
      return cleaned.then((/** @type {string | undefined} */ v) => normalizeAttrFinish(attrName, attrNameOut, v, attr, tag, tagOut, options));
    }
    return normalizeAttrFinish(attrName, attrNameOut, cleaned, attr, tag, tagOut, options);
  }

  return normalizeAttrFinish(attrName, attrNameOut, attrValue, attr, tag, tagOut, options);
}

// Internal: Final checks and result assembly after value cleaning
/**
 * @param {string} attrName
 * @param {string} attrNameOut
 * @param {string | undefined} attrValue
 * @param {HTMLAttribute} attr
 * @param {string} tag
 * @param {string} tagOut
 * @param {ProcessedOptions} options
 */
function normalizeAttrFinish(attrName, attrNameOut, attrValue, attr, tag, tagOut, options) {
  if (removesEmptyAttribute(tag, attrName, attrValue, options, tagOut, attrNameOut)) {
    return;
  }

  if (attrValue && options.insideSVG && options.minifySVG) {
    attrValue = escapeXML(attrValue, true);
  } else if (options.decodeEntities && attrValue) {
    attrValue = escapeReferences(attrValue);
    if (attrValue.indexOf('\r') !== -1) {
      attrValue = attrValue.replace(RE_CR, '&#13;');
    }
  }

  // Decoding references or CSS and JavaScript escapes may have written the end tag
  // of a `noscript` element around this one. One in the source is escaped, too,
  // as what is decoded after it, here or in later attributes, would be markup.
  if (attrValue && attrValue.indexOf('</') !== -1) {
    attrValue = attrValue.replace(RE_FALLBACK_END, '&lt;');
  }

  return {
    attr,
    name: attrNameOut,
    value: attrValue
  };
}

/**
 * @param {{name: string, value: string | undefined, attr: HTMLAttribute}} normalized
 * @param {string} tag
 * @param {string | boolean | undefined} hasUnarySlash
 * @param {ProcessedOptions} options
 * @param {boolean} isLast
 * @param {string | undefined} uidAttr
 * @param {string[]} markers - What custom fragment and `htmlmin:ignore` placeholders hold
 * @param {((text: string) => string) | undefined} toSource - Puts back what placeholders stand for
 */
function buildAttr(normalized, tag, hasUnarySlash, options, isLast, uidAttr, markers, toSource) {
  const attrName = normalized.name;
  let attrValue = normalized.value;
  const attr = normalized.attr;
  let attrQuote = attr.quote ?? '';
  const readAsXML = Boolean(options.insideSVG) && Boolean(options.minifySVG);

  // SVGO reads the whole SVG block as XML, where every attribute carries a value
  // (what has no assignment stands for all attributes of a tag kept as written,
  // and a custom fragment may stand for any, which SVGO doesn’t get)
  if (readAsXML && typeof attrValue === 'undefined' && attr.customAssign !== '' && !(uidAttr && attrName.includes(uidAttr))) {
    attrValue = '';
  }

  // An attribute written as its name alone skips the quoting work below
  if (typeof attrValue === 'undefined' ||
      (options.collapseBooleanAttributes && !options.insideForeignContent && collapsesToBooleanName(options.namesAsWritten ? attrName.toLowerCase() : attrName, attrValue, tag, markers)) ||
      (options.collapseEmptyAttributes && attrValue === '' && (attr.customAssign ?? '=') === '=')) {
    return attr.customOpen + attrName + (isLast ? '' : ' ') + attr.customClose;
  }

  const shouldAddQuotes = (
    // If `removeAttributeQuotes` is enabled, add quotes only if they can’t be removed
    (options.removeAttributeQuotes && ((uidAttr ? attrValue.indexOf(uidAttr) !== -1 : false) || !canRemoveAttributeQuotes(attrValue))) ||
    // If `removeAttributeQuotes` is not enabled, preserve original quote style, or add
    // quotes if value requires them
    (!options.removeAttributeQuotes && (attrQuote !== '' || !canRemoveAttributeQuotes(attrValue) ||
      // XML quotes every attribute value
      readAsXML ||
      // With `removeTagWhitespace`, unquoted values that aren’t last get a space added, which can
      // create ambiguous or invalid HTML—add quotes to be safe
      (options.removeTagWhitespace && attrQuote === '' && !isLast)))
  );

  let emittedAttrValue;
  if (shouldAddQuotes) {
    if (options.preventAttributesEscaping && !(attrValue.indexOf('"') !== -1 && attrValue.indexOf("'") !== -1)) {
      // Choose the quote the value doesn’t hold, so that nothing needs escaping
      if (typeof options.quoteCharacter !== 'undefined' || attrQuote === '') {
        attrQuote = options.quoteCharacter === '\'' ? '\'' : '"';
      }
      if (attrValue.indexOf(attrQuote) !== -1) {
        attrQuote = attrQuote === '"' ? "'" : '"';
      }
    } else {
      // Choose the quote type that minimizes escaping, unless the original quotes are kept
      // and need no escaping
      const needsEscaping = attrQuote !== '' && attrValue.indexOf(attrQuote) !== -1;

      if (options.removeAttributeQuotes || typeof options.quoteCharacter !== 'undefined' || needsEscaping || attrQuote === '') {
        attrQuote = chooseAttributeQuote(attrValue, options);
      }
    }
    // What a placeholder stands for isn’t escaped, so it can’t move into quotes it holds
    if (attr.quote && attrQuote !== attr.quote && toSource && toSource(attrValue).includes(attrQuote)) {
      attrQuote = attr.quote;
    }
    // `indexOf` first, as values rarely hold the quote and as it’s cheaper than `replace`
    if (attrQuote === '"') {
      if (attrValue.indexOf('"') !== -1) attrValue = attrValue.replace(/"/g, '&#34;');
    } else if (attrValue.indexOf("'") !== -1) {
      attrValue = attrValue.replace(/'/g, '&#39;');
    }
    emittedAttrValue = attrQuote + attrValue + attrQuote;
    if (!isLast && !options.removeTagWhitespace) {
      emittedAttrValue += ' ';
    }
  } else if (isLast && !hasUnarySlash) {
    // Last attribute in a non-self-closing tag: No space needed
    emittedAttrValue = attrValue;
  } else {
    // Not last attribute, or a self-closing tag: Unquoted values need a space to delimit them
    emittedAttrValue = attrValue + ' ';
  }

  return attr.customOpen + attrName + attr.customAssign + emittedAttrValue + attr.customClose;
}

export {
  // Validators
  isAngularServerStyle,
  isIgnoredComment,
  isExecutableScript,
  isClassicScriptType,
  isScriptLanguageAttribute,
  isScriptTypeChangedBySVGO,
  isStyleChangedBySVGO,
  isStyleElement,
  isStyleLinkTypeAttribute,
  isMetaWithoutEffect,
  nameAttrOut,
  removesEmptyAttribute,

  // Cleaners
  keepsAttributeWhitespace,
  normalizeAttr,
  buildAttr,
  deduplicateAttributes,
  getDecodeHTMLAttribute,
  replaceContentTypePragma,
  runsWithoutIgnoreComments
};