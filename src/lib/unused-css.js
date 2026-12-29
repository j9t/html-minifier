/**
 * Unused-CSS removal
 */

import { findTagEnd } from './utils.js';

// Attributes whose values name elements by ID or hold space-separated ID lists
const idReferenceAttributes = new Set([
  'aria-activedescendant',
  'aria-controls',
  'aria-describedby',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
  'aria-labelledby',
  'aria-owns',
  'commandfor',
  'contextmenu',
  'for',
  'form',
  'headers',
  'itemref',
  'list',
  'popovertarget'
]);

// Attributes whose value may be a same-document fragment URL (`#main`). `:target`
// rules and SVG sprite references (`<use href="#icon">`) rest on these, so the ID
// they name counts as used.
const fragmentReferenceAttributes = new Set([
  'action',
  'cite',
  'data',
  'formaction',
  'href',
  'poster',
  'src',
  'usemap',
  'xlink:href'
]);

const attributePattern = /(?:^|[\s/])([-\w:.]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const identifierPattern = /--[\w-]*|-?[A-Za-z_][\w-]*/g;
const whitespacePattern = /\s/;
const whitespaceRunPattern = /\s+/;
// SVG paints and filters reach elements by ID through `url(#gradient)`, in
// presentation attributes as well as in `style`
const fragmentURLPattern = /url\(\s*['"]?#([^)'"\s]+)/gi;
// Class names routinely carry characters that end a CSS identifier (`md:flex`,
// `w-1/2`, `p-[3px]`), so scripts and `data-*` values contribute whole tokens
// besides identifiers; quoted strings are where scripts keep such names
const quotePattern = /['"`]/g;
/** @type {Record<string, RegExp>} */
const stringBodyPatterns = {
  '\'': /[^'\\\n]*(?:\\.[^'\\\n]*)*/y,
  '"': /[^"\\\n]*(?:\\.[^"\\\n]*)*/y,
  '`': /[^`\\]*(?:\\.[^`\\]*)*/y
};
// Escapes in JavaScript strings that may stand for characters of names (`'data\x2dactive'`),
// including octal ones and line continuations, and escaped backslashes, which start no other escape
const scriptEscapePattern = /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{0*([\da-fA-F]{1,6})\}|([4-7][0-7]|1[0-7]{2})|([-\\])|\r?\n|\r)/g;
// Characters that end names, or strings if resolved
const nameEndPattern = /[\s"'`\\]/;

// CSS identifiers may contain escapes (`.md\:flex`, `.w-1\/2`), which have to be
// resolved before comparing them against the plain tokens found in the markup. A
// symbol may follow another name (`p.note`, `.a.b`); matches outside selectors
// (`#fff`, `a.png`) are harmless, as only selectors are checked against the list.
const cssIdentifierPattern = /(?<!\\)[.#]((?:[-_a-zA-Z]|\\[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|\\[^\n0-9a-fA-F])(?:[-\w]|\\[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|\\[^\n0-9a-fA-F])*)/g;
// `unusedSymbols` also drops `@keyframes` and `@counter-style` rules by name, so any
// name used there is off limits even when no element carries it as a class or ID
const reservedAtRulePattern = /@(?:-\w+-)?(?:keyframes|counter-style)\s+(-?[_a-zA-Z][\w-]*)/gi;
// As a type selector may read, and much else, which only adds names
const cssNamePattern = /(?<![-\w.#@\\])(?:[-_a-zA-Z\x80-\uFFFF]|\\[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|\\[^\n0-9a-fA-F])(?:[-\w\x80-\uFFFF]|\\[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|\\[^\n0-9a-fA-F])*/g;
const escapePattern = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|(.))/g;
// Matches inside comments and scripts only add names
const startTagPattern = /<([a-z][^\s/>]*)/gi;
const tagPattern = /<[a-z]/i;
// Comments and tags, the latter with their name if they start an element
const markupPattern = /<(?:!--|\/[a-z]|([a-z][^\s/>]*))/gi;
// Elements without markup in them, by the end tag that closes them
/** @type {Record<string, RegExp>} */
const rawTextEndPatterns = Object.fromEntries(['iframe', 'script', 'style', 'textarea', 'title', 'xmp']
  .map(name => [name, new RegExp(`</${name}(?=[\\s/>])`, 'gi')]));
// Only hyphenated attributes are judged, as browsers set others on their own (`open`),
// and scripts through properties of other names (`className`); `dataset[1]` holds no name to find
const cssAttributePattern = /\[\s*((?!data--?\d)[a-z]\w*-[-\w]*)/gi;
// Beyond any real style sheet, to bound the pattern built from the names
const MAX_ATTRIBUTES = 1000;

/**
 * Resolve CSS escape sequences in an identifier.
 * @param {string} identifier
 * @returns {string}
 */
function unescapeIdentifier(identifier) {
  if (identifier.indexOf('\\') === -1) {
    return identifier;
  }
  return identifier.replace(escapePattern, (_match, hex, literal) => {
    if (!hex) {
      return literal;
    }
    // Per CSS Syntax spec, a null, surrogate, or out-of-range escape becomes `U+FFFD`
    const code = parseInt(hex, 16);
    return (code === 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))
      ? '\uFFFD'
      : String.fromCodePoint(code);
  });
}

/**
 * Lowercase ASCII letters only, as browsers do to compare case-insensitively
 * @param {string} text
 * @returns {string}
 */
function lowercaseASCII(text) {
  return text.replace(/[A-Z]+/g, letters => letters.toLowerCase());
}

/**
 * Add what `identifierPattern` matches in `text`
 * @param {string} text
 * @param {Set<string>} used
 * @param {Set<string>} [names] - Also receives each identifier lowercased
 * @param {Set<string>} [seen] - Identifiers added before, which are skipped
 */
function addIdentifiers(text, used, names, seen) {
  for (const identifier of text.match(identifierPattern) ?? []) {
    if (seen) {
      if (seen.has(identifier)) {
        continue;
      }
      seen.add(identifier);
    }
    used.add(identifier);
    names?.add(identifier.toLowerCase());
  }
}

/**
 * Add what splitting `text` at `/\s+/` yields, but empty strings
 * @param {string} text
 * @param {Set<string>} used
 */
function addTokens(text, used) {
  // Most values are a single token, which needs no array
  if (!whitespacePattern.test(text)) {
    if (text) {
      used.add(text);
    }
    return;
  }
  for (const token of text.split(whitespaceRunPattern)) {
    if (token) {
      used.add(token);
    }
  }
}

/**
 * Resolve the escapes in a script that may stand for characters of names, those that end names
 * to a space.
 * @param {string} text
 * @returns {string}
 */
function unescapeScriptNames(text) {
  return text.replace(scriptEscapePattern, (match, hex, unicode, codePoint, octal, literal) => {
    const digits = hex ?? unicode ?? codePoint ?? octal;
    if (digits === undefined) {
      return literal === '\\' ? match : (literal ?? '');
    }
    const code = parseInt(digits, octal ? 8 : 16);
    if (code > 0x10FFFF) {
      return match;
    }
    const character = String.fromCodePoint(code);
    return nameEndPattern.test(character) ? ' ' : character;
  });
}

/**
 * Add the tokens in the strings of a script
 * @param {string} script
 * @param {Set<string>} used
 */
function addStringTokens(script, used) {
  // Where a string isn’t closed, neither are those that the same quote starts within it, and
  // trying each would take quadratic time
  /** @type {Record<string, number>} */
  const unclosedUntil = {};
  quotePattern.lastIndex = 0;
  let match;
  while ((match = quotePattern.exec(script))) {
    const quote = match[0];
    const start = match.index + 1;
    const pattern = stringBodyPatterns[quote];
    if (!pattern || start <= (unclosedUntil[quote] ?? 0)) {
      continue;
    }
    pattern.lastIndex = start;
    pattern.test(script);
    const end = pattern.lastIndex;
    if (script[end] === quote) {
      addTokens(script.slice(start, end), used);
      quotePattern.lastIndex = end + 1;
    } else {
      unclosedUntil[quote] = end;
    }
  }
}

/**
 * Add the identifiers and the tokens in strings of a script
 * @param {string} script
 * @param {Set<string>} used
 * @param {Set<string>} [names] - Also receives each identifier lowercased
 * @param {Set<string>} [seen] - Identifiers added before, which are skipped
 */
function addScriptNames(script, used, names, seen) {
  const unescaped = unescapeScriptNames(script);
  addIdentifiers(unescaped, used, names, seen);
  addStringTokens(unescaped, used);
  // `String.raw` resolves no escapes
  if (unescaped !== script && script.includes('raw`')) {
    addIdentifiers(script, used, names, seen);
    addStringTokens(script, used);
  }
}

/**
 * Locate the bodies of a raw-text element (`style`, `script`).
 *
 * Scanning beats one regular expression here: A pattern permissive enough for the
 * end tags browsers accept (`</script\t\n bar>`, `</script/>`) backtracks
 * quadratically over a document full of near-matches, and bounding it would make
 * long start tags go unrecognized.
 *
 * Tag names are matched in ASCII case only, as browsers do, and on the markup itself,
 * so offsets need no mapping back.
 *
 * @param {string} html
 * @param {string} tagName - Lowercase element name
 * @returns {Array<{start: number, bodyStart: number, bodyEnd: number, end: number, closed: boolean}>}
 */
function findRawTextElements(html, tagName) {
  /** @type {Array<{start: number, bodyStart: number, bodyEnd: number, end: number, closed: boolean}>} */
  const found = [];
  // Without the `u` flag, `i` folds no non-ASCII character into ASCII
  const openTag = new RegExp('<' + tagName, 'gi');
  const closeTag = new RegExp('</' + tagName, 'gi');
  const lengthOpen = tagName.length + 1;
  const lengthClose = tagName.length + 2;
  // A tag name ends at whitespace, a slash, or the closing bracket—so `<styles>`
  // and `</scriptfoo>` name different elements and must not match
  const endsName = (/** @type {string} */ character) =>
    character === '' || character === '/' || character === '>' || /\s/.test(character);

  let cursor = 0;
  for (;;) {
    openTag.lastIndex = cursor;
    const start = openTag.exec(html)?.index ?? -1;
    if (start === -1) {
      break;
    }
    if (!endsName(html.charAt(start + lengthOpen))) {
      cursor = start + lengthOpen;
      continue;
    }
    // A quoted attribute value may hold a `>`, so the tag ends where the parser
    // says it does, not at the next bracket
    const startTagEnd = findTagEnd(html, start + lengthOpen);
    if (startTagEnd === -1) {
      break;
    }

    const bodyStart = startTagEnd + 1;
    let search = bodyStart;
    let bodyEnd = -1;
    let end = -1;
    for (;;) {
      closeTag.lastIndex = search;
      const candidate = closeTag.exec(html)?.index ?? -1;
      if (candidate === -1) {
        break;
      }
      if (endsName(html.charAt(candidate + lengthClose))) {
        const closeEnd = findTagEnd(html, candidate + lengthClose);
        if (closeEnd !== -1) {
          bodyEnd = candidate;
          end = closeEnd + 1;
        }
        break;
      }
      search = candidate + lengthClose;
    }

    const closed = bodyEnd !== -1;
    found.push({
      start,
      bodyStart,
      bodyEnd: closed ? bodyEnd : html.length,
      end: closed ? end : html.length,
      closed
    });
    cursor = closed ? end : html.length;
  }

  return found;
}

/**
 * Locate the bodies of the style sheets in a document.
 *
 * Style sheets are skipped rather than cut out, so offsets keep pointing into
 * `html`. Only the body is skipped—the start tag carries ordinary attributes,
 * and `<style id="theme">` could be what `#theme` refers to. An unclosed
 * element is not skipped: Reading its contents as markup can only add symbols,
 * whereas ignoring the rest of the document would lose them. The same goes for
 * what holds a tag, as it may be markup after something that only looks like a
 * `style` element (`<svg><style/>`, or in template code).
 *
 * Tags are walked from the start, as `<style>` in an attribute value, a comment,
 * or a script starts no style sheet.
 *
 * @param {string} html - Raw document markup
 * @returns {Array<{start: number, end: number}>} In document order
 */
function findStyleSheets(html) {
  /** @type {Array<{start: number, end: number}>} */
  const sheets = [];
  let last = -1;
  for (const match of html.matchAll(/<style/gi)) last = match.index;

  let cursor = 0;
  while (cursor <= last) {
    markupPattern.lastIndex = cursor;
    const match = markupPattern.exec(html);
    if (!match) break;
    const isComment = match[0] === '<!--';
    // `<!-->` is a comment, too
    const end = isComment ? html.indexOf('-->', match.index + 2) : findTagEnd(html, markupPattern.lastIndex);
    if (end === -1) break;
    cursor = end + (isComment ? 3 : 1);

    const name = (match[1] ?? '').toLowerCase();
    const endPattern = Object.hasOwn(rawTextEndPatterns, name) ? rawTextEndPatterns[name] : undefined;
    // In SVG, these may close themselves
    if (!endPattern || html[end - 1] === '/') continue;
    endPattern.lastIndex = cursor;
    const bodyEnd = endPattern.exec(html)?.index ?? -1;
    if (bodyEnd === -1) break;
    if (name === 'style' && !tagPattern.test(html.slice(cursor, bodyEnd))) {
      sheets.push({ start: cursor, end: bodyEnd });
    }
    cursor = bodyEnd;
  }
  return sheets;
}

/**
 * Collect the class names and IDs a document references.
 *
 * Style sheet contents are excluded, so that a style sheet never counts as
 * evidence for its own selectors. An `iframe srcdoc` value is not scanned,
 * either: It holds a document of its own, minified against its own symbol set.
 * Over-collecting is safe here (a symbol wrongly considered used is merely
 * kept), under-collecting is not.
 *
 * @param {string} html - Raw document markup
 * @param {boolean} includeScripts - Also treat identifiers inside inline `script` elements and event handler attributes as used
 * @param {((text: string) => string)} [decode] - Resolves character references in attribute values and foreign script contents
 * @param {Set<string>} [elements] - Receives the element names the markup uses, lowercased, and the identifiers found in scripts, as possible element names
 * @param {Array<{start: number, end: number}>} [skipped] - Style sheet bodies, from `findStyleSheets`
 * @returns {Set<string>} Symbols to keep
 */
function collectUsedSymbols(html, includeScripts, decode, elements, skipped = findStyleSheets(html)) {
  const used = new Set();

  if (elements) {
    collectUsedElements(html, skipped, elements);
  }

  // Both loops below walk forward, so one cursor over the skipped ranges suffices
  let skipCursor = 0;
  const isSkipped = (/** @type {number} */ index) => {
    while (skipCursor < skipped.length && (skipped[skipCursor]?.end ?? 0) <= index) {
      skipCursor++;
    }
    const element = skipped[skipCursor];
    return element !== undefined && index >= element.start;
  };

  // Scripts repeat their identifiers, which need adding only once
  /** @type {Set<string>} */
  const identifiersScript = new Set();

  attributePattern.lastIndex = 0;
  let match;
  while ((match = attributePattern.exec(html))) {
    const raw = match[2] ?? match[3] ?? match[4] ?? '';
    if (!raw || isSkipped(match.index)) {
      continue;
    }
    const name = (match[1] ?? '').toLowerCase();
    // `class="us&#101;d"` names the class `used`, so compare against the decoded value
    const value = (decode && raw.indexOf('&') !== -1) ? decode(raw) : raw;
    if (name === 'class' || name === 'id' || idReferenceAttributes.has(name)) {
      addTokens(value, used);
    } else if (name.startsWith('data-')) {
      // Class names are commonly parked in `data-*` attributes for scripts to apply later
      addIdentifiers(value, used);
      addTokens(value, used);
    } else if (fragmentReferenceAttributes.has(name) && value.charAt(0) === '#') {
      // Only a leading `#`: `href="/page#sec"` names a section of another document
      addTokens(value.slice(1), used);
    } else if (includeScripts && name.startsWith('on')) {
      addScriptNames(value, used, elements, identifiersScript);
    }
    if (value.indexOf('(') !== -1) {
      fragmentURLPattern.lastIndex = 0;
      let reference;
      while ((reference = fragmentURLPattern.exec(value))) {
        addTokens(reference[1] ?? '', used);
      }
    }
  }

  if (includeScripts) {
    // Script contents are raw text, so character references stay literal
    // except in SVG and MathML, where they are resolved; as the namespace
    // isn’t tracked here, both readings count where they differ. An unclosed
    // `script` runs to the end of the document, as it does in a browser.
    skipCursor = 0;
    for (const element of findRawTextElements(html, 'script')) {
      if (isSkipped(element.start)) {
        continue;
      }
      const body = html.slice(element.bodyStart, element.bodyEnd);
      const decoded = (decode && body.indexOf('&') !== -1) ? decode(body) : body;
      for (const text of decoded === body ? [body] : [body, decoded]) {
        addScriptNames(text, used, elements, identifiersScript);
      }
    }
  }

  return used;
}

/**
 * What a style sheet names, which doesn’t depend on the document
 * @typedef {{symbols: string[], elements: string[], attributes: string[]}} NamesCSS
 */

/**
 * Collect the class/ID symbols a style sheet defines, less those its at-rules reserve, the names
 * that may be type selectors, and the hyphenated ones of attribute selectors.
 * @param {string} css - Style sheet contents
 * @returns {NamesCSS}
 */
function collectNamesCSS(css) {
  const reserved = new Set();
  for (const match of css.matchAll(reservedAtRulePattern)) {
    reserved.add(match[1]);
  }
  const symbols = new Set();
  for (const match of css.matchAll(cssIdentifierPattern)) {
    symbols.add(unescapeIdentifier(match[1] ?? ''));
  }
  const elements = new Set();
  // Read as Lightning CSS does: Lone surrogates become `U+FFFD`, and `<!--` is a token of its own
  for (const name of new Set(css.toWellFormed().replaceAll('<!--', ' ').match(cssNamePattern))) {
    elements.add(unescapeIdentifier(name).toLowerCase());
  }
  return { symbols: [...symbols].filter(symbol => !reserved.has(symbol)), elements: [...elements], attributes: collectAttributesCSS(css) };
}

/**
 * Collect the hyphenated attributes a style sheet selects by.
 * @param {string} css
 * @returns {string[]} Lowercase names
 */
function collectAttributesCSS(css) {
  return [...new Set(Array.from(css.matchAll(cssAttributePattern), match => (match[1] ?? '').toLowerCase()))];
}

/**
 * Determine which class/ID symbols of a style sheet the document doesn’t reference.
 * @param {string[]} symbols - From `collectNamesCSS`
 * @param {Set<string>} used - Symbols the document references
 * @param {Array<string | RegExp>} safelist - Symbols to keep regardless
 * @param {boolean} [ignoresCase] - Whether selectors match regardless of ASCII case, for which `used` has to be in lowercase
 * @returns {string[]} Symbols safe to remove
 */
function findUnusedSymbols(symbols, used, safelist, ignoresCase) {
  return symbols.filter(symbol => !used.has(ignoresCase ? lowercaseASCII(symbol) : symbol) && !isSafelisted(symbol, safelist, ignoresCase));
}

/**
 * @param {string} symbol
 * @param {Array<string | RegExp>} safelist
 * @param {boolean} [ignoresCase] - Whether the symbol matches regardless of ASCII case
 * @returns {boolean}
 */
function isSafelisted(symbol, safelist, ignoresCase) {
  return safelist.some(entry => {
    if (!(entry instanceof RegExp)) {
      return entry === symbol || (ignoresCase === true && lowercaseASCII(entry) === lowercaseASCII(symbol));
    }
    if (ignoresCase && !entry.ignoreCase && new RegExp(entry.source, entry.flags + 'i').test(symbol)) {
      return true;
    }
    // `test()` advances `lastIndex` on global and sticky patterns, which would
    // make a safelist entry match only every other symbol
    entry.lastIndex = 0;
    return entry.test(symbol);
  });
}

/**
 * Collect the element names a document contains, including those the parser
 * supplies when the markup leaves them out.
 * @param {string} html
 * @param {Array<{start: number, end: number}>} skipped - Style sheet bodies, in document order
 * @param {Set<string>} elements - Lowercase element names, added to
 */
function collectUsedElements(html, skipped, elements) {
  elements.add('html');
  elements.add('head');
  elements.add('body');

  let skipIndex = 0;
  startTagPattern.lastIndex = 0;
  let match;
  while ((match = startTagPattern.exec(html))) {
    while (skipIndex < skipped.length && (skipped[skipIndex]?.end ?? 0) <= match.index) {
      skipIndex++;
    }
    const element = skipped[skipIndex];
    if (element && match.index >= element.start) {
      continue;
    }
    elements.add((match[1] ?? '').toLowerCase());
  }
}

/**
 * Find the hyphenated attributes that style sheets select by and that nothing else names.
 * @param {string} html
 * @param {Array<{start: number, end: number}>} sheets - Style sheet bodies, from `findStyleSheets`
 * @param {Set<string>} names - Lowercase element names and script identifiers, from `collectUsedSymbols`
 * @returns {Set<string>} Lowercase attribute names
 */
function findUnusedAttributes(html, sheets, names) {
  const unused = new Set();
  for (const { start, end } of sheets) {
    for (const name of collectAttributesCSS(html.slice(start, end))) {
      // Scripts may use properties, as with `ariaExpanded`, `ariaLabelledByElements`,
      // and `dataset.menuOpen`, whose names only drop hyphens before letters
      const nameJoined = name.replaceAll('-', '');
      const properties = name.startsWith('data-')
        ? [name.slice(5).replace(/-(?=[a-z])/g, '')]
        : [nameJoined, `${nameJoined}element`, `${nameJoined}elements`];
      if (!names.has(name) && !properties.some(property => names.has(property))) {
        unused.add(name);
      }
    }
  }
  if (!unused.size || unused.size > MAX_ATTRIBUTES) {
    return new Set();
  }

  // Matches outside tags count, too, as frameworks name attributes in values (`x-bind`)
  const pattern = new RegExp(`(?:${[...unused].join('|')})(?![-\\w])`, 'gi');
  let last = 0;
  for (const { start, end } of [...sheets, { start: html.length, end: html.length }]) {
    for (const name of html.slice(last, start).match(pattern) ?? []) {
      unused.delete(name.toLowerCase());
    }
    last = end;
  }
  return unused;
}

/**
 * Build the unused-CSS context for a document.
 * @param {string} html - Raw document markup
 * @param {boolean} includeScripts - Also treat identifiers inside inline `script` elements as used
 * @param {((text: string) => string)} [decode] - Resolves character references in attribute values and foreign script contents
 * @param {boolean} [ignoresCase] - Whether classes and IDs match selectors regardless of ASCII case, as in quirks mode
 * @returns {{usedSymbols: Set<string>, ignoresCase: boolean, usedElements: Set<string>, unusedAttributes: Set<string>}}
 */
function collectUsage(html, includeScripts, decode, ignoresCase = false) {
  // A script may create the elements a rule is for, so its identifiers count as names, too
  const usedElements = new Set();
  const sheets = findStyleSheets(html);
  const usedSymbols = collectUsedSymbols(html, includeScripts, decode, usedElements, sheets);
  const unusedAttributes = findUnusedAttributes(html, sheets, usedElements);
  // Elements the parser supplies inside a `table`, added after script identifiers, as a script
  // may create a `table`, too
  if (usedElements.has('table')) {
    usedElements.add('tbody');
    usedElements.add('tr');
  }
  if (usedElements.has('col')) {
    usedElements.add('colgroup');
  }
  return {
    usedSymbols: ignoresCase ? new Set([...usedSymbols].map(lowercaseASCII)) : usedSymbols,
    ignoresCase,
    usedElements,
    unusedAttributes
  };
}

/**
 * Create a Lightning CSS `Selector` visitor that drops selectors naming an unused
 * class, ID, element, or attribute from their list, so the rule stays for the selectors that
 * remain (`unusedSymbols` alone only removes rules whose selectors are all unused).
 *
 * Only a selector’s own compounds are judged: Names inside pseudo-class and
 * pseudo-element arguments (`:not(.x)`, `:host(.x)`) are left alone.
 *
 * @param {string[]} unusedSymbols - Class/ID symbols safe to remove, from `findUnusedSymbols`
 * @param {Set<string>} usedElements - Lowercase element names the document contains or its scripts name
 * @param {Array<string | RegExp>} safelist - Symbols to keep regardless
 * @param {string[]} unusedAttributes - Attributes safe to remove, in lowercase
 * @returns {(selector: Array<{type: string, name?: string}>) => [] | undefined}
 */
function createSelectorPruner(unusedSymbols, usedElements, safelist, unusedAttributes) {
  const unused = new Set(unusedSymbols);
  const unusedAttributeNames = new Set(unusedAttributes);
  /** @type {Map<string, boolean>} */
  const unusedElements = new Map();
  const isUnusedElement = (/** @type {string} */ name) => {
    let result = unusedElements.get(name);
    if (result === undefined) {
      result = !usedElements.has(name.toLowerCase()) && !isSafelisted(name, safelist, true);
      unusedElements.set(name, result);
    }
    return result;
  };

  return selector => {
    for (const component of selector) {
      const name = component.name;
      if (name === undefined) {
        continue;
      }
      if (((component.type === 'class' || component.type === 'id') && unused.has(name)) ||
          (component.type === 'type' && isUnusedElement(name)) ||
          (component.type === 'attribute' && unusedAttributeNames.has(name.toLowerCase()))) {
        return [];
      }
    }
    return undefined;
  };
}

const unusedCSSKeys = new Set(['safelist', 'scripts']);

/**
 * Normalize the `removeUnusedCSS` option into a settled configuration.
 *
 * A misspelled key or a safelist that is not an array would otherwise protect
 * nothing, and that only surfaces as a missing rule much later—so every value
 * that gets dropped is reported.
 *
 * @param {boolean | {safelist?: Array<string | RegExp>, scripts?: boolean} | undefined} option
 * @param {(message: string) => unknown} [warn] - Receives one message per ignored value
 * @returns {{safelist: Array<string | RegExp>, scripts: boolean} | null} Null when disabled
 */
function normalizeUnusedCSSOptions(option, warn) {
  if (!option) {
    return null;
  }
  const report = warn ?? (() => {});
  const config = /** @type {Record<string, any>} */ (typeof option === 'object' ? option : {});

  for (const key of Object.keys(config)) {
    if (!unusedCSSKeys.has(key)) {
      report(`Ignoring unknown \`removeUnusedCSS\` key \`${key}\`—expected \`safelist\` or \`scripts\``);
    }
  }

  /** @type {Array<string | RegExp>} */
  let safelist = [];
  if (config.safelist !== undefined) {
    if (!Array.isArray(config.safelist)) {
      report('Ignoring `removeUnusedCSS.safelist`—it takes an array of strings and regular expressions');
    } else {
      safelist = config.safelist.filter((/** @type {unknown} */ entry) => {
        if (typeof entry === 'string' || entry instanceof RegExp) {
          return true;
        }
        report(`Ignoring \`removeUnusedCSS.safelist\` entry of type ${typeof entry}—entries must be strings or regular expressions`);
        return false;
      });
    }
  }

  if (config.scripts !== undefined && typeof config.scripts !== 'boolean') {
    report('Ignoring `removeUnusedCSS.scripts`—it takes a boolean');
  }

  return {
    safelist,
    // Keeping identifiers seen in inline scripts costs a little of the reduction
    // but avoids the most common breakage, so it is the default
    scripts: typeof config.scripts === 'boolean' ? config.scripts : true
  };
}

export {
  collectNamesCSS,
  collectUsage,
  collectUsedSymbols,
  createSelectorPruner,
  findUnusedSymbols,
  isSafelisted,
  normalizeUnusedCSSOptions,
  unescapeIdentifier
};