import { HTMLParser, metadataElements, readTags } from './htmlparser.js';
import TokenChain from './tokenchain.js';
import { presets, getPreset, getPresetNames } from './presets.js';

import { LRU, OpenElementStack, decodeForeignText, describeDependencyFailure, escapeXML, findAttr, findDocumentMode, identity, isThenable, isWhitespaceCode, lowercase, replaceNUL, uniqueId } from './lib/utils.js';
import { collectUsage } from './lib/unused-css.js';

import {
  RE_CR,
  RE_LEGACY_ENTITIES,
  RE_LINE_BREAK_CR,
  RE_ESCAPE_LT,
  RE_START_TAG,
  RE_TAG_OPEN,
  RE_ESCAPE_LT_RAW_TEXT,
  RE_FALLBACK_END,
  RE_STYLE_END,
  RE_HTML_ENCODING,
  RE_MARKUP_WITHIN,
  RE_WS_START,
  RE_WS_ONLY,
  RE_WS_NBSP_END,
  RE_STYLE_ELEMENT,
  RE_ENDS_COLLAPSIBLE,
  RE_DOCTYPE_SEGMENT,
  fallbackElements,
  formattingElements,
  formattingScopeElements,
  inlineElementsToKeepWhitespace,
  inlineElementsToKeepWhitespaceAround,
  inlineElementsToKeepWhitespaceWithin,
  inlineElementsTransparent,
  inlineElementsTransparentAfter,
  inlineElementsTransparentVoid,
  specialContentElements,
  rawTextElements,
  htmlElements,
  optionalStartTags,
  optionalEndTags,
  pBlockElements,
  topLevelElements,
  compactElements,
  looseElements,
  trailingElements,
  specialOptionalEndTags,
  pClosingParents,
  namesForeignMixedCase,
  integrationPointsForeign,
  processingInstructionTag,
  MISSING_DEPENDENCY
} from './lib/constants.js';

import {
  buildInlineSets,
  defaultInlineSets,
  endsWithWhitespace,
  isAsciiWhitespace,
  trimWhitespace,
  trimWhitespaceEnd,
  collapseWhitespaceAll,
  collapseNoBreakSpaces,
  collapseWhitespace,
  collapseWhitespaceSmart,
  canCollapseWhitespace as defaultCanCollapseWhitespace,
  canTrimWhitespace as defaultCanTrimWhitespace,
  isAllWhitespace
} from './lib/whitespace.js';

import {
  isAngularServerStyle,
  isIgnoredComment,
  isExecutableScript,
  isStyleChangedBySVGO,
  isStyleElement,
  isStyleLinkTypeAttribute,
  isScriptTypeChangedBySVGO,
  isMetaWithoutEffect,
  keepsAttributeWhitespace,
  normalizeAttr,
  buildAttr,
  deduplicateAttributes,
  getDecodeHTMLAttribute,
  replaceContentTypePragma,
  runsWithoutIgnoreComments
} from './lib/attributes.js';

import {
  canRemoveParentTag,
  isStartTagMandatory,
  canRemovePrecedingTag,
  canRemoveElement,
  parseRemoveEmptyElementsExcept,
  shouldPreserveEmptyElement
} from './lib/elements.js';

import {
  hasJsonScriptType,
  extractScriptBodies,
  processScript
} from './lib/content.js';

import { closeTag, decodeAroundSpecial, escapeDelimiters, escapeJunction, escapeSpecial, formsAcross, formsDelimiters, formsDelimitersEscaped, formsTemplateCodeSVG, holdsSpecialReference } from './lib/delimiters.js';
import { declinesMinify, processOptions } from './lib/options.js';
import { OutputBuffer } from './lib/output.js';
import { canScriptFollow, canStyleSheetsJoin, getMergeKey, holdsHashbang, isStrictScript, joinScripts, joinStyleSheets } from './lib/merging.js';
import { findExtendedFragments, guardPlaceholders, replaceCustomFragments, toFragment } from './lib/fragments.js';

/** @import { MergeRecord } from './lib/output.js' */
/** @import { ProcessedOptions } from './lib/options.js' */

/**
 * @typedef {Object} HTMLAttribute
 *  Representation of an attribute from the HTML parser.
 *  Internal counterpart: `HTMLAttribute` in lib/attributes.js—keep in sync.
 *
 * @prop {string} name
 * @prop {string} [value]
 * @prop {string} [quote]
 * @prop {string} [customAssign]
 * @prop {string} [customOpen]
 * @prop {string} [customClose]
 */

/**
 * @typedef {Object} MinifierOptions
 *  Options that control how HTML is minified. All of these are optional
 *  and usually default to a disabled/safe value unless noted.
 *
 * @prop {(tag: string, attrs: HTMLAttribute[], canCollapseWhitespace: (tag: string) => boolean) => boolean} [canCollapseWhitespace]
 *  Predicate that determines whether runs of whitespace inside a given element
 *  can be collapsed (whether its content may be trimmed is up to `canTrimWhitespace`).
 *
 *  Default: Built-in `canCollapseWhitespace` function
 *
 * @prop {((text: string, type?: 'inline' | 'media') => boolean) | null} [canMinifyCSS]
 *  Synchronous predicate that determines whether the built-in `minifyCSS` may
 *  process a given piece of CSS—`type` is `undefined` for `style` elements,
 *  `'inline'` for `style` attributes, and `'media'` for `media` attributes.
 *  Returning false leaves that CSS as if `minifyCSS` were off, including its URLs
 *  and unused rules (within `svg` elements, SVGO still minifies it under `minifySVG`).
 *
 *  Default: `null` (all CSS is minified)
 *
 * @prop {((text: string, inline?: boolean) => boolean) | null} [canMinifyJS]
 *  Synchronous predicate that determines whether the built-in `minifyJS` may
 *  process a given piece of JavaScript—`inline` is true for event handler
 *  attributes. Returning false leaves that JavaScript unminified (`mergeScripts`
 *  still applies).
 *
 *  Default: `null` (all JavaScript is minified)
 *
 * @prop {((text: string) => boolean) | null} [canMinifySVG]
 *  Synchronous predicate that determines whether the built-in `minifySVG` may
 *  pass a given outermost `svg` element, nested ones included, to SVGO. It
 *  receives the element as serialized by the HTML pass (e.g., without comments
 *  under `removeComments`); returning false leaves it as that pass wrote it.
 *
 *  Default: `null` (all SVG is minified)
 *
 * @prop {(tag: string | null, attrs: HTMLAttribute[] | undefined, canTrimWhitespace: (tag: string) => boolean) => boolean} [canTrimWhitespace]
 *  Predicate that determines whether whitespace inside the element may be
 *  trimmed; where not, it stays as written, as in `pre`.
 *
 *  Default: Built-in `canTrimWhitespace` function
 *
 * @prop {number} [cacheCSS]
 *  The maximum number of entries for the CSS minification cache. Higher values
 *  improve performance for inputs with repeated CSS (e.g., batch processing).
 *  - Cache is created on first `minify()` call and persists for the process lifetime
 *  - Cache size is locked after first call—subsequent calls reuse the same cache
 *  - `0` switches the cache off; negative and non-finite values fall back to the default size
 *
 *  Default: `500`
 *
 * @prop {number} [cacheJS]
 *  The maximum number of entries for the JavaScript minification cache. Higher
 *  values improve performance for inputs with repeated JavaScript.
 *  - Cache is created on first `minify()` call and persists for the process lifetime
 *  - Cache size is locked after first call—subsequent calls reuse the same cache
 *  - `0` switches the cache off; negative and non-finite values fall back to the default size
 *
 *  Default: `500`
 *
 * @prop {number} [cacheSVG]
 *  The maximum number of entries for the SVG minification cache. Higher
 *  values improve performance for inputs with repeated SVG content.
 *  - Cache is created on first `minify()` call and persists for the process lifetime
 *  - Cache size is locked after first call—subsequent calls reuse the same cache
 *  - `0` switches the cache off; negative and non-finite values fall back to the default size
 *
 *  Default: `500`
 *
 * @prop {boolean} [caseSensitive]
 *  When true, tag and attribute names are written as in the source rather than in lowercase.
 *  Useful for framework components like `<MyButton>`. HTML names are still read in any case,
 *  so every option applies to them as without it; hooks get names as written.
 *
 *  Default: `false`
 *
 *  @prop {boolean} [collapseAttributeWhitespace]
 *  Collapse multiple whitespace characters within attribute values into a
 *  single space. Also trims leading and trailing whitespace from attribute
 *  values. Applied as an early normalization step before special attribute
 *  handlers (CSS minification, class sorting, etc.) run.
 *
 *  Default: `false`
 *
 * @prop {boolean} [collapseBooleanAttributes]
 *  Collapse boolean attributes to their name only (for example
 *  `disabled="disabled"` → `disabled`).
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#collapse_boolean_attributes
 *
 *  Default: `false`
 *
 * @prop {boolean} [collapseEmptyAttributes]
 *  Collapse attributes with empty values to their name only (for example
 *  `alt=""` → `alt`), which the HTML parser reads the same way.
 *
 *  Default: `false`
 *
 * @prop {boolean} [collapseInlineTagWhitespace]
 *  When false (default) whitespace around `inline` tags is preserved in
 *  more cases. When true, whitespace between inline tags may be collapsed,
 *  except around text-level elements (like `a`, `code`, or `em`); whitespace
 *  next to text is kept as without the option.
 *  Must also enable `collapseWhitespace` to have effect.
 *
 *  Default: `false`
 *
 * @prop {boolean} [collapseNoBreakSpaces]
 *  Remove whitespace next to a no-break space (`U+00A0`), narrow no-break
 *  space (`U+202F`), or figure space (`U+2007`) in text (for example
 *  `a &nbsp; b` → `a&nbsp;b`), which changes how the text renders. Runs of
 *  no-break spaces are kept.
 *  Must also enable `collapseWhitespace` to have effect.
 *
 *  Default: `false`
 *
 * @prop {boolean} [collapseWhitespace]
 *  Collapse multiple whitespace characters into one where allowed. Also
 *  controls trimming behaviour in several code paths.
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#collapse_whitespace
 *
 *  Default: `false`
 *
 * @prop {boolean} [conservativeCollapse]
 *  If true, be conservative when collapsing whitespace (preserve more
 *  whitespace in edge cases). Affects collapse algorithms.
 *  Must also enable `collapseWhitespace` to have effect.
 *
 *  Default: `false`
 *
 * @prop {boolean} [continueOnMinifyError]
 *  When set to `false`, minification errors may throw.
 *  By default, the minifier will attempt to recover from minification
 *  errors, or ignore them and preserve the original content.
 *
 *  Default: `true`
 *
 * @prop {boolean} [continueOnParseError]
 *  When true, the parser will attempt to continue on recoverable parse
 *  errors. Otherwise, parsing errors may throw.
 *
 *  Default: `false`
 *
 * @prop {RegExp[]} [customAttrAssign]
 *  Array of regexes used to recognise custom attribute assignment
 *  operators (e.g., `'<div flex?="{{mode != cover}}"></div>'`).
 *  These are concatenated with the built-in assignment patterns.
 *
 *  Default: `[]`
 *
 * @prop {RegExp} [customAttrCollapse]
 *  Regex matching attribute names whose values should be collapsed.
 *  Basically used to remove newlines and excess spaces inside attribute values,
 *  e.g., `/ng-class/`.
 *
 * @prop {[RegExp, RegExp][]} [customAttrSurround]
 *  Array of `[openRegExp, closeRegExp]` pairs used by the parser to
 *  detect custom attribute surround patterns (for non-standard syntaxes,
 *  e.g., `<input {{#if value}}checked="checked"{{/if}}>`).
 *
 * @prop {RegExp[]} [customEventAttributes]
 *  Array of regexes used to detect event handler attributes for `minifyJS`
 *  (e.g., `ng-click`). The default matches standard `on…` event attributes.
 *
 *  Default: `[/^on[a-z]{3,}$/]`
 *
 * @prop {boolean} [strictCustomFragments]
 *  Rejects `ignoreCustomFragments` patterns that risk catastrophic backtracking,
 *  rather than warning about them: those that compound quantifiers or alternation
 *  (`(a+)+`, `(a|b)*`), those that repeat the same unbounded atom twice in a row
 *  (`.*.*`), and those too long or too deeply nested to analyze at all.
 *
 *  Default: `false`
 *
 * @prop {boolean} [decodeEntities]
 *  When true, decodes character references in text and attributes before
 *  processing, and re-encodes ambiguous ampersands when outputting.
 *  Character references for `!`, `#`, `$`, `@`, `[`, and `{` (e.g., `&#36;`)
 *  stay as written, as they may escape template syntax.
 *
 *  Default: `false`
 *
 *
 * @prop {RegExp[]} [ignoreCustomComments]
 *  Comments matching any pattern in this array of regexes will be
 *  preserved when `removeComments` is enabled. The default preserves
 *  “bang” comments and comments starting with `#`.
 *
 *  Default: `[/^!/, /^\s*#/]`
 *
 * @prop {RegExp[]} [ignoreCustomFragments]
 *  Array of regexes used to identify fragments that should be
 *  preserved (for example server templates). These fragments are temporarily
 *  replaced during minification to avoid corrupting template code.
 *  The default preserves ASP/PHP-style tags and XML declarations.
 *
 *  Default: `[/<%[\s\S]*?%>/, /<\?(?:php[\t\n\r ]|=|\$|xml(?:-stylesheet)?(?![\w-])|\s)[\s\S]*?\?>/i]`
 *
 * @prop {boolean} [includeAutoGeneratedTags]
 *  If false, tags marked as auto-generated by the parser will be omitted
 *  from output. Useful to skip injected tags.
 *
 *  Default: `false`
 *
 * @prop {ArrayLike<string>} [inlineCustomElements]
 *  Collection of custom element tag names that should be treated as inline
 *  elements for white-space handling, alongside the built-in inline elements.
 *
 *  Default: `[]`
 *
 * @prop {boolean} [keepClosingSlash]
 *  Keep the trailing slash on void elements and other start tags that carry one, and read it
 *  as closing the element. The default drops the slash and ignores it, as HTML does; in SVG
 *  and MathML a slash closes the element either way.
 *
 *  Default: `false`
 *
 * @prop {(message: unknown) => void} [log]
 *  Logging function used by the minifier for warnings/errors/info.
 *  You can directly provide `console.log`, but `message` may also be an `Error`
 *  object or other non-string value.
 *
 *  Default: `() => {}` (no-op function)
 *
 * @prop {number} [maxInputLength]
 *  The maximum allowed input length. Used as a guard against ReDoS via
 *  pathological inputs. If the input exceeds this length an error is
 *  thrown.
 *
 *  Default: No limit
 *
 * @prop {number} [maxLineLength]
 *  Maximum line length for the output. When set the minifier will wrap
 *  output to the given number of characters where possible, splitting
 *  lines only in tags—between attributes or before a tag’s `>`.
 *
 *  Default: No limit
 *
 * @prop {boolean} [mergeRemovingIDs]
 *  When true, `mergeStyles` and `mergeScripts` also merge elements with an `id`, removing
 *  the IDs of the elements they merge. Unsafe where scripts look these elements up by ID.
 *
 *  Default: `false`
 *
 * @prop {boolean} [mergeScripts]
 *  When true, consecutive inline `<script>` elements are merged into one.
 *  Only merges classic scripts whose attributes match (other than a JavaScript
 *  `type`), and none with an `id` unless `mergeRemovingIDs` is set. Does not merge
 *  external scripts (with `src`).
 *
 *  Default: `false`
 *
 * @prop {boolean} [mergeStyles]
 *  When true, consecutive `<style>` elements are merged into one. Only merges
 *  style sheets whose attributes match (other than a CSS `type`, and `media`
 *  that matches all), and none with an `id` unless `mergeRemovingIDs` is set, where the
 *  first ends cleanly and the next doesn’t hold `@import` or `@namespace`.
 *
 *  Default: `false`
 *
 * @prop {boolean | Partial<import("lightningcss").TransformOptions<import("lightningcss").CustomAtRules>> | ((text: string, type?: string) => Promise<string> | string)} [minifyCSS]
 *  When true, enables CSS minification for inline `<style>` tags or
 *  `style` attributes. If an object is provided, it is passed to
 *  [Lightning CSS](https://www.npmjs.com/package/lightningcss)
 *  as transform options. If a function is provided, it will be used to perform
 *  custom CSS minification. If disabled, CSS is not minified.
 *
 *  Default: `false`
 *
 * @prop {boolean | import("terser").MinifyOptions | {engine?: 'terser' | 'swc', [key: string]: any} | ((text: string, inline?: boolean) => Promise<string> | string)} [minifyJS]
 *  When true, enables JS minification for `<script>` contents and
 *  event handler attributes. If an object is provided, it can include:
 *  - `engine`: The minifier to use (`terser` or `swc`). Default: `terser`.
 *  - Engine-specific options (e.g., Terser options if `engine: 'terser'`,
 *    SWC options if `engine: 'swc'`).
 *  If a function is provided, it will be used to perform
 *  custom JS minification. If disabled, JS is not minified.
 *
 *  Default: `false`
 *
 * @prop {boolean} [minifyJSON]
 *  When true, removes whitespace from the content of JSON `<script>` types
 *  (e.g., `application/ld+json`, `importmap`, `speculationrules`), leaving
 *  values as written. Malformed JSON is left as is.
 *
 *  Default: `false`
 *
 * @prop {boolean | string | {site?: string} | ((text: string) => Promise<string> | string)} [minifyURLs]
 *  When true, enables URL rewriting/minification. If an object is provided,
 *  the `site` property sets the site’s URL, to shorten URLs against its origin
 *  (e.g., to `/path`) so that they work on any page of the site.
 *  If a string is provided, it is treated as an `{ site: string }` options
 *  object. If a function is provided, it will be used to perform custom URL
 *  minification. If disabled, URLs are not minified.
 *
 *  Default: `false`
 *
 * @prop {boolean | Object} [minifySVG]
 *  When true, enables SVG minification using [SVGO](https://github.com/svg/svgo).
 *  Complete SVG subtrees are extracted and optimized as a block, with the SVGO
 *  plugins that assume a standalone SVG file turned off.
 *  If an object is provided, it is passed to SVGO as configuration options; unless
 *  it sets `plugins`, it keeps that plugin set.
 *  If disabled, SVG content is minified using standard HTML rules only.
 *
 *  Default: `false`
 *
 * @prop {boolean} [noNewlinesBeforeTagClose]
 *  When wrapping lines, doesn’t split a line in an end tag (e.g., keeps
 *  `</a>` from becoming `</a` and `>` on two lines).
 *
 *  Default: `false`
 *
 * @prop {boolean} [partialMarkup]
 *  When true, treats input as a partial HTML fragment rather than a complete
 *  document. This preserves stray end tags (closing tags without corresponding
 *  opening tags) and prevents auto-closing of unclosed tags at the end of input.
 *  Useful for minifying template fragments, SSI includes, or other partial HTML
 *  that will be combined with other fragments.
 *
 *  Default: `false`
 *
 * @prop {boolean} [preserveLineBreaks]
 *  Preserve a single line break at the start/end of text nodes when
 *  collapsing/trimming whitespace.
 *  Must also enable `collapseWhitespace` to have effect.
 *
 *  Default: `false`
 *
 * @prop {string} [preset]
 *  Name of a preset configuration to use as a base (`conservative` or
 *  `comprehensive`). Explicitly provided options take precedence over
 *  preset values. Unknown preset names are ignored (with a warning).
 *
 *  Default: No preset
 *
 * @prop {boolean} [preventAttributesEscaping]
 *  When true, attribute values will not be HTML-escaped (dangerous for
 *  untrusted input). By default, attributes are escaped.
 *
 *  Default: `false`
 *
 * @prop {string[]} [processScripts]
 *  Array of `type` attribute values for `<script>` elements whose contents
 *  should be processed as HTML
 *  (e.g., `text/ng-template`, `text/x-handlebars-template`, etc.).
 *  When present, the contents of matching script tags are recursively minified,
 *  like normal HTML content.
 *
 *  Default: `[]`
 *
 * @prop {"\"" | "'"} [quoteCharacter]
 *  Preferred quote character for attribute values. If unspecified, the
 *  minifier picks the safest quote based on the attribute value.
 *
 *  Default: Auto-detected
 *
 * @prop {boolean} [removeAttributeQuotes]
 *  Remove quotes around attribute values where it is safe to do so.
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_attribute_quotes
 *
 *  Default: `false`
 *
 * @prop {boolean} [removeComments]
 *  Remove HTML comments. Comments that match `ignoreCustomComments` will
 *  still be preserved.
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_comments
 *
 *  Default: `false`
 *
 *  @prop {boolean} [removeDefaultTypeAttributes]
 *  Remove default `type` attributes from `<style>`/`<link>` (e.g., `type="text/css"`)
 *  and `<script>` (e.g., `type="text/javascript"`) elements.
 *
 *  Default: `false`
 *
 * @prop {boolean | ((attrName: string, tag: string) => boolean)} [removeEmptyAttributes]
 *  If true, removes attributes whose values are empty (some attributes
 *  are excluded by name). Can also be a function to customise which empty
 *  attributes are removed.
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_empty_or_blank_attributes
 *
 *  Default: `false`
 *
 * @prop {boolean} [removeEmptyElements]
 *  Remove elements that are empty and safe to remove (for example
 *  `<script />` without `src`), including elements left empty that way.
 *  Keeps elements that others need or that show something (for example
 *  `dd`, `option`, and `td`).
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_empty_elements
 *
 *  Default: `false`
 *
 * @prop {string[]} [removeEmptyElementsExcept]
 *  Specifies empty elements to preserve when `removeEmptyElements` is enabled.
 *  Has no effect unless `removeEmptyElements: true`.
 *
 *  Accepts tag names or HTML-like element specifications:
 *
 *  * Tag name only: `["li", "span"]`—preserves all empty elements of these types
 *  * With valued attributes: `["<i class='test'>"]`—preserves only when attribute values match
 *  * With boolean attributes: `["<input disabled>"]`—preserves only when the
 *    boolean attribute is present
 *  * Mixed: `["<button type='button' disabled>"]`—all specified attributes must match
 *
 *  Attribute matching:
 *
 *  * All specified attributes must be present and match (valued attributes must have exact values)
 *  * Additional attributes on the element are allowed
 *  * Element and attribute names match in any case
 *  * Supports double quotes, single quotes, and unquoted attribute values in specifications
 *
 *  Limitations:
 *
 *  * Self-closing syntax (e.g., `["<span/>"]`) is not supported; use `["span"]` instead
 *  * Definitions containing `>` within quoted attribute values (e.g.,
 *    `["<span title='a>b'>"]`) are not supported
 *
 *  Default: `[]`
 *
 * @prop {boolean} [removeOptionalTags]
 *  Drop optional start/end tags where the HTML specification permits it
 *  (for example `</li>`, optional `<html>` etc.).
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_optional_tags
 *
 *  Default: `false`
 *
 * @prop {boolean} [removeRedundantAttributes]
 *  Remove attributes that are redundant because they match the element’s
 *  default values (for example `<button type="submit">`) or have no effect
 *  (for example `xml:lang`), along with `meta` elements and `rel` keywords
 *  that have no effect.
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#remove_redundant_attributes
 *
 *  Default: `false`
 *
 * @prop {boolean} [removeTagWhitespace]
 *  **Note that this will result in invalid HTML!**
 *
 *  When true, extra whitespace between tag name and attributes (or before
 *  the closing bracket) will be removed where possible. Affects output spacing
 *  such as the space used in the short doctype representation.
 *
 *  Default: `false`
 *
 * @prop {boolean | {safelist?: Array<string | RegExp>, scripts?: boolean}} [removeUnusedCSS]
 *  Remove selectors from `style` elements that name an element, class, or ID the
 *  document doesn’t reference, as well as rules that are left without selectors.
 *  Requires `minifyCSS` (removal runs through Lightning CSS) and has no effect on
 *  `style` or `media` attributes.
 *
 *  Element, class, and ID names are collected from the markup and—unless `scripts`
 *  is set to `false`—from inline `script` elements; class names and IDs also from
 *  `data-*` attributes. Names that only ever appear in external scripts cannot
 *  be detected; list those under `safelist` (strings or regular expressions) to
 *  keep them.
 *
 *  Default: `false`
 *
 * @prop {boolean} [selfCloseForeignElements]
 *  When true, writes empty SVG and MathML elements as self-closing tags (for
 *  example `<path d="…"/>` for `<path d="…"></path>`), which HTML reads as the
 *  same element in foreign content; HTML elements, including those in
 *  `foreignObject` and `annotation-xml`, keep their end tags.
 *
 *  Default: `false`
 *
 * @prop {boolean | ((tag: string, attrs: HTMLAttribute[]) => void)} [sortAttributes]
 *  When true, enables sorting of attributes. If a function is provided it
 *  will be used as a custom attribute sorter, which should mutate `attrs`
 *  in-place to the desired order. If disabled, the minifier will attempt to
 *  preserve the order from the input.
 *
 *  Default: `false`
 *
 * @prop {boolean | ((value: string) => string)} [sortClassNames]
 *  When true, enables sorting of class names inside `class` attributes.
 *  If a function is provided, it will be used to transform/sort the class
 *  name string. If disabled, the minifier will attempt to preserve the
 *  class-name order from the input.
 *
 *  Default: `false`
 *
 * @prop {boolean} [trimCustomFragments]
 *  When true, whitespace around ignored custom fragments is removed rather
 *  than collapsed where the minifier removes whitespace anyway (e.g., between
 *  block-level elements). Whitespace in tags, attribute values, CSS, and
 *  JavaScript is kept.
 *
 *  Default: `false`
 *
 * @prop {boolean} [useShortDoctype]
 *  Convert any doctype to the short `<!doctype html>` form
 *  (switches pages with legacy doctypes to standards mode).
 *  See also: https://perfectionkills.com/experimenting-with-html-minifier/#use_short_doctype
 *
 *  Default: `false`
 */

// Lazy-load heavy dependencies only when needed

/** @type {Promise<Function> | undefined} */
let lightningCSSPromise;
async function getLightningCSS() {
  if (!lightningCSSPromise) {
    lightningCSSPromise = import('lightningcss').then(m => m.transform);
  }
  return lightningCSSPromise;
}

/** @type {Promise<Function> | undefined} */
let terserPromise;
async function getTerser() {
  if (!terserPromise) {
    terserPromise = import('terser').then(m => m.minify);
  }
  return terserPromise;
}

/**
 * @param {string} label - Minifier name as it should read in the message
 * @param {string} specifier - Package that failed to load
 * @param {unknown} cause - Error the import rejected with
 * @returns {Error} Error marked as an unavailable dependency
 */
function unavailableDependency(label, specifier, cause) {
  const err = new Error(describeDependencyFailure(label, specifier, cause), { cause });
  /** @type {any} */ (err).code = MISSING_DEPENDENCY;
  return err;
}

/** @type {Promise<any> | undefined} */
let swcPromise;
async function getSwc() {
  if (!swcPromise) {
    swcPromise = import('@swc/core')
      .then(m => m.default || m)
      .catch(err => {
        throw unavailableDependency('swc', '@swc/core', err);
      });
  }
  return swcPromise;
}

/**
 * Counts the tokens text takes in OpenAI’s `o200k_base` encoding (GPT-4o and later),
 * exactly as tiktoken’s `encode_ordinary` counts them; other models’ tokenizers
 * split text differently.
 *
 * The tokenizer and its vocabulary load on the first call.
 *
 * @param {string} text
 * @returns {Promise<number>}
 */
async function countTokens(text) {
  const tokens = await import('./lib/tokens.js');
  return tokens.countTokens(text);
}

/** @type {Promise<Function> | undefined} */
let svgoPromise;
async function getSvgo() {
  if (!svgoPromise) {
    svgoPromise = import('svgo').then(m => m.optimize);
  }
  return svgoPromise;
}

/** @type {Promise<Function> | undefined} */
let decodeHTMLPromise;
/** @type {((text: string) => string) | undefined} The resolved `decodeHTML`, once the lazy import above has settled */
let decodeHTMLFn;
async function getDecodeHTML() {
  if (!decodeHTMLPromise) {
    decodeHTMLPromise = import('entities').then(m => (decodeHTMLFn = m.decodeHTML));
  }
  return decodeHTMLPromise;
}

// Minification caches (initialized on first use with configurable sizes)
/** @type {LRU | null} */
let cssMinifyCache = null;
/** @type {LRU | null} */
let jsMinifyCache = null;
/** @type {LRU | null} */
let svgMinifyCache = null;

/**
 * @typedef {Object} CacheStats
 *  Hit/miss statistics and current occupancy for a single minification cache.
 *
 * @prop {number} gets Number of lookups attempted against the cache.
 * @prop {number} hits Number of lookups that found a cached entry.
 * @prop {number} size Number of entries currently held in the cache.
 * @prop {number} limit Maximum number of entries the cache can hold.
 */

/**
 * @param {LRU | null} cache
 * @returns {CacheStats}
 */
const cacheStatsOrEmpty = (cache) => cache ? cache.stats() : { gets: 0, hits: 0, size: 0, limit: 0 };

// Foreign text that reads differently as code than it’s written, when escaped here
// (where `&&` may stay) and when kept as is (where anything that may be a reference counts)
const RE_ESCAPED_CODE_UNCLEAR = /&lt;!--|--&gt;|&#/;
const RE_WRITTEN_CODE_UNCLEAR = /<!\[CDATA\[|&lt;!--|--&gt;|&(?!(?:amp|lt|gt);)[#a-z]/i;
// Patterns for buffer scanning
const RE_UNQUOTED_VALUE_END = /=[^ \t\n\f\r"'=<>`]+$/; // `\s` covers more than HTML whitespace
// Text that would become markup right after a `<`
const RE_JOINS_LT = /^[a-z!/?]/i;
const RE_START_TAG_NAME = /^<([^\s/>]+)/;
const RE_LEADING_WHITESPACE = /^[ \t\n\r\f]/;
const RE_END_TAG = /^<\//;
const RE_WHITESPACE_ONLY = /^\s+$/;
const RE_TAB_START = /^\t/;
const RE_TAB_END = /\t$/;
const RE_TRAILING_WHITESPACE = /\s$/;
const RE_LINE_BREAK = /[\n\r]/;
const RE_LINE_BREAK_BLANKS_END = /(?:\r\n?|\n)[ \t\f]*$/;
const RE_BLANKS_LINE_BREAK_START = /^[ \t\f]*(?:\r\n?|\n)/;
const RE_BLANKS_START = /^[ \t\f]+/;
const RE_BLANKS_ONLY = /^[ \t\f]+$/;

// Patterns for `htmlmin:ignore` block content analysis
const RE_HTML_COMMENT_START = /^\s*<!--/;
const RE_CLOSING_TAG_START = /^\s*<\/([a-zA-Z][\w:-]*)/;
const RE_FIRST_HTML_TAG = /^\s*<([a-zA-Z][\w:-]*)/;
const RE_HTML_TAG_AT = /<(\/?[a-zA-Z][\w:-]*)/y;

// Name of the last tag in `content` (prefixed with `/` for an end tag), scanned backward
// from each `<`, as a greedy `[\s\S]*<…` regex backtracks quadratically on tagless content
/**
 * @param {string} content
 * @returns {string | undefined}
 */
function findLastHtmlTag(content) {
  for (let i = content.lastIndexOf('<'); i !== -1; i = i ? content.lastIndexOf('<', i - 1) : -1) {
    RE_HTML_TAG_AT.lastIndex = i;
    const match = RE_HTML_TAG_AT.exec(content);
    if (match) return match[1];
  }
  return undefined;
}


// Probe for SVG/MathML elements—when the input has none (the common case),
// the per-tag foreign-content machinery can be skipped entirely
const RE_FOREIGN_ELEMENT_PROBE = /<(?:svg|math)[\s/>]/i;

// A name in foreign content as the HTML parser reads it
/** @param {string} name */
function nameForeign(name) {
  const nameLower = lowercase(name);
  return namesForeignMixedCase.get(nameLower) ?? nameLower;
}

/**
 * @param {string} value
 * @param {ProcessedOptions} options
 * @param {string} uidIgnore
 * @param {string[]} ignoredMarkupChunks
 */
async function createSortFns(value, options, uidIgnore, ignoredMarkupChunks) {
  const attrChains = options.sortAttributes && typeof options.sortAttributes !== 'function' && Object.create(null);
  const classChain = options.sortClassNames && typeof options.sortClassNames !== 'function' && new TokenChain();
  const resolveName = options.name;

  function attrNames(/** @type {HTMLAttribute[]} */ attrs) {
    return attrs.map(function (attr) {
      return resolveName(attr.name);
    });
  }

  const whitespaceSplitPatternScan = /[ \t\n\f\r]+/;
  const whitespaceSplitPatternSort = /[ \n\f\r]+/;

  async function scan(/** @type {string} */ input) {
    /** @type {string} */
    let currentTag;
    /** @type {string | undefined} */
    let currentType;
    const parser = new HTMLParser(input, {
      start: function (/** @type {string} */ tag, /** @type {HTMLAttribute[]} */ attrs, /** @type {boolean} */ unary) {
        if (attrChains) {
          // Lowercase, as names are as in the source under `caseSensitive`
          const tagKey = resolveName(tag);
          if (!attrChains[tagKey]) {
            attrChains[tagKey] = new TokenChain();
          }
          attrChains[tagKey].add(attrNames(attrs));
        }
        for (const attr of attrs) {
          if (classChain && attr.value && resolveName(attr.name) === 'class') {
            const classes = trimWhitespace(attr.value).split(whitespaceSplitPatternScan);
            classChain.add(classes);
          } else if (options.processScripts && attr.name.toLowerCase() === 'type') {
            currentTag = tag;
            currentType = attr.value;
          }
        }
        // As on the main path: What a unary tag holds ends with the tag,
        // so no text can belong to it
        if (unary) {
          currentTag = '';
          currentType = undefined;
        }
      },
      end: function () {
        currentTag = '';
      },
      chars: async function (/** @type {string} */ text) {
        // Only HTML content is scanned recursively, not JSON-LD or other non-HTML script types
        if (options.processScripts && specialContentElements.has(currentTag) &&
            options.processScripts.indexOf(currentType ?? '') > -1 &&
            currentType === 'text/html') {
          await scan(text);
        }
      },
      wantsNextTag: false,
      continueOnParseError: options.continueOnParseError,
      selfClosingSlash: options.keepClosingSlash
    });

    try {
      await parser.parse();
    } catch (err) {
      // If parsing fails during analysis pass, skip it—there’s partial frequency
      // data from what can be parsed
      if (!options.continueOnParseError) {
        throw err;
      }
    }
  }

  // `scan()` reads `options`, and template syntax may not parse cleanly
  const originalContinueOnParseError = options.continueOnParseError;
  options.continueOnParseError = true;

  const uidReplacePattern = uidIgnore && ignoredMarkupChunks
    ? new RegExp('<!--' + uidIgnore + '(\\d+)-->', 'g')
    : null;
  const customFragments = (options.ignoreCustomFragments || []).map(toFragment);

  try {
    // Expand UID tokens back to the original content for frequency analysis
    let expandedValue = value;
    if (uidReplacePattern) {
      expandedValue = value.replace(uidReplacePattern, function (/** @type {string} */ _match, /** @type {string} */ index) {
        return ignoredMarkupChunks[+index] || '';
      });
      uidReplacePattern.lastIndex = 0;
    }
    // A space in place of custom fragments preserves attribute boundaries
    await scan(customFragments.length ? replaceCustomFragments(expandedValue, customFragments, () => ' ') : expandedValue);
  } finally {
    if (originalContinueOnParseError !== undefined) {
      options.continueOnParseError = originalContinueOnParseError;
    } else {
      delete options.continueOnParseError;
    }
  }
  if (attrChains) {
    const attrSorters = Object.create(null);
    for (const tag in attrChains) {
      attrSorters[tag] = attrChains[tag].createSorter();
    }
    // Memoize sorted attribute orders—attribute sets often repeat in templates
    const attrOrderCache = new LRU(500);

    options.sortAttributes = function (/** @type {string} */ tag, /** @type {HTMLAttribute[]} */ attrs) {
      if (attrs.length < 2) {
        return;
      }
      // Called with the name as written, as any `sortAttributes` function is
      const sorter = attrSorters[resolveName(tag)];
      if (sorter) {
        const names = attrNames(attrs);

        // Order-independent cache key
        const cacheKey = tag + ':' + names.slice().sort().join(',');
        let sortedNames = /** @type {string[] | undefined} */ (attrOrderCache.get(cacheKey));

        if (sortedNames === undefined) {
          sortedNames = sorter.sort(names);
          attrOrderCache.set(cacheKey, sortedNames);
        }

        // Apply the sorted order to `attrs`
        const attrMap = Object.create(null);
        names.forEach(function (/** @type {string} */ name, /** @type {number} */ index) {
          (attrMap[name] || (attrMap[name] = [])).push(attrs[index]);
        });
        /** @type {string[]} */ (sortedNames).forEach(function (/** @type {string} */ name, /** @type {number} */ index) {
          attrs[index] = attrMap[name].shift();
        });
      }
    };
  }
  if (classChain) {
    const sorter = classChain.createSorter();
    // Memoize `sortClassNames` results—class lists often repeat in templates
    const classNameCache = new LRU(500);

    options.sortClassNames = function (/** @type {string} */ classNames) {
      // Fast path: Single class (no spaces) needs no sorting
      if (classNames.indexOf(' ') === -1) {
        return classNames;
      }

      const cached = /** @type {string | undefined} */ (classNameCache.get(classNames));
      if (cached !== undefined) {
        return cached;
      }

      // Expand UID tokens back to original content before sorting
      // Fast path: Skip if no HTML comments (UID markers) present
      let expandedValue = classNames;
      if (uidReplacePattern && classNames.indexOf('<!--') !== -1) {
        expandedValue = classNames.replace(uidReplacePattern, function (/** @type {string} */ _match, /** @type {string} */ index) {
          return ignoredMarkupChunks[+index] || '';
        });
        uidReplacePattern.lastIndex = 0;
      }
      const classes = expandedValue.split(whitespaceSplitPatternSort).filter(function(/** @type {string} */ cls) {
        return cls !== '';
      });
      const sorted = sorter.sort(classes);
      const result = sorted.join(' ');

      classNameCache.set(classNames, result);
      return result;
    };
  }
}

// The length of the ASCII whitespace `str` starts or ends with
/**
 * @param {string} str
 * @param {boolean} atEnd
 */
function edgeWhitespaceLength(str, atEnd) {
  let length = 0;
  if (atEnd) {
    while (length < str.length && isAsciiWhitespace(str.charCodeAt(str.length - 1 - length))) length++;
  } else {
    while (length < str.length && isAsciiWhitespace(str.charCodeAt(length))) length++;
  }
  return length;
}

// Match `/^<\/([\w:-]+)>$/` by hand—the regex engine’s per-call setup costs more
// than the scan on these short buffer entries
/**
 * @param {string} str
 * @returns {string | null} The tag name, or `null` where the string is not a plain end tag
 */
function matchPlainEndTag(str) {
  const end = str.length;
  if (end < 4 || str.charCodeAt(0) !== 60 /* < */ || str.charCodeAt(1) !== 47 /* / */ || str.charCodeAt(end - 1) !== 62 /* > */) {
    return null;
  }
  for (let i = 2; i < end - 1; i++) {
    const code = str.charCodeAt(i);
    // `[\w:-]`: Letters, digits, `_`, `:`, `-`
    if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58 || code === 45)) {
      return null;
    }
  }
  return str.slice(2, end - 1);
}

// Minified CSS may hold what its escapes spelled, which must not end the `style` element;
// `\3c ` reads as `<` in strings and URLs, where alone it can be (custom minifiers may return
// other than strings)
/** @param {string} css */
function escapeStyleEnd(css) {
  return typeof css === 'string' ? css.replace(RE_STYLE_END, '\\3c ') : css;
}

// At either end of partial markup, collapsed whitespace may separate the fragment from what
// surrounds it, and so stays where text in its place would keep it
/** @param {ProcessedOptions} options */
function keepsEdgeWhitespace(options) {
  return Boolean(options.collapseWhitespace && options.partialMarkup && !options.conservativeCollapse);
}

// Only how text ends matters, with and without whitespace there, so that there’s no need
// to read (or join) all of it again with each text that follows
/**
 * @param {string} chars - What this returned for the text before, or a few characters
 * @param {string} text
 */
function appendChars(chars, text) {
  if (!text) return chars;
  return (isAllWhitespace(chars) && isAllWhitespace(text) ? '' : '|') + text.charAt(text.length - 1);
}

const RE_FRAMESET = /<frameset[\s/>]/i;
// Thrown to start over without removing anything
const framesetFound = new Error('Found `frameset`');

// A comment as written in any form, unlike a tag
const RE_COMMENT_START = /^<[^a-z]/i;

// Output that browsers still read a `head` behind (they ignore most end tags there)
const RE_HEAD_AHEAD = /^\uFEFF?(?:[ \t\n\f\r]|<!--(?:(?!-->)[^])*-->|<(?:!(?!--)|\?|\/(?![a-z]))[^>]*>|<(?:html|\/(?!(?:head|body|html|br)[\s/>])[a-z][^\s/>]*)(?=[\s/>])(?:=[ \t\n\f\r]*(?:"[^"]*"|'[^']*')|=(?![ \t\n\f\r]*["'])|[^=>])*>)*$/i;

/**
 * @param {string} text
 * @param {number} pos
 * @returns {boolean} Whether a `<` or an unfinished tag name stands right before `pos`
 */
function splitsTag(text, pos) {
  let start = pos;
  while (start > 0 && !/[\s>]/.test(text.charAt(start - 1))) start--;
  return /<(?:[a-z/!?]|$)/i.test(text.slice(start, pos));
}

/**
 * @param {string} value
 * @param {ProcessedOptions} options
 * @param {boolean} [partialMarkup] - Whether treating input as partial markup
 * @returns {Promise<string>}
 */
async function minifyHTML(value, options, partialMarkup) {
  try {
    return await minifyHTMLOnce(value, { ...options }, partialMarkup);
  } catch (err) {
    if (err !== framesetFound) throw err;
    // Whether browsers read or ignore a `frameset` is up to most of what stands before it
    return minifyHTMLOnce(value, { ...options, minifySVG: null, removeEmptyElements: false, removeOptionalTags: false, holdsFrameset: true }, partialMarkup);
  }
}

/**
 * @param {string} value
 * @param {ProcessedOptions} options - Changed while minifying
 * @param {boolean} [partialMarkup] - Whether treating input as partial markup
 * @returns {Promise<string>}
 */
async function minifyHTMLOnce(value, options, partialMarkup) {
  // Input length limit, against ReDoS
  if (options.maxInputLength && value.length > options.maxInputLength) {
    throw new Error(`Input length (${value.length}) exceeds maximum allowed length (${options.maxInputLength})`);
  }

  const keepsEdges = keepsEdgeWhitespace(options);

  // Whitespace the input ends in, which goes unless that end is kept as written
  const inputEnd = value.slice(trimWhitespaceEnd(value).length);
  if (options.collapseWhitespace && !keepsEdges) {
    value = collapseWhitespace(value, options, true, true);
  }

  const resolveName = options.name;
  /** @type {HTMLAttribute[]} */
  const emptyAttrs = [];

  const output = new OutputBuffer({
    recordsTags: Boolean(options.maxLineLength),
    recordsMerges: Boolean(options.mergeScripts || options.mergeStyles),
    escapesOpenLt: Boolean(options.continueOnParseError),
    holdsIgnored: entry => uidIgnore !== undefined && entry.indexOf(uidIgnore) !== -1
  });
  // For reading only, as changes go through `output`
  const buffer = output.entries;
  const bufferTags = output.tags;
  // What `precedesTransparentRun` found last, and the parameter that goes for
  let transparentRunResult = false;
  let transparentRunSkips = false;
  // How deep parsing is in `template` and `noscript` elements, whose style sheets don’t
  // apply as written
  let inertDepth = 0;
  // How many elements are open whose end tag, in a script, ends them (see `RE_FALLBACK_END`),
  // in all and by name
  let fallbackDepth = 0;
  // Whether something is gone behind which browsers ignore a `head`
  let headBlockerRemoved = false;
  let headAhead = true;
  // Whether the custom fragment or `htmlmin:ignore` block up next holds a `head`
  let isHeadWithin = false;
  /** @type {Map<string, number>} */
  const fallbackCounts = new Map();
  /** @type {string} */
  let charsPrevTag = '';
  // Formatting elements closed other than by their end tag, like the `a` in `<p><a><div>`,
  // which browsers reopen at the next text—even if only whitespace, which then has to stay
  /** @type {Map<string, number>} */
  const formattingPending = new Map();
  // The text since the last element that separates it, as far as `appendChars` keeps it
  let currentChars = '';
  /** @type {boolean} */
  let hasChars = false;
  // Whether an `htmlmin:ignore` block follows the last start tag
  let holdsIgnored = false;
  // Open elements under `removeEmptyElements`, so an element whose content went is removed,
  // too: where its start tag sits in `buffer`, and whether anything kept went in since,
  // and what the text before it was (including entries its start tag trimmed)
  /** @type {OpenElementStack<{tag: string, closed?: boolean, indexed?: boolean, index: number, empty: boolean, holdsElement?: boolean, before: {chars: string, prevTag: string, gapIndex: number, trims: Array<[number, string]>}, omittedStartTag?: {tag: string, text: string} | undefined, omittedEndTag?: {tag: string, text: string} | undefined, impliedEnds?: Array<{tag: string, text: string}> | undefined}>} */
  const openElements = new OpenElementStack();
  // End tags not written, for the start tag that comes next (`text` is empty where one can’t be)
  /** @type {Array<{tag: string, text: string}>} */
  let impliedEnds = [];
  let impliedEndsIndex = -1;
  // Under `selfCloseForeignElements`, the open `svg` and `math` elements and the integration points
  // in them, whose children are HTML, which a slash does not close
  /** @type {string[]} */
  const foreignScopes = [];
  // A start tag the parser implied without writing it, whose end tag, if it comes next, is a stray
  // one that browsers read as an empty element (as `</p>` is), so it must not be omitted
  let impliedStartTag = '';
  // Whether the parser found the document to be in no-quirks mode, where `table` closes a `p`
  let tableClosesP = false;
  // Whether the text being processed is such that its trailing whitespace waits for what follows
  // (see `transparentGapIndex`), and how deep inside elements that don’t render parsing is
  let transparentGapPending = false;
  let transparentDepth = 0;
  let currentTag = '';
  // Whether that tag is kept as written, so that it may end in a value a slash would become part of
  let currentTagWritten = false;
  /** @type {Array<{name: string, value?: string, quote?: string, customAssign?: string, customOpen?: string, customClose?: string}>} */
  let currentAttrs = [];
  /** @type {OpenElementStack<{tag: string}>} */
  const stackNoTrimWhitespace = new OpenElementStack();
  /** @type {OpenElementStack<{tag: string}>} */
  const stackNoCollapseWhitespace = new OpenElementStack();
  let preDepth = 0; // Count of `pre` entries in `stackNoTrimWhitespace`
  // Whether the text being processed ends in a line break before an end tag inside `pre`
  let textEndsPreLine = false;
  let optionalStartTag = '';
  let optionalEndTag = '';
  let optionalEndTagEmitted = false;
  // Whether the latest text was kept verbatim, as in `pre` or `script`
  let textVerbatim = false;
  // Whether the end of the input was kept as written, where whitespace may be content
  let restKept = false;
  /** @type {string[]} */
  const ignoredMarkupChunks = [];
  // Placeholders of `htmlmin:ignore` blocks where whitespace collapses, each followed
  // by where in `buffer` it went
  /** @type {Array<string | number>} */
  const ignoredMarkupCollapsing = [];
  // Custom fragments with the whitespace around them, before them, and after them, and where the
  // last one of a run starts
  /** @type {Array<[string, string, string, number]>} */
  const ignoredCustomMarkupChunks = [];
  // Custom fragments whose surrounding whitespace is never trimmed, as it separates attributes
  /** @type {Set<number>} */
  const customMarkupInTags = new Set();
  // Custom fragments in text and values that keep whitespace, and those in CSS and JavaScript,
  // where it may matter, too (a line break may end a comment or statement, or be in a string)
  /** @type {Set<number>} */
  const customMarkupVerbatim = new Set();
  /** @type {Set<number>} */
  const customMarkupInCode = new Set();
  // Custom fragments in text that may hold character references
  /** @type {Set<number>} */
  const customMarkupInText = new Set();
  // Attributes joined with the custom fragments they run into, to be written as they are
  /** @type {WeakSet<HTMLAttribute>} */
  const opaqueAttrs = new WeakSet();
  /** @type {string | undefined} */
  let uidIgnore;
  /** @type {RegExp | undefined} */
  let uidIgnorePlaceholderPattern;
  /** @type {string | undefined} */
  let uidAttr;
  /** @type {RegExp | undefined} */
  let uidPattern;
  /** @type {RegExp | undefined} */
  let uidAttrLeadingPattern;
  /** @type {RegExp | undefined} */
  let uidAttrTrailingPattern;
  /** @type {RegExp | undefined} */
  let uidAttrExactPattern;
  // Create inline tags/text sets with custom elements
  const customElementsInput = options.inlineCustomElements ?? [];
  const customElementsArr = Array.isArray(customElementsInput) ? customElementsInput : Array.from(customElementsInput);
  const normalizedCustomElements = customElementsArr.map(name => resolveName(name));
  // Fast path: Reuse base sets if no custom elements
  const inlineTextSet = normalizedCustomElements.length
    ? new Set([...inlineElementsToKeepWhitespaceWithin, ...normalizedCustomElements])
    : inlineElementsToKeepWhitespaceWithin;
  const inlineElements = normalizedCustomElements.length
    ? new Set([...inlineElementsToKeepWhitespaceAround, ...normalizedCustomElements])
    : inlineElementsToKeepWhitespaceAround;
  const inlineSets = normalizedCustomElements.length
    ? buildInlineSets(inlineElements, inlineTextSet)
    : defaultInlineSets;

  /** @type {Array<{tag: string, attrs: {[x: string]: string | undefined} | null}>} */
  let removeEmptyElementsExcept;
  if (options.removeEmptyElementsExcept && !Array.isArray(options.removeEmptyElementsExcept)) {
    options.log('Warning: `removeEmptyElementsExcept` option must be an array, received: ' + typeof options.removeEmptyElementsExcept);
    removeEmptyElementsExcept = [];
  } else {
    removeEmptyElementsExcept = parseRemoveEmptyElementsExcept(options.removeEmptyElementsExcept || [], options);
  }

  const customFragments = (options.ignoreCustomFragments || []).map(toFragment);
  // Fragments that end in a literal delimiter can’t match more than they do
  const checksExtended = options.delimiters.patterns.length > 0;

  // Temporarily replace ignored chunks with comments, so whatever they hold needn’t be parsed
  if (value.indexOf('<!-- htmlmin:ignore -->') !== -1) {
    // Use `indexOf`-based O(n) loop instead of a global regex with [\s\S]*? to avoid O(n²)
    // backtracking on adversarial HTML with many `<!--` prefixes but no closing marker
    const ignoreMarker = '<!-- htmlmin:ignore -->';
    const ignoreMarkerLen = ignoreMarker.length;
    const endsInTag = (/** @type {string} */ text) => RE_TAG_OPEN.test(text.slice(text.lastIndexOf('>') + 1));
    let ignoreResult = '';
    let ignorePos = 0;
    // The end of the text before a block, without the comments of blocks before it
    const reachBefore = Math.max(options.delimiters.reach, 2);
    let before = '';
    while (ignorePos < value.length) {
      const ignoreStart = value.indexOf(ignoreMarker, ignorePos);
      if (ignoreStart === -1) { ignoreResult += value.slice(ignorePos); break; }
      ignoreResult += value.slice(ignorePos, ignoreStart);
      const ignoreEnd = value.indexOf(ignoreMarker, ignoreStart + ignoreMarkerLen);
      if (ignoreEnd === -1) { ignoreResult += value.slice(ignoreStart); break; }
      const group1 = value.slice(ignoreStart + ignoreMarkerLen, ignoreEnd);
      const textAfter = value.slice(ignoreEnd + ignoreMarkerLen, ignoreEnd + ignoreMarkerLen + reachBefore);
      before = (before + value.slice(Math.max(ignorePos, ignoreStart - reachBefore), ignoreStart)).slice(-reachBefore);
      const beforeEnd = (before + group1.slice(-reachBefore)).slice(-reachBefore);
      // Without a comment that splits a tag, what stands around it would become one
      // (custom fragments may hold a `>`, and render to nothing)
      if (splitsTag(value, ignoreStart) || splitsTag(value, ignoreEnd) || endsInTag(group1) ||
          (customFragments.length && endsInTag(replaceCustomFragments(group1, customFragments, () => ' '))) ||
          // Nor may it become template code, or end a CDATA section
          formsAcross(before, group1 + textAfter, options.delimiters) || formsAcross(beforeEnd, textAfter, options.delimiters)) {
        before = '';
        ignoreResult += value.slice(ignoreStart, ignoreEnd + ignoreMarkerLen);
        ignorePos = ignoreEnd + ignoreMarkerLen;
        continue;
      }
      if (!uidIgnore) {
        uidIgnore = uniqueId(value);
        const pattern = new RegExp('^' + uidIgnore + '([0-9]+)$');
        uidIgnorePlaceholderPattern = new RegExp('^<!--' + uidIgnore + '(\\d+)-->$');
        if (options.ignoreCustomComments) {
          options.ignoreCustomComments = options.ignoreCustomComments.slice();
        } else {
          options.ignoreCustomComments = [];
        }
        options.ignoreCustomComments.push(pattern);
      }
      const token = '<!--' + uidIgnore + ignoredMarkupChunks.length + '-->';
      ignoredMarkupChunks.push(group1);
      before = beforeEnd;
      ignoreResult += token;
      ignorePos = ignoreEnd + ignoreMarkerLen;
    }
    value = ignoreResult;
  }

  const patternIgnored = uidIgnore ? new RegExp('<!--' + uidIgnore + '([0-9]+)-->', 'g') : null;
  const restoreIgnored = (/** @type {string} */ text, /** @type {string} */ comment) =>
    !patternIgnored || !text.includes(/** @type {string} */ (uidIgnore)) ? text : text.replace(patternIgnored, (match, index) => {
      const content = ignoredMarkupChunks[+index];
      return content === undefined ? match : comment + content + comment;
    });
  const restoreIgnoreComments = (/** @type {string} */ text) => restoreIgnored(text, '<!-- htmlmin:ignore -->');
  const decodeAttribute = uidIgnore ? await getDecodeHTMLAttribute() : identity;

  // Minifiers escape `<!--` or read it as a comment, so what they get are placeholders without it
  if (uidIgnore) {
    const marker = uidIgnore;
    const pattern = new RegExp('<!--' + marker + '(\\d+)-->', 'g');
    const patternInCode = new RegExp(marker + '(\\d+)' + marker, 'g');
    const placeholders = {
      marker,
      subject: 'an `htmlmin:ignore` block',
      log: options.log,
      prepare: (/** @type {string} */ text) => {
        /** @type {Map<string, string>} */
        const contents = new Map();
        const source = text.replace(pattern, (_match, index) => {
          const placeholder = marker + index + marker;
          contents.set(placeholder, ignoredMarkupChunks[+index] ?? '');
          return placeholder;
        });
        const restore = (/** @type {unknown} */ minified) =>
          typeof minified === 'string' ? minified.replace(patternInCode, `<!--${marker}$1-->`) : text;
        return { source, written: text, contents, restore };
      }
    };
    if (options.minifyCSS !== identity) options.minifyCSS = guardPlaceholders(options.minifyCSS, false, placeholders);
    if (options.minifyJS !== identity) options.minifyJS = guardPlaceholders(options.minifyJS, true, placeholders);
  }

  // Sort functions are created after `htmlmin:ignore` processing but before custom fragment UID
  // markers, so frequency analysis can reach ignored content via UID tokens
  if ((options.sortAttributes && typeof options.sortAttributes !== 'function') ||
      (options.sortClassNames && typeof options.sortClassNames !== 'function')) {
    await createSortFns(value, options, uidIgnore ?? '', ignoredMarkupChunks);
  }

  if (customFragments.length) {
    // Temporarily replace custom ignored fragments with unique attributes
    const replaceFragment = function (/** @type {string} */ match, /** @type {number} */ startLast) {
      // Nothing in a fragment is a comment to the template engine, or may be to browsers
      const partBefore = restoreIgnoreComments(match.slice(0, startLast));
      match = partBefore + restoreIgnoreComments(match.slice(startLast));
      if (!uidAttr) {
        uidAttr = uniqueId(value);
        uidPattern = new RegExp('((?<!\\s)\\s+|)' + uidAttr + '([0-9]+)' + uidAttr + '(\\s*)', 'g');
        uidAttrLeadingPattern = new RegExp('^\\s*' + uidAttr + '(\\d+)' + uidAttr);
        uidAttrTrailingPattern = new RegExp(uidAttr + '(\\d+)' + uidAttr + '\\s*$');
        uidAttrExactPattern = new RegExp('^' + uidAttr + '(\\d+)' + uidAttr + '$');

        const placeholders = {
          marker: uidAttr,
          subject: 'a custom fragment',
          log: options.log,
          ...(checksExtended ? { countExtended: (/** @type {string} */ text) => findExtended(text).length } : {}),
          prepare: (/** @type {string} */ text) => ({
            source: text.replace(/** @type {RegExp} */ (uidPattern), function (/** @type {string} */ _match, /** @type {string} */ prefix, /** @type {string} */ index, /** @type {string} */ suffix) {
              const chunks = ignoredCustomMarkupChunks[+index];
              customMarkupInCode.add(+index);
              return (prefix && (chunks?.[1] ?? '')) + uidAttr + index + uidAttr + (suffix && (chunks?.[2] ?? ''));
            })
          })
        };
        if (options.minifyCSS !== identity) options.minifyCSS = guardPlaceholders(options.minifyCSS, false, placeholders);
        if (options.minifyJS !== identity) options.minifyJS = guardPlaceholders(options.minifyJS, true, placeholders);
      }

      const token = uidAttr + ignoredCustomMarkupChunks.length + uidAttr;
      // Split off leading and trailing whitespace without a regex, which would
      // backtrack quadratically over inner whitespace runs
      const leading = match.length - match.trimStart().length;
      const trailing = leading === match.length ? 0 : match.length - match.trimEnd().length;
      ignoredCustomMarkupChunks.push([match, match.slice(0, leading), match.slice(match.length - trailing), Math.max(partBefore.length - leading, 0)]);
      return '\t' + token + '\t';
    };

    value = replaceCustomFragments(value, customFragments, replaceFragment);
  }

  // HTML reads every line break as a line feed, while ignored markup and custom fragments,
  // now placeholders, stay as written
  if (value.indexOf('\r') !== -1) {
    value = value.replace(RE_LINE_BREAK_CR, '\n');
  }

  // The source of text with placeholders in it, with the comments around `htmlmin:ignore` blocks
  const patternFragments = uidAttr ? new RegExp('\\t?' + uidAttr + '([0-9]+)' + uidAttr + '\\t?', 'g') : null;
  const toSource = patternFragments || patternIgnored
    ? (/** @type {string} */ text) => {
        if (patternFragments && text.includes(/** @type {string} */ (uidAttr))) {
          text = text.replace(patternFragments, (match, index) => ignoredCustomMarkupChunks[+index]?.[0] ?? match);
        }
        return restoreIgnoreComments(text);
      }
    : undefined;
  if (toSource && (ignoredMarkupChunks.some(chunk => RE_FRAMESET.test(chunk)) || ignoredCustomMarkupChunks.some(chunk => RE_FRAMESET.test(chunk?.[0] ?? '')))) {
    startOverForFrameset();
  }

  // Custom fragment and `htmlmin:ignore` placeholders hold these
  const markers = [uidAttr, uidIgnore].filter(marker => marker !== undefined);

  // Whitespace after a placeholder without the padding of it, and of a placeholder that follows
  function unpadSuffix(/** @type {string} */ suffix, /** @type {string} */ str, /** @type {number} */ end) {
    const rest = suffix.replace(RE_TAB_START, '');
    return str.startsWith(/** @type {string} */ (uidAttr), end) ? rest.replace(RE_TAB_END, '') : rest;
  }

  // Put a custom fragment’s own whitespace in place of its placeholder’s padding; where that is
  // gone, the minifier wrote the whitespace (e.g., by sorting), needed if the fragment has none
  function restorePrefix(/** @type {string} */ prefix, /** @type {string} */ leading) {
    return prefix.endsWith('\t') ? prefix.slice(0, -1) + leading : leading || prefix;
  }

  function restoreSuffix(/** @type {string} */ suffix, /** @type {string} */ trailing, /** @type {string} */ str, /** @type {number} */ end) {
    const rest = unpadSuffix(suffix, str, end);
    return suffix.startsWith('\t') ? trailing + rest : trailing || rest;
  }

  // Find the custom fragments (of those with placeholders in the text) that the text extends
  function findExtended(/** @type {string} */ str) {
    const pieces = [''];
    const starts = [];
    let position = 0;
    for (const uidMatch of str.matchAll(/** @type {RegExp} */ (uidPattern))) {
      const [whole, leading, trailing, start] = ignoredCustomMarkupChunks[+(uidMatch[2] ?? 0)] ?? ['', '', '', 0];
      pieces[pieces.length - 1] += str.slice(position, uidMatch.index) + restorePrefix(uidMatch[1] ?? '', leading);
      pieces.push(whole.slice(leading.length, whole.length - trailing.length), restoreSuffix(uidMatch[3] ?? '', trailing, str, uidMatch.index + uidMatch[0].length));
      starts.push(start);
      position = uidMatch.index + uidMatch[0].length;
    }
    pieces[pieces.length - 1] += str.slice(position);
    return findExtendedFragments(pieces, starts, customFragments);
  }

  // Escape text in a value where it extends the custom fragment before it
  function escapeExtendingValue(/** @type {string} */ attrValue) {
    const extended = new Set(findExtended(attrValue));
    if (!extended.size) return attrValue;
    let index = -1;
    return attrValue.split(new RegExp(`(${uidAttr}\\d+${uidAttr})`)).map((part, i) => {
      if (i % 2) index++;
      return i % 2 === 0 && extended.has(index) ? escapeStart(part) : part;
    }).join('');
  }

  // Mark a custom fragment in the output, to check for text that extends it
  function delimitFragment(/** @type {number} */ index, /** @type {string} */ fragment) {
    return checksExtended && customMarkupInText.has(index) ? `${uidAttr}${index};${fragment}${uidAttr};` : fragment;
  }

  // Escape text in the output where it extends the custom fragment before it
  function escapeExtendingText(/** @type {string} */ str) {
    if (!checksExtended || !uidAttr || !str.includes(uidAttr)) return str;
    const pieces = [];
    const starts = [];
    for (const [i, part] of str.split(uidAttr).entries()) {
      // Markers alternate between `<uid><index>;` and `<uid>;`
      const head = i === 0 ? 0 : part.indexOf(';') + 1;
      if (i % 2) starts.push(ignoredCustomMarkupChunks[+part.slice(0, head - 1)]?.[3] ?? 0);
      pieces.push(part.slice(head));
    }
    for (const index of findExtendedFragments(pieces, starts, customFragments)) {
      pieces[index * 2 + 2] = escapeStart(pieces[index * 2 + 2] ?? '');
    }
    return pieces.join('');
  }

  // Record the custom fragments in (part of) a tag
  function markTagFragments(/** @type {string} */ str) {
    for (const uidMatch of str.matchAll(/** @type {RegExp} */ (uidPattern))) {
      customMarkupInTags.add(+(uidMatch[2] ?? 0));
    }
  }

  // Record the custom fragments in text or a value that keeps whitespace
  function markVerbatimFragments(/** @type {string} */ str) {
    for (const uidMatch of str.matchAll(/** @type {RegExp} */ (uidPattern))) {
      customMarkupVerbatim.add(+(uidMatch[2] ?? 0));
    }
  }

  function prepareAttrFragments(/** @type {string} */ tag, /** @type {{name: string, value: string | undefined}} */ normalizedAttr, /** @type {ProcessedOptions} */ optionsTag) {
    const { name, value: attrValue } = normalizedAttr;
    const marker = /** @type {string} */ (uidAttr);
    if (name.includes(marker)) markTagFragments(name);
    if (attrValue?.includes(marker) && keepsAttributeWhitespace(tag, name.toLowerCase(), attrValue, optionsTag, name)) markVerbatimFragments(attrValue);
    if (checksExtended && attrValue?.includes(marker)) normalizedAttr.value = escapeExtendingValue(attrValue);
  }

  // Source text of an attribute, as far as it matters
  function rawAttr(/** @type {HTMLAttribute} */ attr) {
    if (opaqueAttrs.has(attr)) {
      return attr.name;
    }
    let raw = attr.name;
    // Skip values the parser filled in for bare boolean attributes
    if (attr.value !== undefined && !(attr.quote === '' && attr.value === attr.name)) {
      raw += (attr.customAssign ?? '=') + (attr.quote ?? '') + attr.value + (attr.quote ?? '');
    }
    return (attr.customOpen ?? '') + raw + (attr.customClose ?? '');
  }

  // Behind a custom fragment that may end the tag for browsers, decoding or minifying a value
  // must not write what they would read as markup, so that such an attribute stays as written
  function keepMarkupOut(/** @type {any} */ result, /** @type {HTMLAttribute} */ attr) {
    if (!result || result.value === attr.value || !RE_MARKUP_WITHIN.test(result.value ?? '')) return result;
    return keepAttrWritten(attr);
  }

  function keepAttrWritten(/** @type {HTMLAttribute} */ attr) {
    /** @type {HTMLAttribute} */
    const raw = { name: rawAttr(attr), customAssign: '', customOpen: '', customClose: '', quote: '' };
    opaqueAttrs.add(raw);
    return { name: raw.name, value: undefined, attr: raw };
  }

  // The last index of each attribute name browsers may read, also in and next to custom fragments
  function findLastNames(/** @type {HTMLAttribute[]} */ attrs) {
    /** @type {Map<string, number>} */
    const lastNames = new Map();
    attrs.forEach((attr, i) => {
      const source = toSource?.(attr.name) ?? attr.name;
      for (const name of source.toLowerCase().split(/[\s"'/=>]+/)) lastNames.set(name, i);
    });
    return lastNames;
  }

  /**
   * Join each attribute a custom fragment runs into without whitespace with that fragment,
   * so that no later step separates, drops, changes, or reorders them
   * @param {HTMLAttribute[]} attrs - Joined in place
   * @returns {boolean} Whether the first attribute runs into the tag name
   */
  function joinFragmentAttrs(attrs) {
    const pattern = /** @type {RegExp} */ (uidAttrExactPattern);
    let joinsTag = false;
    let writeIndex = 0;
    // Padding of the previous attribute if that is a fragment without value
    /** @type {[string, string, string, number] | null | undefined} */
    let prevChunks = null;
    for (const attr of attrs) {
      const uidMatch = pattern.exec(attr.name);
      const chunks = uidMatch ? ignoredCustomMarkupChunks[+(uidMatch[1] ?? 0)] : null;
      const joins = prevChunks ? prevChunks[2] === '' : chunks?.[1] === '';
      prevChunks = attr.value === undefined ? chunks : null;
      if (!joins) {
        attrs[writeIndex++] = attr;
        continue;
      }
      const prev = writeIndex ? attrs[writeIndex - 1] : undefined;
      if (!prev) {
        joinsTag = true;
      }
      /** @type {HTMLAttribute} */
      const joined = { name: (prev ? rawAttr(prev) : '') + rawAttr(attr), customAssign: '=', customOpen: '', customClose: '', quote: '' };
      opaqueAttrs.add(joined);
      attrs[prev ? writeIndex - 1 : writeIndex++] = joined;
    }
    attrs.length = writeIndex;
    return joinsTag;
  }

  /**
   * Restore the whitespace on one side of a custom fragment where whitespace stays as written
   * @param {string} str - Whitespace there, where the placeholder’s own padding stands for the fragment’s
   * @param {string} padding - The fragment’s own
   * @param {boolean} trim
   * @param {boolean} leading
   */
  function restoreVerbatimFragmentSide(str, padding, trim, leading) {
    if (str === '\t') return padding;
    // What a minifier wrote stays, as adding a line break could end a statement (`return`)
    return str || (options.collapseWhitespace ? restoreFragmentSide(padding, trim, leading) : padding);
  }

  /**
   * Restore the whitespace on one side of a custom fragment
   * @param {string} str - Whitespace the minifier left there and the fragment’s own padding
   * @param {boolean} trim
   * @param {boolean} leading
   */
  function restoreFragmentSide(str, trim, leading) {
    if (!str) {
      return str;
    }
    return collapseWhitespace(str, {
      preserveLineBreaks: options.preserveLineBreaks,
      conservativeCollapse: !trim
    }, leading, !leading);
  }

  // Under `caseSensitive`, names are read in lowercase all the same, while `buffer` and hooks
  // get them as written, so the defaults a hook may call take any spelling then
  const namesAsWritten = Boolean(options.namesAsWritten);
  const defaultCanCollapse = namesAsWritten
    ? (/** @type {string} */ tag) => defaultCanCollapseWhitespace(tag.toLowerCase())
    : defaultCanCollapseWhitespace;
  const defaultCanTrim = namesAsWritten
    ? (/** @type {string} */ tag) => defaultCanTrimWhitespace(tag.toLowerCase())
    : defaultCanTrimWhitespace;

  // The defaults decide by `tag`, a hook gets `tagOut`; without a hook, the
  // option holds the default itself
  function canCollapseWhitespace(/** @type {string} */ tag, /** @type {string} */ tagOut, /** @type {HTMLAttribute[]} */ attrs) {
    const hook = options.canCollapseWhitespace;
    return hook === defaultCanCollapseWhitespace ? defaultCanCollapseWhitespace(tag) : hook(tagOut, attrs, defaultCanCollapse);
  }

  function canTrimWhitespace(/** @type {string} */ tag, /** @type {string} */ tagOut, /** @type {HTMLAttribute[]} */ attrs) {
    const hook = options.canTrimWhitespace;
    return hook === defaultCanTrimWhitespace ? defaultCanTrimWhitespace(tag) : hook(tagOut, attrs, defaultCanTrim);
  }

  function recordContentOf(/** @type {MergeRecord} */ record) {
    return restoreSVGRawText(buffer.slice(record.content, record.end).join(''));
  }

  // The placeholder that text passes SVGO as
  function hideFromSVGO(/** @type {string} */ text) {
    uidSVGRawText ||= uniqueId(value);
    svgRawTexts.push(text);
    return '/*!' + uidSVGRawText + (svgRawTexts.length - 1) + '*/';
  }

  function restoreSVGRawText(/** @type {string} */ text) {
    return uidSVGRawText && text.includes(uidSVGRawText)
      ? text.replace(new RegExp('/\\*!' + uidSVGRawText + '([0-9]+)\\*/', 'g'), (match, index) => svgRawTexts[+index] ?? match)
      : text;
  }

  // Custom fragments as written, to compare attributes by
  function restoreFragments(/** @type {string} */ text) {
    return uidPattern && text.includes(/** @type {string} */ (uidAttr))
      ? text.replace(uidPattern, (/** @type {string} */ match, /** @type {string} */ prefix, /** @type {string} */ index, /** @type {string} */ suffix) =>
        prefix + (ignoredCustomMarkupChunks[+index]?.[0] ?? match) + suffix)
      : text;
  }

  // Whether the entries from `from` to `to` (exclusive) are whitespace that may sit between
  // merged elements
  function isMergeGap(/** @type {number} */ from, /** @type {number} */ to) {
    for (let i = from; i < to; i++) {
      const entry = buffer[i] ?? '';
      if (entry && !RE_WS_ONLY.test(entry)) return false;
    }
    return true;
  }

  function createMergeRecord(/** @type {'script' | 'style'} */ kind, /** @type {HTMLAttribute[]} */ attrs) {
    const key = getMergeKey(kind, attrs, restoreFragments, options.mergeRemovingIDs);
    const hasIDs = key !== null && Boolean(options.mergeRemovingIDs) && findAttr(attrs, 'id') !== undefined;
    return { kind, start: buffer.length, content: -1, end: -1, key, tail: '', deferred: false, hasIDs, startTag: null };
  }

  // Whether an element’s start tag, if it has IDs to remove, is still as written
  function keepsStartTag(/** @type {MergeRecord} */ record) {
    if (!record.hasIDs) return true;
    const startTag = record.startTag;
    return startTag !== null && startTag.written.every((entry, i) => buffer[record.start + i] === entry);
  }

  // Whether an element is like the one before and follows it with only whitespace between
  function followsAlike(/** @type {MergeRecord} */ recordPrev, /** @type {MergeRecord} */ record) {
    return record.key !== null && record.key === recordPrev.key && record.start > recordPrev.end &&
      isMergeGap(recordPrev.end + 1, record.start);
  }

  // Whether the `style` element being parsed, holding `css`, joins the last element recorded
  // (or its run), so that its CSS is minified with the run’s rather than on its own
  function joinsStyleRun(/** @type {MergeRecord} */ record, /** @type {string} */ css) {
    const recordPrev = output.mergeRecords?.[output.mergeRecords.length - 1];
    return recordPrev !== undefined && followsAlike(recordPrev, record) && canStyleSheetsJoin(recordPrev.tail, css);
  }

  // Merge each run of `script` or `style` elements that only whitespace separates into its
  // first, as long as they are compatible; whitespace that may separate text goes after it.
  // CSS whose minification was deferred to the run is minified here.
  async function mergeElements(/** @type {MergeRecord[]} */ records) {
    /** @type {Array<{records: MergeRecord[], parts: string[]}>} */
    const runs = [];
    /** @type {{records: MergeRecord[], parts: string[]} | null} */
    let run = null;
    /** @type {MergeRecord | null} */
    let recordPrev = null;
    // What decides whether more may follow: For style sheets, the last CSS of the run that
    // isn’t blank; for scripts, whether the run’s code holds `<!--` (or a custom fragment),
    // and whether it’s strict
    let tail = '';
    let holdsCommentStart = false;
    /** @type {boolean | null} */
    let isStrictRun = null;
    for (const record of records) {
      const content = recordContentOf(record);
      const isStyle = record.kind === 'style';
      const isUsable = record.key !== null && RE_START_TAG.test(buffer[record.start] ?? '') && RE_END_TAG.test(buffer[record.end] ?? '') &&
        (isStyle || !holdsHashbang(content)) && keepsStartTag(record);
      if (run && isUsable && recordPrev && followsAlike(recordPrev, record) &&
          (isStyle ? canStyleSheetsJoin(tail, content) : canScriptFollow(holdsCommentStart, isStrictRun, content, markers))) {
        run.records.push(record);
        run.parts.push(content);
      } else {
        // Where what was to be merged no longer is, the CSS is still to be minified
        run = isUsable || record.deferred ? { records: [record], parts: [content] } : null;
        if (run) runs.push(run);
        tail = '';
        holdsCommentStart = false;
        isStrictRun = run && !isStyle ? isStrictScript(content, markers) : null;
      }
      if (!isStyle) holdsCommentStart ||= content.indexOf('<!--') !== -1 || markers.some(marker => content.includes(marker));
      else if (content.trim()) tail = content;
      recordPrev = isUsable ? record : null;
    }

    /** @type {Promise<void>[]} */
    const pending = [];
    for (const { records: merged, parts } of runs) {
      const first = /** @type {MergeRecord} */ (merged[0]);
      if (merged.length < 2) {
        if (first.deferred) {
          pending.push((async () => {
            const css = await options.minifyCSS(parts[0] ?? '', undefined, options.cssContext);
            for (let i = first.content + 1; i < first.end; i++) output.set(i, '');
            output.set(first.content, escapeStyleEnd(css));
          })());
        }
        continue;
      }
      const last = /** @type {MergeRecord} */ (merged[merged.length - 1]);
      const hidesText = uidSVGRawText !== '' && merged.some(record => buffer[record.content]?.includes(uidSVGRawText));
      // The first whitespace between the elements stays, right after the first one
      let gapFrom = -1;
      let gapTo = -1;
      for (let i = 1; i < merged.length && gapFrom === -1; i++) {
        const from = /** @type {MergeRecord} */ (merged[i - 1]).end + 1;
        const to = /** @type {MergeRecord} */ (merged[i]).start;
        if (buffer.slice(from, to).join('')) {
          gapFrom = from;
          gapTo = to;
        }
      }
      for (let i = first.end + 1; i <= last.end; i++) {
        if (i < gapFrom || i >= gapTo) output.set(i, '');
      }
      // Unless nothing or whitespace is on either side anyway
      if (gapFrom !== -1) {
        const [before] = output.findNeighbors(first.start);
        const [, after] = output.findNeighbors(last.end + 1);
        const textBefore = buffer[before] ?? '';
        const textAfter = buffer[after] ?? '';
        if ((!keepsEdges && (before < 0 || after >= buffer.length)) || trimWhitespaceEnd(textBefore) !== textBefore || RE_WS_START.test(textAfter)) {
          for (let i = gapFrom; i < gapTo; i++) output.set(i, '');
        }
      }
      for (let i = first.content + 1; i < first.end; i++) output.set(i, '');
      if (first.startTag) {
        const { written, withoutIDs } = first.startTag;
        for (let i = 0; i < written.length; i++) output.set(first.start + i, withoutIDs[i] ?? '');
      }
      if (first.kind === 'script') {
        const script = joinScripts(parts, markers);
        output.set(first.content, hidesText ? hideFromSVGO(script) : script);
        continue;
      }
      const css = joinStyleSheets(parts);
      output.set(first.content, css);
      if (options.minifyCSS === identity) continue;
      pending.push((async () => {
        // Minified as one, the style sheets may share rules—unless CSS of them is to stay as it is
        if (!parts.some(part => part.trim() && declinesMinify(options, 'canMinifyCSS', part, undefined))) {
          const minified = await options.minifyCSS(css, undefined, options.cssContext);
          // Where the whole is left as is, CSS left to it may still be minified on its own
          if (minified !== css || !merged.some(record => record.deferred)) {
            output.set(first.content, escapeStyleEnd(minified));
            return;
          }
        }
        const minified = await Promise.all(merged.map((record, i) => record.deferred
          ? options.minifyCSS(parts[i] ?? '', undefined, options.cssContext)
          : parts[i] ?? ''));
        output.set(first.content, escapeStyleEnd(joinStyleSheets(minified)));
      })());
    }
    await Promise.all(pending);
  }

  // With whitespace kept as is, a removed node must not leave a line of nothing but
  // whitespace behind: The text around the removal (at `index`) drops that line. The start
  // of the output counts as a line break, and blank lines of the source stay.
  function removeWhitespaceLine(/** @type {number} */ index) {
    const [first, after] = output.findNeighbors(index);
    // The end of the output is left to `trimOutputWhitespace`
    if (after === buffer.length) {
      return;
    }
    const next = buffer[after] ?? '';
    if (!RE_BLANKS_LINE_BREAK_START.test(next)) {
      return;
    }
    // Blanks between nodes removed from the same line belong to that line
    let before = first;
    while (before >= 0 && (buffer[before] === '' || RE_BLANKS_ONLY.test(buffer[before] ?? ''))) {
      before--;
    }
    const prev = buffer[before] ?? '';
    if (before >= 0 && !RE_LINE_BREAK_BLANKS_END.test(prev)) {
      return;
    }
    for (let i = before + 1; i <= first; i++) {
      output.set(i, '');
    }
    // The line break goes on the side of the text before the removal, so that the text after
    // it keeps its own for a removal that may follow
    if (before < 0) {
      output.set(after, next.replace(RE_BLANKS_LINE_BREAK_START, ''));
    } else {
      output.set(before, prev.replace(RE_LINE_BREAK_BLANKS_END, ''));
      output.set(after, next.replace(RE_BLANKS_START, ''));
    }
  }

  // Whitespace at either end of the output goes, but not verbatim whitespace, nor whitespace
  // that `conservativeCollapse` or `preserveLineBreaks` promise to keep, nor that of partial
  // markup, whose ends join other markup
  function trimOutputWhitespace() {
    if (options.partialMarkup || (options.collapseWhitespace && (options.conservativeCollapse || options.preserveLineBreaks))) {
      return;
    }
    // Tags start with `<` and end with `>`, so whitespace at either end belongs to text
    if (!textVerbatim && !restKept) {
      let index = buffer.length - 1;
      while (index >= 0 && (buffer[index] === '' || RE_WS_ONLY.test(buffer[index] ?? ''))) {
        output.set(index--, '');
      }
      if (index >= 0) {
        output.set(index, trimWhitespaceEnd(buffer[index] ?? ''));
      }
    }
    let index = 0;
    while (index < buffer.length && (buffer[index] === '' || RE_WS_ONLY.test(buffer[index] ?? ''))) {
      output.set(index++, '');
    }
    if (index < buffer.length) {
      output.set(index, (buffer[index] ?? '').replace(RE_WS_START, ''));
    }
  }

  // Whitespace next to an `htmlmin:ignore` block that starts or ends with whitespace renders
  // the same without it; a line break under `preserveLineBreaks` stays unless the block has one
  function trimIgnoreEdges() {
    const indexStart = '<!--'.length + (uidIgnore ?? '').length;
    for (let i = 0; i < ignoredMarkupCollapsing.length; i += 2) {
      const placeholder = /** @type {string} */ (ignoredMarkupCollapsing[i]);
      const indexPushed = /** @type {number} */ (ignoredMarkupCollapsing[i + 1]);
      // Entries removed before a placeholder move it down
      const index = buffer[indexPushed] === placeholder ? indexPushed : buffer.lastIndexOf(placeholder, indexPushed);
      if (index === -1) continue;
      const content = ignoredMarkupChunks[+placeholder.slice(indexStart, -3)] ?? '';
      trimIgnoreEdge(content, output.findNeighbors(index)[0], false);
      trimIgnoreEdge(content, output.findNeighbors(index + 1)[1], true);
    }
  }

  // `atEnd` is the side of the block, `neighbor` the entry on that side
  function trimIgnoreEdge(/** @type {string} */ content, /** @type {number} */ neighbor, /** @type {boolean} */ atEnd) {
    let text = buffer[neighbor];
    if (!text) return;
    // Text passing SVGO as a placeholder is trimmed where it’s kept
    const token = uidSVGRawText && text.startsWith('/*!' + uidSVGRawText) && text.endsWith('*/')
      ? +text.slice(3 + uidSVGRawText.length, -2)
      : -1;
    if (token !== -1) text = svgRawTexts[token];
    if (!text) return;
    const inner = edgeWhitespaceLength(content, atEnd);
    const outer = inner && edgeWhitespaceLength(text, !atEnd);
    if (!outer) return;
    if (options.preserveLineBreaks &&
        RE_LINE_BREAK.test(atEnd ? text.slice(0, outer) : text.slice(-outer)) &&
        !RE_LINE_BREAK.test(atEnd ? content.slice(-inner) : content.slice(0, inner))) return;
    const trimmed = atEnd ? text.slice(outer) : text.slice(0, -outer);
    if (token !== -1) svgRawTexts[token] = trimmed;
    else output.set(neighbor, trimmed);
  }

  function lastStartTagIndex() {
    return output.skipRun(output.runStartless, buffer.length - 1);
  }

  // Browsers ignore a `head` with anything but comments before it,
  // so where that has been removed, another one takes its place
  function keepHeadIgnored() {
    if (!headBlockerRemoved || !headAhead) return;
    const written = buffer.join('');
    if (RE_HEAD_AHEAD.test(toSource?.(written) ?? written)) output.push('<head>', true);
    // A custom fragment may render to nothing, or open an `svg`, which a `head` would close
    else if (patternFragments && RE_HEAD_AHEAD.test(toSource?.(written.replace(patternFragments, '')) ?? '')) output.push('</body>', true);
    // Something is there now that keeps any other `head` from being read
    headAhead = false;
  }

  // Once it is settled which tags before it go
  function keepHeadWithinIgnored() {
    if (!isHeadWithin) return;
    isHeadWithin = false;
    keepHeadIgnored();
  }

  function startOverForFrameset() {
    if (!options.holdsFrameset) throw framesetFound;
  }

  function removeStartTag(/** @type {boolean} */ capture = false) {
    const index = lastStartTagIndex();
    const text = capture ? buffer.slice(index).join('') : undefined;
    if (!headBlockerRemoved && !/^<html\b/i.test(buffer[index] ?? '')) headBlockerRemoved = true;
    output.truncate(index);
    return text;
  }

  // Write the last start tag as self-closing, where it is the last thing written and holds no
  // custom fragment, which may write anything; returns whether it did
  function closeLastStartTag() {
    const start = lastStartTagIndex();
    let last = buffer.length - 1;
    while (last > start && buffer[last] === '') {
      last--;
    }
    for (let i = start; i <= last; i++) {
      const entry = buffer[i] ?? '';
      if ((i > start && entry[0] === '<') || (uidAttr && entry.indexOf(uidAttr) !== -1)) {
        return false;
      }
    }
    const tagText = buffer[last] ?? '';
    if (!tagText.endsWith('>') || tagText.endsWith('/>')) {
      return false;
    }
    const tagOpen = tagText.slice(0, -1);
    // A slash right after an unquoted value would belong to the value
    output.set(last, tagOpen + (RE_UNQUOTED_VALUE_END.test(tagOpen) ? ' />' : '/>'));
    return true;
  }

  /** @param {string} lowerTag */
  function enterForeignScope(lowerTag) {
    if (lowerTag === 'svg' || lowerTag === 'math' ||
        (options.namespaceForeign && integrationPointsForeign[options.namespaceForeign].has(lowerTag))) {
      foreignScopes.push(lowerTag);
    }
  }

  // Leaves the scope the element opened, if any; returns whether a slash would close the element
  /** @param {string} lowerTag */
  function leaveForeignScope(lowerTag) {
    if (foreignScopes[foreignScopes.length - 1] === lowerTag) {
      foreignScopes.pop();
    }
    const scope = foreignScopes[foreignScopes.length - 1];
    return lowerTag === 'svg' || lowerTag === 'math' || scope === undefined || scope === 'svg' || scope === 'math';
  }

  // Browsers can close a formatting element with others left open inside it;
  // any other end tag that doesn’t match the top entry of a stack is stray
  function canCloseBelowTop(/** @type {string} */ tag, /** @type {string} */ lowerTag) {
    return formattingElements.has((lowerTag || tag).toLowerCase());
  }

  // With the element that fills it, if it is one, as what a `template` holds depends on that
  function markOpenElementFilled(/** @type {string} */ tag = '') {
    const { top } = openElements;
    if (!top) return;
    top.empty = false;
    if (top.tag === 'template' && tag && !metadataElements.has(tag)) top.holdsElement = true;
  }

  // Whether the element being parsed holds text rather than markup. The namespace decides
  // this, not the name alone: Only HTML elements do—an SVG or MathML `script` or `title`
  // holds markup like any foreign element
  function holdsRawText() {
    return rawTextElements.has(currentTag) && (textRaw || !options.insideForeignContent);
  }

  // Whether whitespace-only text between tags survives minification
  function keepsWhitespace() {
    return !options.collapseWhitespace || Boolean(options.conservativeCollapse) || Boolean(options.preserveLineBreaks);
  }

  // The two whitespace runs an omitted tag separated become one run, which collapses to the
  // single character it is due: a line break under `preserveLineBreaks`, a no-break space
  // where the run holds one, a space under `conservativeCollapse`
  function mergeWhitespaceRuns(/** @type {number} */ index) {
    const [before, after] = output.findNeighbors(index);
    if (before < 0 || after >= buffer.length) {
      return;
    }
    const prev = buffer[before] ?? '';
    const next = buffer[after] ?? '';
    if (!RE_WS_NBSP_END.test(prev) || !RE_WS_START.test(next)) {
      return;
    }
    // A line break the run already carries outranks the whitespace ahead of it; trimming
    // the other side takes ASCII whitespace only, so a no-break space stays as is
    if (options.preserveLineBreaks && /[\n\r]/.test((next.match(RE_WS_START) ?? [''])[0])) {
      output.set(before, trimWhitespaceEnd(prev));
    } else {
      output.set(after, next.replace(RE_WS_START, ''));
    }
  }

  // `insideNoTrim` stands in for the stack once the end tag that omits this one has left it
  function removeEndTag(/** @type {boolean} */ insideNoTrim = false) {
    let index = buffer.length - 1;
    while (index > 0 && !RE_END_TAG.test(buffer[index] ?? '')) {
      index--;
    }
    const text = buffer[index] ?? '';
    if (topLevelElements.has(optionalEndTag)) headBlockerRemoved = true;
    // Text that follows the end tag is kept as is, so drop the tag alone. Whitespace kept
    // verbatim—in `pre`, in `textarea`, or wherever `canTrimWhitespace` says so—counts as
    // kept text too, no matter how whitespace is collapsed elsewhere.
    const noTrim = insideNoTrim || stackNoTrimWhitespace.length > 0;
    if (index < buffer.length - 1 && (keepsWhitespace() || noTrim) && RE_END_TAG.test(text)) {
      output.remove(index);
      // Collapsed whitespace can merge, kept whitespace can leave a line of only whitespace
      if (!noTrim) {
        if (options.collapseWhitespace) {
          mergeWhitespaceRuns(index);
        } else {
          removeWhitespaceLine(index);
        }
      }
      return text;
    }
    output.truncate(index);
    return text;
  }

  // Look for trailing whitespace, bypassing inline tags
  function trimTrailingWhitespace(/** @type {number} */ index, /** @type {string} */ nextTag) {
    // Nothing to the left of the text is in play here, so only its trailing run can
    // change—unless preserved line breaks bring the leading run into play, too
    const trailingOnly = !options.preserveLineBreaks;
    const indexStart = index;
    const keepsTrailing = (inlineSets.withinEnd.has(nextTag) || inlineElementsToKeepWhitespace.has(nextTag)) && !stackNoCollapseWhitespace.length;
    let prevTag = '';
    let prevTagLower = '';
    for (; index > output.noTrimEndIndex && canTrimWhitespace(prevTagLower, prevTag, emptyAttrs); index--) {
      if (index === output.trimSettledIndex) {
        output.trimSettledIndex = indexStart;
        return;
      }
      if (keepsTrailing && index === output.trimKeptIndex) {
        output.trimKeptIndex = indexStart;
        return;
      }
      // Pending whitespace waits for what follows the elements that don’t render
      if (index === output.transparentGapIndex) {
        return;
      }
      const str = buffer[index] ?? '';
      if (!str) {
        // Up to an entry the checks above stop at
        const indexTo = output.skipRun(output.runEmpty, index);
        if (indexTo < index - 1 && !(output.trimSettledIndex > indexTo && output.trimSettledIndex < index) && !(output.trimKeptIndex > indexTo && output.trimKeptIndex < index) && !(output.transparentGapIndex > indexTo && output.transparentGapIndex < index)) {
          index = indexTo + 1;
        }
        continue;
      }
      const endTagName = matchPlainEndTag(str);
      if (endTagName !== null) {
        prevTag = endTagName;
        prevTagLower = prevTag.toLowerCase();
        continue;
      }
      // A tag ends the search, and so does text that survives collapsing. Text with no
      // trailing run comes back from the call unchanged, so it can end the search on
      // the spot, and so can every later search that gets as far as this one began
      if (str.charCodeAt(str.length - 1) === 62 /* > */ || (trailingOnly && !endsWithWhitespace(str))) {
        output.trimSettledIndex = indexStart;
        break;
      }
      output.set(index, collapseWhitespaceSmart(str, '', nextTag, emptyAttrs, emptyAttrs, options, inlineSets, !stackNoCollapseWhitespace.length && index > output.noCollapseEndIndex));
      if (buffer[index]) {
        if (!stackNoCollapseWhitespace.length && !endsWithWhitespace(buffer[index] ?? '')) output.trimSettledIndex = indexStart;
        else if (keepsTrailing) output.trimKeptIndex = indexStart;
        // What trimming leaves as is, no later tag changes
        else if (collapseWhitespace(buffer[index] ?? '', options, false, true) === buffer[index]) output.trimSettledIndex = indexStart;
        break;
      }
    }
    // Nothing but end tags and empty entries, so later searches can end here, too
    if (index <= output.noTrimEndIndex && indexStart > index) output.trimSettledIndex = indexStart;
  }

  // Look for trailing whitespace in earlier text that a following comment, or an empty element
  // removed since, kept from being trimmed
  function squashTrailingWhitespace(/** @type {string} */ nextTag) {
    // Fast path: With no transparent gap pending, a start tag or text without trailing
    // whitespace last in the buffer ends the walk below on that entry. That leaves text
    // alone as well where `preserveLineBreaks` has the walk collapse it again, as the
    // text’s own pass collapsed it already.
    if (output.transparentGapIndex === -1) {
      const last = buffer[buffer.length - 1] ?? '';
      if (last) {
        if (last.charCodeAt(0) !== 60 /* < */) {
          if (!endsWithWhitespace(last)) {
            return;
          }
        } else {
          const second = last.charCodeAt(1);
          if (second !== 47 /* / */ && second !== 33 /* ! */ && last.charCodeAt(last.length - 1) === 62 /* > */) {
            return;
          }
        }
      }
    }
    if (output.transparentGapIndex !== -1 && !transparentDepth && !inlineElementsTransparentAfter.has(nextTag) && !inlineElementsTransparent.has(nextTag)) {
      settleTransparentGap(collapseWhitespaceSmart(' ', '', nextTag, emptyAttrs, emptyAttrs, options, inlineSets) !== '');
    }
    // Step back over every trailing comment and empty entry, not just one—a single step
    // stops the search at the comment itself, leaving whitespace behind that a second
    // minification run then removes
    const charsIndex = output.skipRun(output.runQuiet, buffer.length - 1);
    // Right before an element that doesn’t render, the text’s own pass has
    // weighed both sides already, and pending whitespace waits for what follows
    if ((charsIndex === buffer.length - 1 || charsIndex === output.transparentGapIndex) && inlineElementsTransparent.has(nextTag)) {
      return;
    }
    if (holdTransparentGap(charsIndex, nextTag)) {
      return;
    }
    trimTrailingWhitespace(charsIndex, nextTag);
  }

  // Whitespace weighed against a comment or an element removed since waits for what follows
  // the element that doesn’t render, too; returns whether it does
  function holdTransparentGap(/** @type {number} */ index, /** @type {string} */ nextTag) {
    if (output.transparentGapIndex !== -1 || transparentDepth || !inlineElementsTransparent.has(nextTag)) {
      return false;
    }
    index = output.skipRun(output.runEmpty, index);
    if (!endsWithWhitespace(buffer[index] ?? '')) {
      return false;
    }
    output.transparentGapIndex = index;
    return true;
  }

  // Whether text starts with whitespace, which the tab padding a custom fragment’s placeholder
  // isn’t, unlike whitespace the fragment itself starts with
  function startsWithWhitespace(/** @type {string} */ text) {
    if (uidAttr && text.startsWith('\t' + uidAttr)) {
      const match = uidAttrLeadingPattern?.exec(text);
      return Boolean(match && ignoredCustomMarkupChunks[+(match[1] ?? 0)]?.[1]);
    }
    return RE_LEADING_WHITESPACE.test(text);
  }

  // Whether text ends with whitespace, likewise
  function endsWithTextWhitespace(/** @type {string} */ text) {
    if (uidAttr && text.endsWith(uidAttr + '\t')) {
      const match = uidAttrTrailingPattern?.exec(text);
      return Boolean(match && ignoredCustomMarkupChunks[+(match[1] ?? 0)]?.[2]);
    }
    return endsWithWhitespace(text);
  }

  // Keep or trim the whitespace pending before or between elements that don’t render
  function settleTransparentGap(/** @type {boolean} */ keep) {
    if (!keep) {
      output.set(output.transparentGapIndex, collapseWhitespace(buffer[output.transparentGapIndex] ?? '', options, false, true));
    }
    output.transparentGapIndex = -1;
  }

  // The index of the start tag whose attributes, which follow it as entries
  // of their own, end at `index`, or -1 for text
  function findAttributesStartTag(/** @type {number} */ index) {
    if ((buffer[index] ?? '').charCodeAt((buffer[index] ?? '').length - 1) !== 62 /* > */) return -1;
    for (let tagIndex = index - 1; tagIndex >= 0; tagIndex--) {
      const str = buffer[tagIndex] ?? '';
      if (str.charCodeAt(0) === 60 /* < */) {
        return RE_START_TAG.test(str) && str.charCodeAt(str.length - 1) !== 62 /* > */ ? tagIndex : -1;
      }
      if (!str || str.charCodeAt(str.length - 1) === 62 /* > */) return -1;
    }
    return -1;
  }

  // Whether what comes before the elements that don’t render at the end of `buffer`
  // would run into what follows them; without `skipAttributes`, the scan stops at
  // a start tag’s attributes and says yes, as stepping over them on every
  // call makes the scan quadratic over long runs
  function precedesTransparentRun(/** @type {boolean} */ skipAttributes = false) {
    transparentRunResult = scanTransparentRun(skipAttributes);
    output.transparentRunIndex = buffer.length - 1;
    transparentRunSkips = skipAttributes;
    return transparentRunResult;
  }

  function scanTransparentRun(/** @type {boolean} */ skipAttributes) {
    for (let index = buffer.length - 1; index >= 0; index--) {
      if (index === output.transparentRunIndex && skipAttributes === transparentRunSkips) return transparentRunResult;
      let str = buffer[index] ?? '';
      if (!str) continue;
      if (str.charCodeAt(0) !== 60 /* < */) {
        const tagIndex = skipAttributes ? findAttributesStartTag(index) : -1;
        if (tagIndex === -1) {
          return !endsWithWhitespace(str);
        }
        index = tagIndex;
        str = buffer[index] ?? '';
      }
      // Comments don’t render, whereas what an `htmlmin:ignore` block
      // or a processing instruction stands for may
      if (str.charCodeAt(1) === 33 /* ! */ || str.charCodeAt(1) === 63 /* ? */) {
        if (str.charCodeAt(1) === 63 || (uidIgnore && str.indexOf(uidIgnore) !== -1)) return true;
        continue;
      }
      const endTagName = matchPlainEndTag(str);
      const tag = (endTagName === null ? (RE_START_TAG_NAME.exec(str)?.[1] ?? '') : '/' + endTagName).toLowerCase();
      if (!inlineElementsTransparentAfter.has(tag)) {
        return collapseWhitespaceSmart(' ', tag, '', emptyAttrs, emptyAttrs, options, inlineSets) !== '';
      }
      // Skip what an element that doesn’t render holds
      if (endTagName !== null) {
        const startTag = '<' + endTagName.toLowerCase();
        // Only the start of each entry is compared, as what such an element holds can be large
        while (index > 0 && (buffer[index - 1] ?? '').slice(0, startTag.length).toLowerCase() !== startTag) {
          index--;
        }
        index--;
      }
    }
    // What precedes partial markup may run into it, too
    return keepsEdges;
  }

  // Per-text-node context for `charsCollapse`/`charsFinalize`, set by the `chars`
  // handler before either phase runs; shared variables (rather than parameters)
  // let both phases live at this scope—`charsCollapse` reassigns `textPrevTag`
  // and `charsFinalize` must see that change. Defining the phases inside the
  // `chars` handler instead would allocate two closures per text node.
  /** @type {string} */
  let textPrevTag = '';
  /** @type {string} */
  let textNextTag = '';
  /** @type {HTMLAttribute[]} */
  let textPrevAttrs = emptyAttrs;
  /** @type {HTMLAttribute[]} */
  let textNextAttrs = emptyAttrs;
  // Whether the text is in foreign content, and if so, whether it was read as HTML reads it
  // and so is to be escaped again
  let textForeign = false;
  let textForeignDecoded = false;
  // Whether the parser read the text as raw text, as in HTML elements within SVG `desc` elements
  let textRaw = false;
  // Whether decoding the text would write template syntax, so that it stays as written, or is
  // only decoded around that (and escaped)
  let textKeepsDelimiters = false;
  // Whether the text loses its trailing whitespace to the tag after it (see `textTrimmedEndIndex`)
  let textTrimmedEnd = false;

  // Escape decoded text
  function escapeText(/** @type {string} */ text) {
    // Escape every `&` that starts a character reference, legacy-named (without `;`) or not
    // https://mathiasbynens.be/notes/ambiguous-ampersands
    if (text.indexOf('&') !== -1) {
      text = text.replace(RE_LEGACY_ENTITIES, '&amp;$1');
    }
    if (text.indexOf('<') !== -1) {
      // Escapable raw text ends at its own end tag alone, so only that one needs escaping;
      // in foreign content the same element holds markup, where every `<` does
      const escapeLt = (textForeign ? undefined : RE_ESCAPE_LT_RAW_TEXT[currentTag]) ?? RE_ESCAPE_LT;
      text = text.replace(escapeLt, '&lt;');
      // Placeholders aren’t text
      if (uidIgnore) text = text.replaceAll('&lt;!--' + uidIgnore, '<!--' + uidIgnore);
    }
    if (text.indexOf('\r') !== -1) {
      text = text.replace(RE_CR, '&#13;');
    }
    return text;
  }

  // Whitespace collapsing phase (sync)
  function charsCollapse(/** @type {string} */ text) {
    const textIn = text;
    textEndsPreLine = false;
    // Trim a single trailing newline inside `pre`, often a template engine artifact (several are
    // likely intentional formatting); in `textarea`, it is part of the value
    if (options.collapseWhitespace && stackNoTrimWhitespace.length) {
      const topTag = stackNoTrimWhitespace.top?.tag;
      if (preDepth > 0 && topTag?.toLowerCase() !== 'textarea') {
        // Treat CRLF (`\r\n`), CR (`\r`), and LF (`\n`) as single line-ending units
        if (textNextTag && textNextTag === '/' + topTag && /[^\r\n](?:\r\n|\r|\n)[ \t]*$/.test(text)) {
          if (topTag?.toLowerCase() === 'pre') {
            text = text.replace(RE_LINE_BREAK_BLANKS_END, '');
          } else {
            textEndsPreLine = true;
          }
        }
      }
    }
    if (options.collapseWhitespace) {
      if (!stackNoTrimWhitespace.length) {
        // When the prev item is a UID placeholder, compute its effective tag name for whitespace
        // decisions; this is only used in `collapseWhitespaceSmart`—`textPrevTag` itself is not
        // modified, to avoid side effects on the `inlineTextSet` branch below
        let effectivePrevTag = textPrevTag;
        const followsComment = textPrevTag === 'comment';
        if (followsComment) {
          const prevComment = buffer[buffer.length - 1] ?? '';
          if (!uidIgnore || prevComment.indexOf(uidIgnore) === -1) {
            if (!prevComment) {
              textPrevTag = charsPrevTag;
              effectivePrevTag = textPrevTag;
            }
            // Past comments removed before, and leaving pending whitespace where it is
            const charsIndex = output.skipRun(output.runEmpty, buffer.length - 2);
            if (charsIndex >= 0 && charsIndex !== output.transparentGapIndex && (!prevComment || (!options.conservativeCollapse && RE_COMMENT_START.test(prevComment) && / $/.test(currentChars)))) {
              const chars = buffer[charsIndex] ?? '';
              let end = trimWhitespaceEnd(chars).length;
              // One no-break space or the like shows how to judge what follows it; moving all would
              // have them move (and be read) again past each comment
              if (end && isWhitespaceCode(chars.charCodeAt(end - 1))) end--;
              if (end < chars.length) {
                text = chars.slice(end) + text;
                // It moved, and is judged again as part of this text; what is left before it
                // doesn’t end in whitespace anymore
                currentChars = currentChars.trimEnd();
                output.set(charsIndex, chars.slice(0, end));
              }
            }
          } else if (uidIgnorePlaceholderPattern && textNextTag !== 'comment') {
            // UID placeholder followed by a real element—derive the effective `prevTag` from the
            // placeholder’s last HTML tag so `collapseWhitespaceSmart` can make the right call;
            // `commentFinalize` handles a `textNextTag` of `comment` (another UID placeholder)
            const content = getIgnoredMarkup(prevComment);
            const group = content && findLastHtmlTag(content);
            if (group) {
              const isClose = group.charAt(0) === '/';
              const tagName = resolveName(isClose ? group.slice(1) : group);
              effectivePrevTag = isClose ? '/' + tagName : tagName;
            }
          }
        }
        if (textPrevTag) {
          if (textPrevTag === '/nobr' || textPrevTag === 'wbr') {
            if (/^\s/.test(text)) {
              let tagIndex = buffer.length - 1;
              while (tagIndex > 0 && (namesAsWritten ? (buffer[tagIndex] ?? '').toLowerCase() : buffer[tagIndex] ?? '').lastIndexOf('<' + textPrevTag) !== 0) {
                tagIndex--;
              }
              trimTrailingWhitespace(tagIndex - 1, 'br');
            }
          } else if (inlineSets.withinEither.has(textPrevTag)) {
            text = collapseWhitespace(text, options, RE_ENDS_COLLAPSIBLE.test(currentChars) && startsWithWhitespace(text), false, false, stackNoCollapseWhitespace.length > 0);
          }
        }
        if (textPrevTag || textNextTag) {
          // Beyond an edge of partial markup, anything may render, as for a processing instruction
          const smartPrevTag = keepsEdges && effectivePrevTag === '' ? processingInstructionTag : effectivePrevTag;
          const smartNextTag = keepsEdges && textNextTag === '' ? processingInstructionTag : textNextTag;
          let collapsed = collapseWhitespaceSmart(text, smartPrevTag, smartNextTag, textPrevAttrs, textNextAttrs, options, inlineSets, !stackNoCollapseWhitespace.length);
          if (!transparentDepth && inlineElementsTransparentAfter.has(textPrevTag)) {
            // Between elements that don’t render, whitespace stays pending when it may
            // separate text, and one space does
            if (!collapsed && text && inlineElementsTransparent.has(textNextTag)) {
              if (output.transparentGapIndex === -1 && precedesTransparentRun()) {
                transparentGapPending = true;
                text = ' ';
              } else {
                text = '';
              }
            } else {
              // Text that follows decides, while a tag that follows does so in
              // `squashTrailingWhitespace`
              if (startsWithWhitespace(collapsed)) {
                if (output.transparentGapIndex !== -1) settleTransparentGap(false);
                // Where nothing before the elements renders a space, the text’s own goes, too
                if (!options.conservativeCollapse && !precedesTransparentRun(true)) {
                  collapsed = collapseWhitespace(collapsed, options, true, false);
                }
              } else if (output.transparentGapIndex !== -1 && collapsed) {
                settleTransparentGap(true);
              }
              text = collapsed;
            }
          } else {
            text = collapsed;
            // Neither does a comment or an element removed, so text after one decides on
            // pending whitespace
            if (output.transparentGapIndex !== -1 && !transparentDepth && text) {
              settleTransparentGap(!startsWithWhitespace(text));
            }
            // Whitespace before an element that doesn’t render waits for what follows it, too
            if (!transparentDepth && inlineElementsTransparent.has(textNextTag) && endsWithWhitespace(text)) {
              transparentGapPending = true;
            }
          }
        } else {
          // Raw text has no tag on either side, unlike an edge of partial markup
          text = collapseWhitespace(text, options, !keepsEdges || textPrevTag !== '', !keepsEdges || textNextTag !== '');
        }
        if (!text && RE_TRAILING_WHITESPACE.test(currentChars) && textPrevTag && textPrevTag.charAt(0) === '/' && !holdTransparentGap(buffer.length - 1, textNextTag)) {
          trimTrailingWhitespace(buffer.length - 1, textNextTag);
        }
      }
      // Whitespace that may not be trimmed stays verbatim, as in `pre`
      if (!stackNoCollapseWhitespace.length && !stackNoTrimWhitespace.length && textNextTag !== 'html' && !(textPrevTag && textNextTag)) {
        text = collapseWhitespace(text, options, false, false, true);
      }
      if (options.collapseNoBreakSpaces && !stackNoCollapseWhitespace.length && !holdsRawText()) {
        text = collapseNoBreakSpaces(text, options);
      }
    }
    // Without it, browsers would reopen the formatting element inside the block, not around it
    if (!text && formattingPending.size && pBlockElements.has(textNextTag) && isAllWhitespace(textIn) && !options.insideForeignContent) {
      text = collapseWhitespace(textIn, options, false, false, true);
      output.noTrimEndIndex = buffer.length;
    }
    // Whitespace-only text loses its whitespace to the next tag if text in its place keeps it
    textTrimmedEnd = Boolean(options.removeEmptyElements && options.collapseWhitespace) && endsWithTextWhitespace(textIn) && !endsWithWhitespace(text) &&
      (text !== '' || (!stackNoTrimWhitespace.length && !endsWithWhitespace(currentChars) && Boolean(textNextTag) && textNextTag.charAt(0) !== '/' && collapseWhitespaceSmart(textIn, textPrevTag, 'comment', textPrevAttrs, emptyAttrs, options, inlineSets) !== ''));
    return text;
  }

  // Finalization phase (sync): Optional tag handling, entity re-encoding, buffer push
  function charsFinalize(/** @type {string} */ text) {
    if (options.removeOptionalTags && text) {
      // UID-attr tokens are padded with `\t`, which would falsely look like leading whitespace;
      // resolve single-token text to its actual content for the space/comment checks below
      let effectiveText = text;
      if (uidAttrLeadingPattern && uidAttr && text.includes(uidAttr)) {
        const uidMatch = uidAttrLeadingPattern.exec(text);
        if (uidMatch) {
          const idx = +(uidMatch[1] ?? 0);
          const chunks = idx < ignoredCustomMarkupChunks.length ? ignoredCustomMarkupChunks[idx] : null;
          if (chunks != null) {
            effectiveText = chunks[0] ?? '';
          }
        }
      }
      // `<html>` may be omitted if first thing inside is not a comment
      // `<body>` may be omitted if first thing inside is not space, comment, `<meta>`, `<link>`,
      //   `<script>`, `<style>`, or `<template>`
      if (optionalStartTag === 'html' || (optionalStartTag === 'body' && !/^\s/.test(effectiveText))) {
        removeStartTag();
      }
      optionalStartTag = '';
      // `</html>` or `</body>` may be omitted if not followed by comment
      // `</head>`, `</colgroup>`, or `</caption>` may be omitted if not followed by space or
      //   comment
      if (optionalEndTagEmitted && (compactElements.has(optionalEndTag) || (looseElements.has(optionalEndTag) && !/^\s/.test(effectiveText)))) {
        removeEndTag();
        // The tag is gone from the buffer, so nothing is left to omit later
        optionalEndTag = '';
        optionalEndTagEmitted = false;
      }
      // Whitespace-only text doesn’t prevent omission of the pending end tag: It’s either
      // collapsed away, or kept in place while the tag alone is dropped—except for
      // `</head>`, `</colgroup>`, and `</caption>`, which may not be followed by space.
      // Only ASCII whitespace counts, as no-break space and friends are content
      // https://html.spec.whatwg.org/multipage/syntax.html#optional-tags
      if (!RE_WS_ONLY.test(text) || (keepsWhitespace() && looseElements.has(optionalEndTag))) {
        optionalEndTag = '';
        optionalEndTagEmitted = false;
      }
    }
    keepHeadWithinIgnored();
    if (uidAttr && stackNoCollapseWhitespace.length && text.includes(uidAttr)) markVerbatimFragments(text);
    charsPrevTag = isAllWhitespace(text) ? textPrevTag : 'comment';
    const rawText = Boolean(text) && holdsRawText();
    if (checksExtended && uidAttr && !rawText && text.includes(uidAttr)) {
      for (const uidMatch of text.matchAll(/** @type {RegExp} */ (uidPattern))) customMarkupInText.add(+(uidMatch[2] ?? 0));
    }
    if (text) {
      textVerbatim = rawText || stackNoTrimWhitespace.length > 0;
    }
    if (textKeepsDelimiters && svgDepth > 0) svgKeepsDelimiters = true;
    if (text && !textKeepsDelimiters && options.insideSVG && options.minifySVG) {
      // SVGO reads XML, so text is escaped for it, while raw text, which SVGO would escape or put
      // in a CDATA section (as in `foreignObject`), passes SVGO as a placeholder—as does HTML text
      // with whitespace at an end, which SVGO trims (`trim()`, so no-break spaces, too)
      // outside SVG text elements
      if (!rawText) {
        text = escapeXML(text);
        if (!options.insideForeignContent && /^\s|\s$/.test(text)) {
          text = hideFromSVGO(text);
        }
      } else {
        // Outside of `foreignObject`, SVGO merges HTML style sheets with those of the SVG
        if (options.insideForeignContent) svgKeepsTypes = true;
        text = hideFromSVGO(text);
      }
    } else if (text && !textKeepsDelimiters && (textForeign ? textForeignDecoded : options.decodeEntities && !rawText)) {
      text = escapeText(text);
    } else if (text && textForeign && text.lastIndexOf('<![CDATA[') > text.lastIndexOf(']]>')) {
      // A CDATA section left open at the end of the input closes before the
      // end tags written after it
      text += ']]>';
    }
    // What was between this text and the one before may be gone (looking back from whitespace,
    // which moves from text to text, could take quadratic time)
    if (text && !rawText && (options.delimiters.endsInSpace || !isAllWhitespace(text))) {
      const before = output.getTextBefore(options.delimiters.reach + 1);
      if (before) text = escapeJunction(before, text, options.delimiters);
    }
    // What merging checks for (like strict mode) is read from the text as written
    if (output.mergeRecord && textForeign && (textForeignDecoded && !textKeepsDelimiters ? RE_ESCAPED_CODE_UNCLEAR : RE_WRITTEN_CODE_UNCLEAR).test(text)) {
      output.mergeRecord.key = null;
    }
    if (uidPattern && options.collapseWhitespace && stackNoTrimWhitespace.length) {
      text = text.replace(/** @type {RegExp} */ (uidPattern), function (/** @type {string} */ match, /** @type {string} */ prefix, /** @type {string} */ index, /** @type {string} */ suffix, /** @type {number} */ offset, /** @type {string} */ string) {
        const chunks = ignoredCustomMarkupChunks[+index];
        if (!chunks) return match;
        const [whole, leading, trailing] = chunks;
        return restorePrefix(prefix, leading) +
          delimitFragment(+index, whole.slice(leading.length, whole.length - trailing.length)) +
          restoreSuffix(suffix, trailing, string, offset + match.length);
      });
    }
    currentChars = appendChars(currentChars, String(text));
    if (text) {
      hasChars = true;
      markOpenElementFilled();
    }
    const followsRemoval = output.removed && Boolean(text) && !options.collapseWhitespace && !stackNoTrimWhitespace.length;
    if (transparentGapPending) {
      transparentGapPending = false;
      if (text) output.transparentGapIndex = buffer.length;
    }
    output.push(text, false);
    output.textTrimmedEndIndex = textTrimmedEnd ? buffer.length - 1 : -1;
    if (textEndsPreLine && text) output.preLineEndIndex = buffer.length - 1;
    if (followsRemoval) {
      removeWhitespaceLine(buffer.length - 1);
    }
  }

  // What an `htmlmin:ignore` placeholder comment stands for, `undefined` for any other text
  function getIgnoredMarkup(/** @type {string} */ comment) {
    const match = uidIgnorePlaceholderPattern?.exec(comment);
    return match ? ignoredMarkupChunks[+(match[1] ?? '')] : undefined;
  }

  // Whether `htmlmin:ignore` content starts with a comment, which renders nothing, or with the
  // tag of an element that isn’t inline, so that whitespace next to it doesn’t matter
  function startsWithoutInline(/** @type {string} */ content) {
    const tag = (RE_FIRST_HTML_TAG.exec(content) ?? RE_CLOSING_TAG_START.exec(content))?.[1];
    return tag === undefined ? RE_HTML_COMMENT_START.test(content) : !inlineElements.has(resolveName(tag));
  }

  // Collapse whitespace between the `htmlmin:ignore` block before it, if any, and the one to follow
  function collapseBetweenIgnored(/** @type {string} */ content) {
    if (stackNoTrimWhitespace.length || stackNoCollapseWhitespace.length) return;
    const index = buffer.length - 1;
    const text = buffer[index] ?? '';
    if (!RE_WHITESPACE_ONLY.test(text)) return;
    const contentPrev = getIgnoredMarkup(buffer[index - 1] ?? '');
    if (contentPrev === undefined || !startsWithoutInline(contentPrev) || !startsWithoutInline(content)) return;

    let textCollapsed = '';
    if (text.includes('\xA0')) {
      // No-break spaces are content, so every one of them survives in place;
      // the ASCII whitespace around them collapses as it would anywhere else
      textCollapsed = collapseWhitespace(text, options, true, true, true);
    } else if (options.preserveLineBreaks && RE_LINE_BREAK.test(text)) {
      textCollapsed = '\n';
    } else if (options.conservativeCollapse) {
      textCollapsed = ' ';
    }
    output.set(index, textCollapsed);
  }

  // Comment finalization (sync): Optional tags, `htmlmin:ignore` whitespace, buffer push
  function commentFinalize(/** @type {string} */ comment) {
    const ignored = getIgnoredMarkup(comment);
    if (ignored) {
      holdsIgnored = true;
      markOpenElementFilled();
    }

    // The markers of an `htmlmin:ignore` block go, so a `<` kept as text would join what it holds
    if (output.openLtIndex !== -1 && ignored !== undefined && RE_JOINS_LT.test(ignored)) {
      const index = output.skipRun(output.runEmpty, buffer.length - 1);
      const text = buffer[index] ?? '';
      if (text.endsWith('<')) output.set(index, text.slice(0, -1) + '&lt;');
    }

    if (options.removeOptionalTags && comment) {
      // UID placeholders represent real HTML content, not true HTML comments;
      // if there’s a pending optional end tag and the ignored content isn’t itself
      // a comment (which per the HTML spec prevents omission), resolve it now,
      // before the UID is pushed to the buffer
      if (ignored !== undefined && optionalEndTag && optionalEndTagEmitted && !RE_HTML_COMMENT_START.test(ignored)) {
        const firstTag = ignored.match(/^\s*<([a-zA-Z][^\s/>]*)/)?.[1];
        if (canRemovePrecedingTag(optionalEndTag, firstTag ? resolveName(firstTag) : '')) {
          removeEndTag();
        }
      }
      // Comments (real or placeholder) always suppress optional start tag omissions
      optionalStartTag = '';
      optionalEndTag = '';
      optionalEndTagEmitted = false;
    }
    keepHeadWithinIgnored();

    if (ignored !== undefined) {
      // Whitespace between an element that doesn’t render and an `htmlmin:ignore` block
      // that starts with one depends on what lies before both
      if (options.collapseWhitespace && !transparentDepth && !stackNoTrimWhitespace.length && buffer.length >= 2) {
        const index = buffer.length - 1;
        const firstTag = RE_WS_ONLY.test(buffer[index] ?? '') ? RE_FIRST_HTML_TAG.exec(ignored)?.[1] : undefined;
        if (firstTag && inlineElementsTransparent.has(resolveName(firstTag)) && inlineElementsTransparentAfter.has(charsPrevTag)) {
          // Emptied first, as `precedesTransparentRun` stops at text
          output.set(index, '');
          if (output.transparentGapIndex === index) output.transparentGapIndex = -1;
          output.set(index, options.conservativeCollapse || precedesTransparentRun(true) ? ' ' : '');
        }
      }
      // What an `htmlmin:ignore` block holds is unknown, so whitespace pending before it stays
      if (output.transparentGapIndex !== -1 && !transparentDepth) {
        settleTransparentGap(true);
      }

      if (options.collapseWhitespace) {
        collapseBetweenIgnored(ignored);
        if (!stackNoTrimWhitespace.length && !stackNoCollapseWhitespace.length) {
          ignoredMarkupCollapsing.push(comment, buffer.length);
        }
      }
    }

    output.push(comment, false);
  }

  // Inline scripts minified as the parse reaches them run one at a time; dispatching them all up
  // front lets the minifier overlap the work. Bodies are matched by exact content, so one the parse
  // asks for in another form misses and takes the original path.
  /** @type {Map<string, Promise<string>> | null} */
  let jsPrewarmed = null;
  if (options.parallelJS && options.minifyJS !== identity && !options.processScripts?.length) {
    const bodies = extractScriptBodies(value);
    if (bodies.length > 1) {
      jsPrewarmed = new Map();
      // `collapseWhitespace` reaches script bodies through the whole-document pass above,
      // so the parse sees them trimmed; other whitespace modes leave them as they are
      const trims = Boolean(options.collapseWhitespace) &&
        !options.conservativeCollapse && !options.preserveLineBreaks;
      for (const { code, isModule } of bodies) {
        const body = replaceNUL(trims ? code.trim() : code);
        const key = (isModule ? 'm|' : '|') + body;
        if (jsPrewarmed.has(key)) {
          continue;
        }
        const pending = Promise.resolve(options.minifyJS(body, false, isModule));
        // The awaiting consumer reports the failure; a body the parse never asks for
        // would not have been minified at all, so its failure is not ours to raise
        pending.catch(() => {});
        jsPrewarmed.set(key, pending);
      }
    }
  }

  // Writes out a start tag for the `start` handler—right away, or once attribute values
  // that need asynchronous work (lazy module imports, minified URLs) resolve
  /**
   * @param {Array<{name: string, value: string | undefined, attr: HTMLAttribute, keepsDelimiters?: boolean} | undefined>} normalizedAttrs
   * @param {string} tag
   * @param {boolean} unary
   * @param {boolean} autoGenerated
   * @param {boolean | undefined} fragmentJoinsTag
   * @param {string | boolean | undefined} hasUnarySlash
   * @param {boolean | undefined} optional
   * @param {ProcessedOptions | null} restoreOptions - Context a unary tag pushed, or null
   * @param {ProcessedOptions} optionsTag - Context the element’s own attributes are in
   */
  function emitStartTag(normalizedAttrs, tag, unary, autoGenerated, fragmentJoinsTag, hasUnarySlash, optional, restoreOptions, optionsTag) {
    if (svgDepth > 0 && normalizedAttrs.some(attr => attr?.keepsDelimiters)) svgKeepsDelimiters = true;
    const recordIDs = output.mergeRecord?.hasIDs && output.mergeRecord.start === buffer.length - 1 ? output.mergeRecord : null;
    const tagHead = recordIDs ? buffer[buffer.length - 1] ?? '' : '';
    // Find the last kept attribute, then emit in order, with no intermediate array
    let lastKeptIndex = -1;
    for (let i = normalizedAttrs.length - 1; i >= 0; i--) {
      if (normalizedAttrs[i]) {
        lastKeptIndex = i;
        break;
      }
    }
    // Without `maxLineLength`, a start tag is one buffer entry rather than one per attribute,
    // which keeps the buffer and the final join small (lines only break between entries);
    // the loop is written out per case, as a check per attribute measurably slows it down
    let tagText = '';
    if (lastKeptIndex !== -1) {
      if (!bufferTags) {
        tagText = fragmentJoinsTag ? '' : ' ';
        for (let i = 0; i <= lastKeptIndex; i++) {
          const normalizedAttr = normalizedAttrs[i];
          if (normalizedAttr) {
            if (uidAttr) prepareAttrFragments(tag, normalizedAttr, optionsTag);
            tagText += buildAttr(normalizedAttr, tag, hasUnarySlash, optionsTag, i === lastKeptIndex, uidAttr, markers, toSource);
          }
        }
      } else {
        if (!fragmentJoinsTag) {
          output.push(' ', true);
        }
        for (let i = 0; i <= lastKeptIndex; i++) {
          const normalizedAttr = normalizedAttrs[i];
          if (normalizedAttr) {
            if (uidAttr) prepareAttrFragments(tag, normalizedAttr, optionsTag);
            const builtAttr = buildAttr(normalizedAttr, tag, hasUnarySlash, optionsTag, i === lastKeptIndex, uidAttr, markers, toSource);
            // One entry with the tag name, so that no line break can come between them
            if (i === 0 && fragmentJoinsTag) {
              output.set(buffer.length - 1, (buffer[buffer.length - 1] ?? '') + builtAttr);
            } else {
              output.push(builtAttr, true);
            }
          }
        }
      }
    } else if (optional && optionalStartTags.has(tag) && !options.insideForeignContent) {
      // Start tag must never be omitted if it has any attributes
      optionalStartTag = tag;
    }

    output.set(buffer.length - 1, closeTag((buffer[buffer.length - 1] ?? '') + tagText + (hasUnarySlash ? '/' : ''), options.holdsTemplateCode));
    if (recordIDs) {
      recordIDs.startTag = { written: buffer.slice(recordIDs.start), withoutIDs: buildStartTagWithoutIDs(normalizedAttrs, tag, tagHead, hasUnarySlash, optionsTag) };
    }

    impliedStartTag = autoGenerated && !options.includeAutoGeneratedTags ? tag : '';
    if (impliedStartTag) {
      removeStartTag();
      optionalStartTag = '';
      currentTag = '';
    }

    // `end` restores what a start tag pushed, and a unary tag never reaches it
    if (restoreOptions) {
      options = restoreOptions;
    }

    // What a unary tag holds ends with the tag, so no text can belong to it
    if (unary) {
      currentTag = '';
    }
  }

  // A start tag’s entries as `emitStartTag` writes them, but without IDs
  function buildStartTagWithoutIDs(/** @type {Array<{name: string, value: string | undefined, attr: HTMLAttribute} | undefined>} */ normalizedAttrs, /** @type {string} */ tag, /** @type {string} */ tagHead, /** @type {string | boolean | undefined} */ hasUnarySlash, /** @type {ProcessedOptions} */ optionsTag) {
    const kept = normalizedAttrs.filter(attr => attr !== undefined && attr.name.toLowerCase() !== 'id');
    const attrsBuilt = kept.map((attr, i) => buildAttr(/** @type {{name: string, value: string | undefined, attr: HTMLAttribute}} */ (attr), tag, hasUnarySlash, optionsTag, i === kept.length - 1, uidAttr, markers, toSource));
    const entries = bufferTags
      ? [tagHead, ...(attrsBuilt.length ? [' ', ...attrsBuilt] : [])]
      : [tagHead + (attrsBuilt.length ? ' ' + attrsBuilt.join('') : '')];
    entries.push(closeTag(entries.pop() + (hasUnarySlash ? '/' : ''), options.holdsTemplateCode));
    return entries;
  }

  // SVG subtree capture: When SVGO is active, record buffer positions for post-processing
  /** @type {Array<{start: number, end: number, keepsTypes: boolean, keepsWritten: boolean, keepsDelimiters: boolean}>} */
  const svgBlocks = [];
  let svgBufferStartIndex = -1;
  let svgDepth = 0;
  // Whether the block holds a `style` or `script` type that only as written keeps
  // the style sheet from applying or the script from running, which SVGO would change
  let svgKeepsTypes = false;
  // Whether the block holds a tag that’s kept as written, or that SVGO, which
  // writes double quotes and collapses whitespace in values, would break
  let svgKeepsWritten = false;
  // Whether the block holds escaped template delimiters, which SVGO would decode
  let svgKeepsDelimiters = false;
  // HTML raw text in an SVG block, which XML cannot read as HTML does,
  // passes SVGO as a placeholder—a comment, as SVGO minifies `style` elements
  // wherever they are
  /** @type {string[]} */
  const svgRawTexts = [];
  let uidSVGRawText = '';

  // One-time probe: If the input contains no SVG/MathML elements and the call
  // isn’t already inside foreign content (recursive calls inherit options),
  // the per-tag foreign-content handling in `start`/`end` can be skipped
  const hasForeignContext = Boolean(options.insideForeignContent) || RE_FOREIGN_ELEMENT_PROBE.test(value);

  const parser = new HTMLParser(value, {
    partialMarkup: partialMarkup ?? options.partialMarkup,
    holdsFrameset: options.holdsFrameset,
    // The short doctype makes the output no-quirks, so the input is read as such,
    // and `srcdoc` always is
    noQuirksMode: options.useShortDoctype || options.insideSrcdoc,
    continueOnParseError: options.continueOnParseError,
    // Recovered errors would have aborted without the option, so they are worth knowing about
    warn: options.log !== identity ? (/** @type {string} */ message) => options.log('Warning: ' + message) : undefined,
    parseError: options.continueOnParseError && options.log !== identity
      ? (/** @type {string} */ message) => options.log('Warning: ' + message)
      : undefined,
    customAttrAssign: options.customAttrAssign,
    customAttrSurround: options.customAttrSurround,
    // Compute `nextTag` only when whitespace collapse features require it
    wantsNextTag: !!(options.collapseWhitespace || options.collapseInlineTagWhitespace || options.conservativeCollapse),
    // `keepClosingSlash` calls the slash meaningful, which decides how the input is read as well
    selfClosingSlash: options.keepClosingSlash,
    toSource,
    holdsOpenTag: patternFragments
      ? (/** @type {string} */ text) => [...text.matchAll(patternFragments)].some(match => readTags(ignoredCustomMarkupChunks[+(match[1] ?? 0)]?.[0] ?? '').isCut)
      : undefined,
    withoutFragments: customFragments.length
      ? (/** @type {string} */ source) => replaceCustomFragments(source, customFragments, () => ' ')
      : undefined,
    headWithin: function () {
      isHeadWithin = true;
    },

    start: function (/** @type {string} */ tag, /** @type {HTMLAttribute[]} */ attrs, /** @type {boolean} */ unary, /** @type {string} */ unarySlash, /** @type {boolean} */ autoGenerated, /** @type {string | undefined} */ written, /** @type {string} */ namespace = '') {
      // In values, browsers read `htmlmin:ignore` comments as text
      if (uidIgnore) {
        for (const attr of attrs) {
          if (!attr.value?.includes(uidIgnore)) continue;
          const valueWritten = restoreIgnoreComments(attr.value);
          if (!runsWithoutIgnoreComments(tag, attr.name, valueWritten, restoreIgnored(attr.value, ''), decodeAttribute)) continue;
          options.log(`Keeping \`htmlmin:ignore\` comments in a \`${attr.name}\` attribute, as it could run or load something without them`);
          attr.value = valueWritten;
          if (written !== undefined) written = restoreIgnoreComments(written);
        }
      }
      // `lowerTag` stays '' when no foreign content is around—the SVG/MathML
      // checks below can then never match, and no per-tag lowercasing is needed
      let lowerTag = '';
      let useNameParentForTag = false;
      // The context the start tag sits in, which the branches below leave behind
      const optionsParent = options;
      let pushedContext = false;
      if (hasForeignContext) {
        lowerTag = tag.toLowerCase();
        if (lowerTag === 'svg' || lowerTag === 'math') {
          // Preserve the surrounding HTML context’s slash handling so
          // `foreignObject`/`annotation-xml` can restore it
          const keepClosingSlashHTML = Boolean(options.keepClosingSlash);
          options = { ...options, optionsParent: options };
          // SVGO reads an SVG block whole, nested MathML included, so what the
          // block is stays true inside it
          options.insideSVG = lowerTag === 'svg' || Boolean(options.insideSVG);
          // XML reads names as written, so wherever SVGO reads, they are written the way HTML reads
          // them (`viewbox` as `viewBox`), and attributes differing only in case are one attribute
          const readBySVGO = options.insideSVG && Boolean(options.minifySVG);
          options.caseSensitive = !readBySVGO;
          options.keepClosingSlash = true;
          options.name = readBySVGO ? nameForeign : identity;
          options.keepClosingSlashHTML = keepClosingSlashHTML;
          options.insideForeignContent = true;
          options.namespaceForeign = /** @type {'svg' | 'math'} */ (namespace || lowerTag);
          options.attrsContext = attrs;
          // Disable HTML-specific options that produce invalid XML:
          // SVG with `minifySVG` enabled is passed to SVGO, which requires valid XML input;
          // MathML is never processed by SVGO, so these restrictions never apply to it
          if (lowerTag === 'svg' && options.minifySVG) {
            options.removeAttributeQuotes = false;
            // Text and attribute values are decoded as HTML reads them, for transforms to read
            // them so, too, and then escaped for XML (see `escapeXML`) rather than for HTML
            options.decodeEntities = true;
            // Omitting a start and end tag both would keep the block well-formed, which this misses
            options.removeOptionalTags = false;
            options.collapseBooleanAttributes = false;
            options.collapseEmptyAttributes = false;
            options.includeAutoGeneratedTags = true;
          }
          options.removeTagWhitespace = false;
          pushedContext = true;
        }
        // `foreignObject` in SVG and `annotation-xml` in MathML contain HTML content
        // (the element itself is in SVG/MathML namespace, only its children are HTML);
        // a repeated attribute is dropped after the first, so the first `encoding` decides
        if ((namespace === 'svg' && lowerTag === 'foreignobject') ||
            (namespace === 'math' && lowerTag === 'annotation-xml' && RE_HTML_ENCODING.test(findAttr(attrs, 'encoding')?.value ?? ''))) {
          const nameParent = options.name;
          options = { ...options, optionsParent: options };
          options.caseSensitive = false;
          // What the parser read the slash as, so that the two agree here as they do in HTML
          options.keepClosingSlash = options.keepClosingSlashHTML ?? false;
          options.nameParent = nameParent; // Preserve for the element tag itself
          options.name = lowercase;
          options.insideForeignContent = false;
          options.attrsContext = attrs;
          // Note: `removeAttributeQuotes` and `removeTagWhitespace` stay disabled,
          // and values stay escaped for XML (inherited from SVG context), because
          // the entire SVG block must be valid XML for SVGO processing
          useNameParentForTag = true;
          pushedContext = true;
        }
        if (options.selfCloseForeignElements && options.insideForeignContent && !unary) {
          enterForeignScope(lowerTag);
        }
      }
      // `nameParent` is set whenever `useNameParentForTag` is; the extra check narrows the type
      const nameTag = useNameParentForTag && options.nameParent ? options.nameParent : options.name;
      const tagSource = tag;
      tag = nameTag(tag);
      // HTML names are written as in the source under `caseSensitive`, foreign ones as named anyway
      const tagOut = namesAsWritten && nameTag === lowercase ? tagSource : tag;
      if (tag === 'meta' && options.removeRedundantAttributes) {
        if (!uidAttr || !attrs.some(attr => attr.name.includes(/** @type {string} */ (uidAttr)))) deduplicateAttributes(attrs);
        // As if not written
        if (isMetaWithoutEffect(attrs, markers)) {
          output.removed = true;
          headBlockerRemoved = true;
          return undefined;
        }
        replaceContentTypePragma(attrs, markers);
      }
      const charsBefore = currentChars;
      const charsPrevTagBefore = charsPrevTag;
      currentTag = tag;
      currentTagWritten = written !== undefined;
      charsPrevTag = tag;
      // An empty element that doesn’t render leaves the text before it in play
      if (!inlineTextSet.has(lowerTag || tag) && !inlineElementsTransparentVoid.has(lowerTag || tag)) {
        // Replaced content counts as content for the whitespace after what holds it
        currentChars = inlineElementsToKeepWhitespace.has(lowerTag || tag) ? '|' : '';
      }
      hasChars = false;
      holdsIgnored = false;
      currentAttrs = attrs;

      // What this start tag closed, which is left to the end tags if its element is removed
      const impliedEndsClosed = impliedEndsIndex === buffer.length ? impliedEnds : undefined;

      // What this start tag made optional, for if the element then turns out to be removed
      /** @type {{tag: string, text: string} | undefined} */
      let omittedStartTag;
      /** @type {{tag: string, text: string} | undefined} */
      let omittedEndTag;
      let optional = options.removeOptionalTags;
      if (optional) {
        const htmlTag = htmlElements.has(tag);
        // `<html>` may be omitted if first thing inside is not a comment
        // `<head>` may be omitted if first thing inside is an element
        // `<body>` may be omitted if first thing inside is not space, comment, `<meta>`, `<link>`,
        //   `<script>`, `<style>`, or `<template>`
        // `<colgroup>` may be omitted if first thing inside is `<col>`
        // `<tbody>` may be omitted if first thing inside is `<tr>`
        if (htmlTag && canRemoveParentTag(optionalStartTag, tag)) {
          const text = removeStartTag(options.removeEmptyElements);
          if (text !== undefined) {
            omittedStartTag = { tag: optionalStartTag, text };
          }
        }
        optionalStartTag = '';
        // End-tag-followed-by-start-tag omission rules
        // Outside no-quirks mode, `table` doesn’t (or may not) close a `p`
        if (htmlTag && canRemovePrecedingTag(optionalEndTag, tag) && (tableClosesP || optionalEndTag !== 'p' || tag !== 'table')) {
          // Only a start tag that gets written can stand in for the end tag
          if (optionalEndTagEmitted && (!autoGenerated || options.includeAutoGeneratedTags)) {
            const text = removeEndTag();
            if (options.removeEmptyElements) {
              omittedEndTag = { tag: optionalEndTag, text };
            }
          }
          // `<colgroup>` cannot be omitted if preceding `</colgroup>` is omitted
          // `<tbody>` cannot be omitted if preceding `</tbody>`, `</thead>`, or `</tfoot>` is
          //   omitted
          optional = !isStartTagMandatory(optionalEndTag, tag);
        }
        optionalEndTag = '';
        optionalEndTagEmitted = false;
      } else {
        // Also for an element that turns this off for what it holds, like an `svg` for SVGO
        optionalStartTag = '';
        optionalEndTag = '';
      }

      // What the text before loses to an element that may go, with what it was, to come back
      // should it go: What trims here, and what the text trims seeing this tag next
      /** @type {Array<[number, string]>} */
      const trims = [];
      let charsBeforeRestored = charsBefore;
      const recordsTrims = Boolean(options.removeEmptyElements) && !unary;
      if (recordsTrims && output.textTrimmedEndIndex !== -1 && output.textTrimmedEndIndex === buffer.length - 1 && !endsWithWhitespace(buffer[output.textTrimmedEndIndex] ?? '')) {
        trims.push([output.textTrimmedEndIndex, buffer[output.textTrimmedEndIndex] + ' ']);
        charsBeforeRestored += ' ';
      }
      // Set whitespace flags for nested tags (e.g., `<code>` within a `<pre>`); verbatim
      // whitespace is tracked without `collapseWhitespace` too, as `removeWhitespaceLine` spares it
      if (options.collapseWhitespace && !stackNoTrimWhitespace.length) {
        if (recordsTrims) output.trimsRecorded = trims;
        squashTrailingWhitespace(lowerTag || tag);
        output.trimsRecorded = null;
      }
      // Whitespace that comes back is pending, as before what doesn’t render
      let gapIndexBefore = -1;
      if (!transparentDepth) {
        for (const [index, text] of trims) {
          if (index > gapIndexBefore && endsWithWhitespace(text) && !endsWithWhitespace(buffer[index] ?? '')) gapIndexBefore = index;
        }
      }
      if (options.collapseWhitespace && !unary && inlineElementsTransparent.has(lowerTag || tag)) {
        transparentDepth++;
      }
      if (!unary) {
        const tagLower = lowerTag || tag;
        // Angular’s server-rendered style sheets stay as written, edges included
        if (!canTrimWhitespace(tagLower, tagOut, attrs) || (tagLower === 'style' && isAngularServerStyle(attrs)) || stackNoTrimWhitespace.length) {
          stackNoTrimWhitespace.push({ tag });
          if (tagLower === 'pre') preDepth++;
        }
        if (options.collapseWhitespace && (!canCollapseWhitespace(tagLower, tagOut, attrs) || stackNoCollapseWhitespace.length)) {
          stackNoCollapseWhitespace.push({ tag });
        }
      }

      // Track SVG subtree for SVGO block processing
      if (lowerTag === 'svg' && options.minifySVG && !unary) {
        if (svgDepth === 0) {
          svgBufferStartIndex = buffer.length; // Record position before <svg> is pushed
        }
        svgDepth++;
      }
      if (svgDepth > 0 && options.usesSVGO && isStyleChangedBySVGO(findAttr(attrs, 'style')?.value ?? '')) svgKeepsWritten = true;
      if (svgDepth > 0 && !svgKeepsTypes && (lowerTag === 'style' || lowerTag === 'script')) {
        const type = findAttr(attrs, 'type');
        svgKeepsTypes = type !== undefined && (lowerTag === 'style' ? !isStyleLinkTypeAttribute(type.value) : isScriptTypeChangedBySVGO(type.value));
      }

      if (!unary && fallbackElements.has(lowerTag || tag)) {
        fallbackDepth++;
        fallbackCounts.set(lowerTag || tag, (fallbackCounts.get(lowerTag || tag) ?? 0) + 1);
      }

      const openTag = '<' + tagOut;
      // SVGO reads the whole SVG block as XML, where an element closes itself or not, so
      // every unary element in there is written with a slash
      const needsXMLSlash = unary && Boolean(options.insideSVG) && Boolean(options.minifySVG);
      // `foreignObject` and `annotation-xml` hold HTML, but are foreign elements themselves
      const optionsTag = useNameParentForTag ? optionsParent : options;
      // `written` includes the slash, if there is one
      const hasUnarySlash = written === undefined && (needsXMLSlash || (unarySlash && optionsTag.keepClosingSlash));

      if (output.mergeRecords) {
        // An element inside one to merge (in SVG, a `script` may hold some) keeps it apart
        if (output.mergeRecord) output.mergeRecord.key = null;
        // Only names as long as `style`, `script`, `template`, and `noscript` need a look
        if (!unary && (tag.length === 5 || tag.length === 6 || tag.length === 8)) {
          const tagLower = tag.toLowerCase();
          if (tagLower === 'template' || tagLower === 'noscript') {
            inertDepth++;
          } else if (tagLower === 'style' && options.mergeStyles && !inertDepth && !options.namespaceForeign) {
            output.mergeRecord = createMergeRecord('style', attrs);
          } else if (tagLower === 'script' && options.mergeScripts && options.namespaceForeign !== 'math') {
            // In MathML, a `script` neither runs nor is hidden, so its text is shown as it is
            output.mergeRecord = createMergeRecord('script', attrs);
          }
        }
      }

      if (tag === 'head' && attrs.length) keepHeadIgnored();
      if (tag === 'frameset') startOverForFrameset();
      output.push(openTag, true);

      if (options.removeEmptyElements) {
        if (unary) {
          markOpenElementFilled(tag);
        } else {
          // A start tag not written can’t be removed with its element
          openElements.push({ tag, index: buffer.length - 1, empty: !autoGenerated || Boolean(options.includeAutoGeneratedTags), omittedStartTag, omittedEndTag, impliedEnds: impliedEndsClosed, before: { chars: charsBeforeRestored, prevTag: charsPrevTagBefore, gapIndex: gapIndexBefore, trims } });
        }
      }

      if (written !== undefined) {
        // Without an assignment, as SVG would get an empty value otherwise
        /** @type {HTMLAttribute} */
        const attr = { name: written, customAssign: '', customOpen: '', customClose: '', quote: '' };
        opaqueAttrs.add(attr);
        attrs = [attr];
        if (output.mergeRecord) output.mergeRecord.key = null;
        if (svgDepth > 0) svgKeepsWritten = true;
      } else if (svgDepth > 0 && toSource && !svgKeepsWritten) {
        svgKeepsWritten = attrs.some((attr) => {
          const source = attr.value ? toSource(attr.value) : attr.value;
          return source !== attr.value && source?.includes('"');
        });
      }
      const fragmentJoinsTag = written !== undefined || (uidAttrExactPattern ? joinFragmentAttrs(attrs) : false);
      // Whatever runs into the tag name has to stay first
      const tagFragment = fragmentJoinsTag ? attrs.shift() : undefined;

      // Duplicate attributes are invalid; per spec, the first one wins
      // https://html.spec.whatwg.org/multipage/parsing.html#attribute-name-state
      //
      // To browsers, a tag may end at the first custom fragment between attributes, and templates
      // may render only some of those behind it, which therefore stay where they are
      const fragmentIndex = tagFragment ? 0 : uidAttr ? attrs.findIndex(attr => attr.name.includes(/** @type {string} */ (uidAttr))) : -1;
      const attrsBehind = fragmentIndex === -1 ? null : attrs.slice(fragmentIndex);
      if (attrsBehind) {
        attrs = attrs.slice(0, fragmentIndex);
        if (svgDepth > 0) svgKeepsWritten = true;
      }
      deduplicateAttributes(attrs);

      if (options.sortAttributes) {
        // By the time tags are processed, `createSortFns` has replaced any
        // truthy non-function value
        /** @type {(tag: string, attrs: HTMLAttribute[]) => void} */ (options.sortAttributes)(tagOut, attrs);
      }
      let behindIndex = Infinity;
      if (attrsBehind) {
        behindIndex = attrs.length;
        attrs = attrs.concat(attrsBehind);
      }
      if (tagFragment) {
        attrs.unshift(tagFragment);
      }

      // Without an attribute to be removed, a duplicate behind it would take effect
      /** @type {Map<string, number> | undefined} */
      let lastNames;
      const keepFirst = (/** @type {HTMLAttribute} */ attr, /** @type {number} */ index) => {
        lastNames ??= findLastNames(attrs);
        return (lastNames.get(attr.name.toLowerCase()) ?? index) > index ? keepAttrWritten(attr) : undefined;
      };

      const attrResults = new Array(attrs.length);
      let anyThenable = false;
      for (let i = 0; i < attrs.length; i++) {
        const attr = /** @type {HTMLAttribute} */ (attrs[i]);
        let result = opaqueAttrs.has(attr)
          ? { name: attr.name, value: undefined, attr }
          : normalizeAttr(attr, attrs, tag, tagOut, options, minifyHTML, markers, toSource);
        if (i >= behindIndex) {
          result = isThenable(result) ? result.then((/** @type {unknown} */ resolved) => keepMarkupOut(resolved, attr)) : keepMarkupOut(result, attr);
        }
        if (attrsBehind) {
          result = isThenable(result) ? result.then((/** @type {any} */ resolved) => resolved ?? keepFirst(attr, i)) : result ?? keepFirst(attr, i);
        }
        if (!anyThenable && isThenable(result)) {
          anyThenable = true;
        }
        attrResults[i] = result;
      }
      // Only an attribute value that needs asynchronous work defers the write-out;
      // with none of those, the tag is written before the handler returns
      const restoreOptions = unary && pushedContext ? optionsParent : null;
      if (anyThenable) {
        return Promise.all(attrResults).then(resolved => {
          emitStartTag(resolved, tag, unary, autoGenerated, fragmentJoinsTag, hasUnarySlash, optional, restoreOptions, optionsTag);
        });
      }
      emitStartTag(/** @type {Array<{name: string, value: string | undefined, attr: HTMLAttribute} | undefined>} */ (attrResults), tag, unary, autoGenerated, fragmentJoinsTag, hasUnarySlash, optional, restoreOptions, optionsTag);
      return undefined;
    },
    end: function (/** @type {string} */ tag, /** @type {HTMLAttribute[]} */ attrs, /** @type {boolean} */ autoGenerated, /** @type {string | undefined} */ rest, /** @type {boolean | undefined} */ needsEndTag, /** @type {boolean | undefined} */ closesBelowTop) {
      if (autoGenerated) {
        if (formattingElements.has(tag) && !options.insideForeignContent) formattingPending.set(tag, (formattingPending.get(tag) ?? 0) + 1);
      } else if (formattingPending.size) {
        const count = formattingPending.get(tag) ?? 0;
        if (count > 1) formattingPending.set(tag, count - 1);
        else formattingPending.delete(tag);
      }
      if (formattingPending.size && formattingScopeElements.has(tag)) formattingPending.clear();
      // As in `start`: `lowerTag` stays '' when no foreign content is around
      let lowerTag = '';
      // Named as the start tag was: an `svg` or `math` element in its own context,
      // a `foreignObject` or `annotation-xml` element in its parent’s
      let name = options.name;
      // Whether the element is SVG or MathML, which a slash can close, and SVGO, if it
      // reads the element, writes so anyway
      let selfCloses = Boolean(options.selfCloseForeignElements) && hasForeignContext &&
        !(options.insideSVG && options.minifySVG);
      if (hasForeignContext) {
        lowerTag = tag.toLowerCase();
        // An integration point is named in its parent’s context, which it opened one inside of
        selfCloses &&= Boolean(options.insideForeignContent) || ((lowerTag === 'foreignobject' || lowerTag === 'annotation-xml') &&
          options.attrsContext === attrs && Boolean(options.optionsParent?.insideForeignContent));
        if (foreignScopes.length && !leaveForeignScope(lowerTag)) {
          selfCloses = false;
        }
        // Restore parent context when exiting SVG/MathML or HTML-in-foreign-content elements
        // (a stray end tag, which partial markup keeps, has none to restore)
        if (options.optionsParent && options.attrsContext === attrs) {
          options = options.optionsParent;
          if (lowerTag !== 'svg' && lowerTag !== 'math') name = options.name;
        }
      }
      const tagSource = tag;
      tag = name(tag);
      // As in `start`
      const tagOut = namesAsWritten && name === lowercase ? tagSource : tag;
      let endTagText = closeTag('</' + tagOut, options.holdsTemplateCode);
      const endsMergeRecord = output.mergeRecord !== null && (tag.length === 5 || tag.length === 6) && tag.toLowerCase() === output.mergeRecord.kind;
      if (endsMergeRecord && output.mergeRecord && output.mergeRecord.content === -1) {
        // A place for the content of what is merged into this one
        output.mergeRecord.content = buffer.length;
        output.push('', false);
      } else if (inertDepth && tag.length === 8) {
        const tagLower = tag.toLowerCase();
        if (tagLower === 'template' || tagLower === 'noscript') inertDepth--;
      }
      // Custom fragments after the name are kept, next to it if they were in the source
      if (rest && uidAttr && rest.includes(uidAttr)) {
        markTagFragments(rest);
        const uidMatch = /** @type {RegExp} */ (uidAttrLeadingPattern).exec(rest);
        const joinsTag = uidMatch !== null && rest.startsWith('\t' + uidAttr) &&
          ignoredCustomMarkupChunks[+(uidMatch[1] ?? 0)]?.[1] === '';
        // Anything else an end tag holds is dropped, as without fragments
        const marker = uidAttr;
        const fragments = Array.from(rest.matchAll(/** @type {RegExp} */ (uidPattern)), uid => marker + (uid[2] ?? '') + marker);
        endTagText = closeTag('</' + tagOut + (joinsTag ? '' : ' ') + fragments.join(' '), options.holdsTemplateCode);
        // Which a slash would drop
        selfCloses = false;
      }

      const insideNoTrim = stackNoTrimWhitespace.length > 0;
      let closesNoTrim = false;
      if (stackNoTrimWhitespace.length) {
        if (stackNoTrimWhitespace.close(tag, closesBelowTop || canCloseBelowTop(tag, lowerTag))) {
          const tagLower = lowerTag || tag;
          if (tagLower === 'pre') {
            preDepth--;
            if (output.preLineEndIndex !== -1 && buffer.slice(output.preLineEndIndex + 1).every(entry => !entry || entry.startsWith('</'))) {
              // With `decodeEntities`, a carriage return is a character reference by now
              output.set(output.preLineEndIndex, (buffer[output.preLineEndIndex] ?? '').replace(/(?:\r\n?|\n|&#13;\n?)[ \t\f]*$/, ''));
            }
            output.preLineEndIndex = -1;
          }
          closesNoTrim = !stackNoTrimWhitespace.length;
        }
      } else if (options.collapseWhitespace) {
        squashTrailingWhitespace('/' + (lowerTag || tag));
      }
      if (fallbackDepth) {
        // An end tag that partial markup keeps may close none of them
        const count = fallbackCounts.get(lowerTag || tag);
        if (count) {
          fallbackDepth--;
          fallbackCounts.set(lowerTag || tag, count - 1);
        }
      }
      if (transparentDepth && inlineElementsTransparent.has(lowerTag || tag)) {
        transparentDepth--;
      }
      let closesNoCollapse = false;
      if (stackNoCollapseWhitespace.length && stackNoCollapseWhitespace.close(tag, closesBelowTop || canCloseBelowTop(tag, lowerTag))) {
        closesNoCollapse = !stackNoCollapseWhitespace.length;
      }

      const endsImpliedStart = !autoGenerated && impliedStartTag === tag;
      // A `p` that holds a `table` while the mode is unknown needs its end tag as written: One
      // after the `table` that the source lacks would be stray in no-quirks mode, and one that it
      // has, closing the `p` in quirks mode, would be missed there
      const skipsEndTag = autoGenerated && (!options.includeAutoGeneratedTags || Boolean(needsEndTag));
      impliedStartTag = '';

      let startTagRemoved = false;
      let isElementEmpty = false;
      if (tag === currentTag) {
        currentTag = '';
        isElementEmpty = !hasChars;
      }
      selfCloses &&= isElementEmpty && !currentTagWritten;
      // A stray end tag has no open element of its own
      let openElement;
      if (options.removeEmptyElements && openElements.length) {
        const closesTop = openElements.top?.tag === tag;
        openElement = openElements.close(tag, closesBelowTop || canCloseBelowTop(tag, lowerTag));
        // Closed around what is open inside it, so that holds this end tag now
        if (openElement && !closesTop) currentTag = '';
      }
      // Emptied by removing what it held, as long as its start tag is still the last one written
      const isElementEmptied = !isElementEmpty && Boolean(openElement?.empty) && lastStartTagIndex() === openElement?.index;

      if (options.removeOptionalTags) {
        // `<html>`, `<head>`, or `<body>` may be omitted if the element is empty
        if (isElementEmpty && topLevelElements.has(optionalStartTag)) {
          removeStartTag();
          startTagRemoved = true;
        }
        optionalStartTag = '';
        // `</html>` or `</body>` may be omitted if not followed by comment;
        // `</head>` may be omitted if not followed by space or comment;
        // `</p>`, `</li>`, `</dd>`, and `</dt>` may be omitted if no more content
        // in parent, as long as the parent’s end tag closes these special elements
        // in browsers (`pClosingParents`); except for `</dt>` or `</thead>`,
        // end tags may be omitted if no more content in parent
        // https://html.spec.whatwg.org/multipage/syntax.html#optional-tags
        if (tag && optionalEndTag && optionalEndTagEmitted && !trailingElements.has(optionalEndTag) && (!specialOptionalEndTags.has(optionalEndTag) || pClosingParents.has(tag))) {
          removeEndTag(insideNoTrim);
        }
        optionalEndTag = optionalEndTags.has(tag) && !endsImpliedStart && !needsEndTag && !options.insideForeignContent ? tag : '';
        optionalEndTagEmitted = true;
      }

      let isElementRemoved = false;
      // A formatting element closed by a block is reopened after it by browsers, so it has to stay
      if (options.removeEmptyElements && ((isElementEmpty && !holdsIgnored) || isElementEmptied) && !options.insideForeignContent && canRemoveElement(tag, attrs, options, tagOut) &&
          // Browsers read the rest of a `template` by the first element in it, metadata aside
          (openElements.top?.tag !== 'template' || openElements.top.holdsElement || metadataElements.has(tag)) && !(autoGenerated && formattingElements.has(tag)) && !(autoGenerated && needsEndTag) && !openElement?.impliedEnds?.some(implied => !implied.text)) {
        let preserve = false;
        if (removeEmptyElementsExcept.length) {
          const normalizedAttrs = attrs.map((/** @type {HTMLAttribute} */ attr) => ({ ...attr, name: resolveName(attr.name) }));
          preserve = shouldPreserveEmptyElement(tag, normalizedAttrs, removeEmptyElementsExcept);
        }

        if (!preserve) {
          // Once it is gone, the last start tag is another element’s
          if (!startTagRemoved) {
            removeStartTag();
          }
          isElementRemoved = true;
          headBlockerRemoved = true;
          optionalStartTag = '';
          optionalEndTag = '';
          optionalEndTagEmitted = false;
          // The text before it is what comes before what follows now
          if (openElement) {
            currentChars = openElement.before.chars;
            charsPrevTag = openElement.before.prevTag;
            const trims = openElement.before.trims;
            for (let i = trims.length - 1; i >= 0; i--) {
              const [index, text] = /** @type {[number, string]} */ (trims[i]);
              output.set(index, text);
            }
            if (openElement.before.gapIndex !== -1) output.transparentGapIndex = openElement.before.gapIndex;
          }
          // Text after it reads past it if it’s a block or follows an element that doesn’t render
          output.followsRemovedBlock = !inlineElements.has(lowerTag || tag) && !inlineElementsTransparent.has(lowerTag || tag) || inlineElementsTransparentAfter.has(charsPrevTag);
          // What it made optional is up to what comes next now
          if (openElement?.omittedEndTag) {
            output.push(openElement.omittedEndTag.text, true);
            optionalEndTag = openElement.omittedEndTag.tag;
            optionalEndTagEmitted = true;
          }
          if (openElement?.omittedStartTag) {
            output.push(openElement.omittedStartTag.text, true);
            optionalStartTag = openElement.omittedStartTag.tag;
          }
          if (openElement?.impliedEnds) {
            // Browsers reopen formatting elements after what closed them, which their end tags
            // would prevent and whitespace following an omitted end tag would change
            const written = openElement.impliedEnds.filter(implied => !formattingElements.has(implied.tag));
            for (const implied of written) {
              output.push(implied.text, true);
            }
            const last = written[written.length - 1];
            if (last && written.length === openElement.impliedEnds.length && optionalEndTags.has(last.tag)) {
              optionalEndTag = last.tag;
              optionalEndTagEmitted = true;
            }
          }
        } else {
          // Preserve the element—add closing tag
          if (skipsEndTag) {
            optionalEndTagEmitted = false;
          } else {
            output.push(endTagText, true);
          }
          charsPrevTag = '/' + tag;
          if (!inlineElements.has(lowerTag || tag)) {
            currentChars = '';
          } else if (isElementEmpty || !inlineTextSet.has(lowerTag || tag)) {
            currentChars += '|';
          }
        }
      } else {
        if (skipsEndTag) {
          optionalEndTagEmitted = false;
        } else if (selfCloses && closeLastStartTag()) {
          // With no end tag to omit
          optionalEndTag = '';
        } else {
          output.push(endTagText, true);
        }
        charsPrevTag = '/' + tag;
        if (!inlineElements.has(lowerTag || tag)) {
          currentChars = '';
        } else if (isElementEmpty || !inlineTextSet.has(lowerTag || tag)) {
          // What is not text counts as content for the whitespace after it
          currentChars += '|';
        }
      }

      if (skipsEndTag && !isElementRemoved && options.removeEmptyElements) {
        if (impliedEndsIndex !== buffer.length) {
          impliedEnds = [];
          impliedEndsIndex = buffer.length;
        }
        impliedEnds.push({ tag, text: needsEndTag ? '' : endTagText });
      }

      if (closesNoTrim && !isElementRemoved) {
        output.noTrimEndIndex = buffer.length - 1;
      }
      if (closesNoCollapse && !isElementRemoved) {
        output.noCollapseEndIndex = buffer.length - 1;
      }

      // A kept element fills the one it sits in
      if (openElement && !isElementRemoved) {
        markOpenElementFilled(tag);
      }

      if (endsMergeRecord) {
        if (output.mergeRecords && output.mergeRecord && buffer.length - 1 > output.mergeRecord.content && RE_END_TAG.test(buffer[buffer.length - 1] ?? '')) {
          output.mergeRecord.end = buffer.length - 1;
          if (output.mergeRecord.kind === 'style') {
            const css = recordContentOf(output.mergeRecord);
            output.mergeRecord.tail = css.trim() || !output.mergeRecord.deferred ? css : output.mergeRecords[output.mergeRecords.length - 1]?.tail ?? '';
          }
          output.mergeRecords.push(output.mergeRecord);
        } else if (output.mergeRecords && output.mergeRecord && output.mergeRecord.deferred && output.mergeRecord.content < buffer.length) {
          // Without an end tag, it stays apart, but its CSS is still to be minified
          output.mergeRecord.key = null;
          output.mergeRecord.end = buffer.length;
          output.mergeRecords.push(output.mergeRecord);
        }
        output.mergeRecord = null;
      }

      // SVG subtree capture: Record end position for post-processing with SVGO
      if (lowerTag === 'svg' && options.minifySVG && svgDepth > 0) {
        svgDepth--;
        if (svgDepth === 0 && svgBufferStartIndex >= 0) {
          svgBlocks.push({ start: svgBufferStartIndex, end: buffer.length, keepsTypes: svgKeepsTypes, keepsWritten: svgKeepsWritten, keepsDelimiters: svgKeepsDelimiters });
          svgKeepsDelimiters = false;
          svgKeepsWritten = false;
          svgBufferStartIndex = -1;
          svgKeepsTypes = false;
        }
      }
    },
    chars: function (/** @type {string} */ text, /** @type {string} */ prevTag, /** @type {string} */ nextTag, /** @type {HTMLAttribute[]} */ prevAttrs, /** @type {HTMLAttribute[]} */ nextAttrs, /** @type {boolean} */ source, /** @type {boolean} */ first, /** @type {boolean} */ last) {
      if (output.mergeRecord) {
        if (output.mergeRecord.content === -1) output.mergeRecord.content = buffer.length;
        // Custom fragments may hold anything, which minified CSS can’t take as written
        if (output.mergeRecord.kind === 'style' && markers.length && markers.some(marker => text.includes(marker))) output.mergeRecord.key = null;
      }
      // Publish this node’s context for the `charsCollapse`/`charsFinalize` phases
      // An edge of partial markup reads as no tag, so that whitespace there may stay
      textPrevTag = output.followsRemovedBlock ? charsPrevTag || 'comment' : first && keepsEdges ? '' : prevTag === '' ? 'comment' : prevTag;
      textNextTag = last && keepsEdges ? '' : nextTag === '' ? 'comment' : nextTag;
      textPrevAttrs = prevAttrs || [];
      textNextAttrs = nextAttrs || [];

      // Whether this text node needs any async work. In foreign content, text reads references
      // and CDATA sections, and `script` and `style` hold markup, so their text is a source only
      // where it is all they hold (and in SVG, where they run and apply).
      // (The parser only names the tags around text that isn’t raw.)
      textRaw = prevTag === undefined;
      const foreign = Boolean(options.insideForeignContent) && !textRaw;
      textForeign = foreign;
      // Custom fragments and `htmlmin:ignore` blocks are written as they are, so without the
      // CDATA section, browsers would read what they hold as markup
      const keepsCDATA = foreign && markers.some(marker => text.includes(marker)) && text.includes('<![CDATA[');
      const holdsSource = (!foreign || Boolean(source)) && !keepsCDATA;
      const needsProcessScript = holdsSource && specialContentElements.has(currentTag) && (options.processScripts || (options.minifyJSON && currentTag === 'script' && hasJsonScriptType(currentAttrs)));
      const needsMinifyJS = holdsSource && options.minifyJS !== identity && isExecutableScript(currentTag, currentAttrs);
      const isModuleScript = needsMinifyJS && findAttr(currentAttrs, 'type')?.value?.trim().toLowerCase() === 'module';
      const needsMinifyCSS = holdsSource && options.minifyCSS !== identity && isStyleElement(currentTag, currentAttrs) &&
        !isAngularServerStyle(currentAttrs);
      textForeignDecoded = foreign && !keepsCDATA && Boolean(options.decodeEntities || needsProcessScript || needsMinifyJS || needsMinifyCSS);
      const needsDecode = Boolean(text) && (foreign
        ? textForeignDecoded && (text.indexOf('&') !== -1 || text.indexOf('<![CDATA[') !== -1)
        : options.decodeEntities && text.indexOf('&') !== -1 && !holdsRawText());
      textKeepsDelimiters = keepsCDATA;
      const needsCode = needsProcessScript || needsMinifyJS || needsMinifyCSS;
      const textWritten = text;
      const decodeText = (/** @type {(text: string) => string} */ decode) => {
        const decoded = foreign ? decodeForeignText(text, decode) : decode(text);
        // Only escapable raw text is written with `<`
        const forms = !foreign && RE_ESCAPE_LT_RAW_TEXT[currentTag] ? formsDelimiters : formsDelimitersEscaped;
        textKeepsDelimiters = forms(text, decoded, options.delimiters);
        // Code is minified first
        if (needsCode) return decoded;
        // SVGO would decode these references, too
        if (!textKeepsDelimiters && !(options.insideSVG && options.minifySVG) && holdsSpecialReference(text)) {
          textKeepsDelimiters = true;
          // CDATA sections hold no references
          if (foreign) return text;
          const decodedAround = decodeAroundSpecial(text, part => escapeText(decode(part)));
          return forms(text, decodedAround, options.delimiters) ? text : decodedAround;
        }
        return textKeepsDelimiters ? text : decoded;
      };

      // Fast path: All work is sync—skip async machinery (decoding counts
      // once `entities` has loaded)
      if ((!needsDecode || decodeHTMLFn) && !needsCode) {
        if (needsDecode && decodeHTMLFn) {
          text = decodeText(decodeHTMLFn);
        }
        charsFinalize(charsCollapse(text));
        return;
      }

      // Slow path: At least one async step required
      return (async () => {
        if (needsDecode) {
          text = decodeText(/** @type {(text: string) => string} */ (await getDecodeHTML()));
        }
        text = charsCollapse(text);
        // Text is escaped again in foreign content, which template code put back in it must not be
        if (needsProcessScript && !(foreign && toSource && toSource(text) !== text)) {
          text = await processScript(text, options, currentTag, currentAttrs, minifyHTML, fallbackDepth > 0, toSource, uidIgnore ? { marker: uidIgnore, contents: ignoredMarkupChunks } : undefined);
        }
        if (needsMinifyJS || needsMinifyCSS) {
          text = replaceNUL(text);
        }
        if (needsMinifyJS) {
          const prewarmed = jsPrewarmed?.get((isModuleScript ? 'm|' : '|') + text);
          const minified = prewarmed ? await prewarmed : await options.minifyJS(text, false, isModuleScript);
          // Minifying decodes escapes, which may write an end tag that ends a `noscript` element
          if (!fallbackDepth || typeof minified !== 'string' || minified.search(RE_FALLBACK_END) === -1) text = minified;
        }
        if (needsMinifyCSS) {
          // Style sheets that may be merged are minified once that’s known, by run; except
          // under `removeEmptyElements`, which needs to know now whether CSS minifies to nothing,
          // where that only goes for CSS that joins a run
          if (output.mergeRecord?.kind === 'style' && output.mergeRecord.key !== null && (!options.removeEmptyElements || joinsStyleRun(output.mergeRecord, text))) {
            output.mergeRecord.deferred = true;
          } else {
            text = await options.minifyCSS(text, undefined, options.cssContext);
            if (!foreign) text = escapeStyleEnd(text);
          }
        }
        const holdsSpecial = needsDecode && needsCode && !(options.insideSVG && options.minifySVG) && holdsSpecialReference(textWritten);
        if (needsCode && (textKeepsDelimiters || holdsSpecial)) {
          const written = escapeText(text);
          const decode = /** @type {(text: string) => string} */ (await getDecodeHTML());
          let escaped = textKeepsDelimiters ? escapeDelimiters(textWritten, written, options.delimiters, decode) : written;
          if (holdsSpecial && escaped !== null) escaped = escapeSpecial(textWritten, escaped, decode);
          textKeepsDelimiters = escaped !== written;
          if (textKeepsDelimiters) text = escaped ?? textWritten;
        }
        charsFinalize(text);
      })();
    },
    // `markup` is the comment as written, where it is to stay that way (`<? x>`)
    comment: function (/** @type {string} */ text, /** @type {boolean} */ nonStandard, /** @type {string | undefined} */ markup) {
      const prefix = nonStandard ? '<!' : '<!--';
      const suffix = nonStandard ? '>' : '-->';

      if (options.removeComments && !isIgnoredComment(text, options)) {
        text = '';
        output.removed = true;
      } else {
        text = markup ?? prefix + text + suffix;
      }
      commentFinalize(text);
    },
    // Kept as written, as content may be inserted at one (`<template for>`);
    // so is a tag that’s never closed, with what follows
    processingInstruction: function (/** @type {string} */ text, /** @type {boolean | undefined} */ isRest) {
      hasChars = true;
      restKept = Boolean(isRest);
      if (restKept) {
        if (/<head[\s/]/i.test(text)) keepHeadIgnored();
        if (RE_FRAMESET.test(text)) startOverForFrameset();
      }
      markOpenElementFilled();
      commentFinalize(restKept ? trimWhitespaceEnd(text) + inputEnd : text);
    },
    strayEnd: function (/** @type {string | undefined} */ tag) {
      output.removed = true;
      if (tag === 'br' || (tag && topLevelElements.has(tag))) headBlockerRemoved = true;
    },
    doctype: function (/** @type {string} */ doctype, /** @type {boolean} */ noQuirksMode, /** @type {boolean} */ isIgnored) {
      tableClosesP = noQuirksMode;
      if (isIgnored) {
        output.removed = true;
        return;
      }
      output.push(options.useShortDoctype
        ? '<!doctype' +
        (options.removeTagWhitespace ? '' : ' ') + 'html>'
        : doctype.replace(RE_DOCTYPE_SEGMENT, (segment, quoted) => quoted ?? collapseWhitespaceAll(segment)), false);
    }
  });

  await parser.parse();

  // Nothing follows at the end, so pending whitespace goes (before SVG blocks shift the buffer)
  if (output.transparentGapIndex !== -1) {
    settleTransparentGap(Boolean(options.conservativeCollapse) || keepsEdges);
  }

  if (output.mergeRecords && (output.mergeRecords.length > 1 || output.mergeRecords[0]?.deferred)) {
    await mergeElements(output.mergeRecords);
  }

  // Before SVGO joins entries, which `trimIgnoreEdges` would have to search past
  if (ignoredMarkupCollapsing.length) {
    trimIgnoreEdges();
  }

  // Post-processing: Optimize SVG blocks with SVGO
  // Run all SVGO calls in parallel, then splice results in reverse to preserve indices
  const minifySVG = options.minifySVG;
  if (minifySVG && uidIgnore) {
    // Attribute values were escaped for SVGO, placeholders in them included
    // (also in SVG that’s never closed, which SVGO doesn’t get)
    const escaped = '&lt;!--' + uidIgnore;
    for (let i = 0; i < buffer.length; i++) {
      const entry = buffer[i] ?? '';
      if (entry.includes(escaped)) output.set(i, entry.replaceAll(escaped, '<!--' + uidIgnore));
    }
  }
  if (minifySVG && svgBlocks.length) {
    // Raw text in HTML content holds `htmlmin:ignore` placeholders as text, passing SVGO as a token
    const ignoreTokens = uidIgnore
      ? svgRawTexts.flatMap((text, index) => text.includes(uidIgnore) ? ['/*!' + uidSVGRawText + index + '*/'] : [])
      : [];
    const optimized = await Promise.all(svgBlocks.map(async ({ start, end, keepsTypes, keepsWritten, keepsDelimiters }) => {
      const source = buffer.slice(start, end).join('');
      // `htmlmin:ignore` placeholders are comments, which SVGO drops with what they stand for.
      // (Keeping them, or lifting the markup out and dropping it back in, wouldn’t be safe,
      // either: SVGO may move or remove what surrounds them, and it can’t see what they hold,
      // like references to IDs and definitions it then removes or renames.)
      if (uidIgnore && (source.includes(uidIgnore) || ignoreTokens.some((token) => source.includes(token)))) {
        options.log('Skipping SVGO for an `svg` element holding `htmlmin:ignore` markup, which SVGO would drop');
        return null;
      }
      if (keepsWritten) {
        options.log('Skipping SVGO for an `svg` element holding a custom fragment or `htmlmin:ignore` block with quotes, or a `style` attribute that depends on whitespace, which SVGO could break');
        return null;
      }
      // @@ Keep configured SVGO plugins running (e.g., `removeScripts`)?
      if (keepsTypes && options.usesSVGO) {
        options.log('Skipping SVGO for an `svg` element holding a `style` or `script` element that SVGO would change');
        return null;
      }
      if (!keepsDelimiters) {
        const result = await minifySVG(source);
        // Also from CSS escapes, and by removing what separates text
        if (typeof result !== 'string' || !formsTemplateCodeSVG(source, result, options.delimiters)) return result;
      }
      options.log('Skipping SVGO for an `svg` element holding escaped text, which SVGO would turn into template code');
      return null;
    }));
    for (let i = svgBlocks.length - 1; i >= 0; i--) {
      const block = svgBlocks[i];
      const result = optimized[i];
      if (block && result != null) {
        output.replaceRange(block.start, block.end, result);
      }
    }
  }
  // Also where an SVG left open never reached SVGO
  if (svgRawTexts.length) {
    for (let i = 0; i < buffer.length; i++) {
      const segment = /** @type {string} */ (buffer[i]);
      const restored = restoreSVGRawText(segment);
      if (restored !== segment) output.set(i, restored);
    }
  }

  if (options.removeOptionalTags) {
    // `<html>` may be omitted if first thing inside is not a comment
    // `<head>` or `<body>` may be omitted if empty
    if (topLevelElements.has(optionalStartTag)) {
      removeStartTag();
    }
    // Except for `</dt>` or `</thead>`, end tags may be omitted if no more content in parent;
    // whitespace kept at the end of partial markup follows the tag, which then stays
    if (optionalEndTag && optionalEndTagEmitted && !trailingElements.has(optionalEndTag) &&
        !(keepsEdges && !RE_END_TAG.test(buffer[output.skipRun(output.runEmpty, buffer.length - 1)] ?? ''))) {
      removeEndTag();
    }
  }
  // Collapsing also trims whitespace before trailing inline end tags; trimming the output
  // catches what it leaves at either end, like a space after a removed leading comment
  if (options.collapseWhitespace && !keepsEdges && !restKept) {
    squashTrailingWhitespace('br');
  }
  trimOutputWhitespace();

  return joinResultSegments(buffer, bufferTags ?? [], markers, options, restKept, uidPattern
    ? function (/** @type {string} */ str) {
      return str.replace(/** @type {RegExp} */ (uidPattern), function (/** @type {string} */ match, /** @type {string} */ prefix, /** @type {string} */ index, /** @type {string} */ suffix, /** @type {number} */ offset, /** @type {string} */ string) {
        const chunks = ignoredCustomMarkupChunks[+index];
        if (!chunks) {
          return match;
        }
        const leading = chunks[1] ?? '';
        const trailing = chunks[2] ?? '';
        const fragment = delimitFragment(+index, chunks[0].slice(leading.length, chunks[0].length - trailing.length));
        const end = offset + match.length;
        const inCode = customMarkupInCode.has(+index);
        if (inCode || (customMarkupVerbatim.has(+index) && options.collapseWhitespace)) {
          const trim = !inCode && Boolean(options.trimCustomFragments);
          return (!inCode && prefix ? restorePrefix(prefix, leading) : restoreVerbatimFragmentSide(prefix, leading, trim, true)) +
            fragment +
            (!inCode && suffix ? restoreSuffix(suffix, trailing, string, end) : restoreVerbatimFragmentSide(suffix, trailing, trim, false));
        }
        if (!options.collapseWhitespace) {
          return restorePrefix(prefix, leading) + fragment + restoreSuffix(suffix, trailing, string, end);
        }
        const inTag = customMarkupInTags.has(+index);
        const keep = inTag || !options.trimCustomFragments;
        // The padding tabs are whitespace to the minifier, so where one is gone, the
        // minifier removed the whitespace, which makes it safe to trim
        const trimLeading = !keep && prefix === '';
        const trimTrailing = inTag ? string.charCodeAt(end) === 62 /* > */ : !keep && suffix === '';
        return restoreFragmentSide(prefix.replace(RE_TAB_END, '') + leading, trimLeading, true) +
          fragment +
          restoreFragmentSide(unpadSuffix(suffix, string, end) + trailing, trimTrailing, false);
      });
    }
    : identity, uidIgnore
    ? function (/** @type {string} */ str) {
      return str.replace(new RegExp('<!--' + uidIgnore + '([0-9]+)-->', 'g'), function (/** @type {string} */ _match, /** @type {string} */ index) {
        return ignoredMarkupChunks[+index] ?? '';
      });
    }
    : identity, escapeExtendingText);
}

/**
 * Escape the first character of text, unless that’s part of markup or a reference,
 * or a character that a numeric reference would change (NUL, most C1 controls,
 * and lone surrogates)
 * @param {string} text
 */
function escapeStart(text) {
  return text.replace(/^(\s*)([^\s<>&"'`\0\x80\x82-\x8c\x8e\x91-\x9c\x9e\x9f\p{Cs}])/u, (_match, space, char) => `${space}&#${char.codePointAt(0)};`);
}

/**
 * @param {string[]} results
 * @param {boolean[]} resultTags Whether each result belongs to a start or end tag
 * @param {string[]} markers Custom fragment and `htmlmin:ignore` placeholder markers
 * @param {ProcessedOptions} options
 * @param {boolean} keepsEnd - Whether whitespace at the end stays
 * @param {Function} restoreCustom
 * @param {Function} restoreIgnore
 * @param {(text: string) => string} escapeExtendingText
 */
function joinResultSegments(results, resultTags, markers, options, keepsEnd, restoreCustom, restoreIgnore, escapeExtendingText) {
  let str;
  const maxLineLength = options.maxLineLength;

  if (maxLineLength) {
    // Whitespace in tags is the only whitespace that can’t change the output, so lines break
    // there alone—in place of the space between attributes, or right before a tag’s `>`
    const noNewlinesBeforeTagClose = options.noNewlinesBeforeTagClose;
    /** @type {string[]} */
    const lines = [];
    let lineLength = 0;
    // Output since the last break opportunity, and what that opportunity is when not taken;
    // fragments are restored by chunk, as whitespace around them decides how they come back
    let chunk = '';
    /** @type {string | null} */
    let separator = null;
    const flush = (/** @type {string | null} */ nextSeparator) => {
      chunk = escapeExtendingText(restoreIgnore(restoreCustom(chunk)));
      const newline = chunk.indexOf('\n');
      const head = newline < 0 ? chunk.length : newline;
      // A line already too long gains nothing from moving a `>` that ends a line of its own
      const isUseless = separator === '' && head === 1 && lineLength > maxLineLength;
      if (separator !== null) {
        if (lineLength > 0 && lineLength + separator.length + head > maxLineLength && !isUseless) {
          lines.push('\n');
          lineLength = 0;
        } else if (separator) {
          lines.push(separator);
          lineLength += separator.length;
        }
      }
      lines.push(chunk);
      lineLength = newline < 0 ? lineLength + chunk.length : chunk.length - chunk.lastIndexOf('\n') - 1;
      chunk = '';
      separator = nextSeparator;
    };
    for (let index = 0; index < results.length; index++) {
      const result = results[index] ?? '';
      if (!resultTags[index]) {
        chunk += result;
      } else if (markers.length && markers.some(marker => result.includes(marker))) {
        // Whitespace next to a fragment stays as is, as it may belong to it
        if (!chunk && separator !== null) {
          chunk = separator;
          separator = null;
        }
        chunk += result;
      } else if (result.charCodeAt(result.length - 1) === 32 /* space */) {
        chunk += result.slice(0, -1);
        flush(' ');
      } else if (result.charCodeAt(result.length - 1) === 62 /* > */ &&
          result.charCodeAt(result.length - 2) !== 47 /* / */ &&
          !(noNewlinesBeforeTagClose && result.startsWith('</'))) {
        chunk += result.slice(0, -1);
        flush('');
        chunk = '>';
      } else {
        chunk += result;
      }
    }
    flush(null);
    str = lines.join('');
  } else {
    str = escapeExtendingText(restoreIgnore(restoreCustom(results.join(''))));
  }
  if (!options.collapseWhitespace) {
    return str;
  }
  const trims = !keepsEdgeWhitespace(options);
  return collapseWhitespace(str, options, trims, trims && !keepsEnd, false, keepsEnd);
}

/**
 * Initialize minification caches with configurable sizes.
 *
 * Important behavior notes:
 * - Caches are created on the first `minify()` call and persist for the lifetime of the process
 * - Cache sizes are locked after first initialization—subsequent calls use the same caches
 *   even if different `cacheCSS`/`cacheJS`/`cacheSVG` options are provided
 * - Invalid values (NaN, Infinity, negative) fall back to the default size (500)
 */
/**
 * @param {MinifierOptions} options
 * @returns {{cssMinifyCache: LRU, jsMinifyCache: LRU, svgMinifyCache: LRU}}
 */
function initCaches(options) {
  if (!cssMinifyCache || !jsMinifyCache || !svgMinifyCache) {
    const defaultSize = 500;

    // Precedence: Options > env > default; non-finite and negative sizes fall back to the default
    const cacheSize = (/** @type {number | undefined} */ option, /** @type {string | undefined} */ envVar) => {
      const size = option !== undefined ? option : (envVar !== undefined ? Number(envVar) : defaultSize);
      return Number.isFinite(size) && size >= 0 ? Math.floor(size) : defaultSize;
    };

    cssMinifyCache = new LRU(cacheSize(options.cacheCSS, process.env.HM_CACHE_CSS));
    jsMinifyCache = new LRU(cacheSize(options.cacheJS, process.env.HM_CACHE_JS));
    svgMinifyCache = new LRU(cacheSize(options.cacheSVG, process.env.HM_CACHE_SVG));
  }

  return { cssMinifyCache, jsMinifyCache, svgMinifyCache };
}

/**
 * Get hit/miss statistics for the CSS, JavaScript, and SVG minification caches.
 *
 * Each cache is created lazily on the first `minify()` call (see `initCaches`); before
 * that first call, or for a cache never exercised (e.g., `minifyCSS` disabled), its
 * entry reports all-zero stats.
 *
 * @returns {{ css: CacheStats, js: CacheStats, svg: CacheStats }}
 */
export function getCacheStats() {
  return {
    css: cacheStatsOrEmpty(cssMinifyCache),
    js: cacheStatsOrEmpty(jsMinifyCache),
    svg: cacheStatsOrEmpty(svgMinifyCache)
  };
}

// Memoized options processing: Batch runs pass one options object to many `minify()` calls, and
// processing it (regex parsing, closures, option signatures) is expensive. The cache is keyed on
// the object and checked against a deep snapshot, so mutating a reused object, nested values
// included, still triggers reprocessing. Each call works on a shallow copy, as `minifyHTML`
// reassigns top-level keys (wrapped minifiers, sorters, UID comment patterns) per call.
/** @type {MinifierOptions} */
const EMPTY_OPTIONS = {};
/** @type {WeakMap<object, {snapshot: unknown, processed: ProcessedOptions}>} */
const processedOptionsCache = new WeakMap();

// A “plain” value is an array or plain object, which the snapshot copies and
// compares structurally; anything else (functions, RegExps, class instances)
// is kept and compared by identity—a false mismatch merely reprocesses
/** @param {unknown} value */
function isPlainValue(value) {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Budget for `snapshotValue`: Bounds the work spent on pathological options
// objects; when the budget runs out, the object isn’t memoized and falls
// back to per-call processing
const SNAPSHOT_MAX_NODES = 1024;
const SNAPSHOT_UNSAFE = Symbol('snapshot-unsafe');
// Skipped memoization is fail-safe but silent—warn once per process
let snapshotBudgetWarned = false;

/**
 * @param {unknown} value
 * @param {{budget: number}} state
 * @returns {unknown} The copy, or `SNAPSHOT_UNSAFE` once the budget is exhausted
 */
function snapshotValue(value, state) {
  if (!isPlainValue(value)) return value;
  if (--state.budget < 0) return SNAPSHOT_UNSAFE;
  if (Array.isArray(value)) {
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const child = snapshotValue(value[i], state);
      if (child === SNAPSHOT_UNSAFE) return SNAPSHOT_UNSAFE;
      copy[i] = child;
    }
    return copy;
  }
  /** @type {Record<string, unknown>} */
  const copy = {};
  const source = /** @type {Record<string, unknown>} */ (value);
  for (const key of Object.keys(source)) {
    const child = snapshotValue(source[key], state);
    if (child === SNAPSHOT_UNSAFE) return SNAPSHOT_UNSAFE;
    copy[key] = child;
  }
  return copy;
}

/**
 * @param {unknown} snapshot
 * @param {unknown} current
 * @returns {boolean}
 */
function valueUnchanged(snapshot, current) {
  if (snapshot === current) return true;
  if (!isPlainValue(snapshot) || !isPlainValue(current)) return false;
  if (Array.isArray(snapshot)) {
    if (!Array.isArray(current) || snapshot.length !== current.length) return false;
    for (let i = 0; i < snapshot.length; i++) {
      if (!valueUnchanged(snapshot[i], current[i])) return false;
    }
    return true;
  }
  if (Array.isArray(current)) return false;
  const snapshotObj = /** @type {Record<string, unknown>} */ (snapshot);
  const currentObj = /** @type {Record<string, unknown>} */ (current);
  const snapshotKeys = Object.keys(snapshotObj);
  if (snapshotKeys.length !== Object.keys(currentObj).length) return false;
  for (const key of snapshotKeys) {
    if (!Object.hasOwn(currentObj, key) || !valueUnchanged(snapshotObj[key], currentObj[key])) {
      return false;
    }
  }
  return true;
}

/**
 * @param {string} value
 * @param {MinifierOptions} [options]
 * @returns {Promise<string>}
 */
export const minify = async function (value, options) {
  const start = Date.now();

  const inputOptions = options || EMPTY_OPTIONS;

  const caches = initCaches(inputOptions);

  // WeakMap keys must be objects
  const canMemoize = typeof inputOptions === 'object' && inputOptions !== null;
  const cached = canMemoize ? processedOptionsCache.get(inputOptions) : undefined;
  /** @type {ProcessedOptions} */
  let processedBase;
  // `valueUnchanged` needs no budget of its own: Recursion is bounded by the
  // stored snapshot, which is a finite tree of at most `SNAPSHOT_MAX_NODES`
  //
  // Note: The comparison takes about 8% of a call on tiny documents; only options
  // known never to change (e.g., deeply frozen ones) could skip it
  if (cached && valueUnchanged(cached.snapshot, inputOptions)) {
    processedBase = cached.processed;
  } else {
    processedBase = processOptions(inputOptions, {
      getLightningCSS,
      getTerser,
      getSwc,
      getSvgo,
      cssMinifyCache: caches.cssMinifyCache,
      jsMinifyCache: caches.jsMinifyCache,
      svgMinifyCache: caches.svgMinifyCache
    });
    if (canMemoize) {
      const snapshot = snapshotValue(inputOptions, { budget: SNAPSHOT_MAX_NODES });
      if (snapshot !== SNAPSHOT_UNSAFE) {
        processedOptionsCache.set(inputOptions, { snapshot, processed: processedBase });
      } else if (!snapshotBudgetWarned) {
        snapshotBudgetWarned = true;
        const warn = typeof inputOptions.log === 'function' ? inputOptions.log : console.warn;
        warn('HTML Minifier: Options object exceeds the memoization complexity limit; options will be processed on every call');
      }
    }
  }
  // Warnings are deduplicated per document, so the state has to live on the per-call
  // copy; the `minifyCSS` closure hangs off the memoized base, shared across calls
  /** @type {NonNullable<ProcessedOptions['cssContext']>} */
  const cssContext = { warned: new Set() };
  // Whether the document holds a `base` element, looked up in it on the first `target=_self`
  /** @type {NonNullable<ProcessedOptions['baseState']>} */
  const baseState = { hasBase: undefined, source: value };
  // Work on a shallow copy so per-call reassignments don’t reach the cached base.
  // The per-document state is part of the copy from the start, as properties added
  // to it later slow down every option lookup; so are the keys of the SVG and MathML
  // contexts, so that their copies share its shape.
  const processedOptions = /** @type {ProcessedOptions} */ ({
    ...processedBase,
    cssContext,
    baseState,
    // As EJS and others write it; also goes for `srcdoc` content, which is part of the template
    holdsTemplateCode: value.includes('<%'),
    insideForeignContent: false,
    insideSrcdoc: false,
    insideSVG: false,
    keepClosingSlashHTML: undefined,
    namespaceForeign: undefined,
    nameParent: undefined,
    optionsParent: undefined
  });

  // Unused-CSS removal needs the whole document’s symbols before the first `style` element is
  // minified, so they are collected upfront from the raw input—where there’s a style sheet at all
  if (processedOptions.removeUnusedCSS && RE_STYLE_ELEMENT.test(value)) {
    Object.assign(cssContext, collectUsage(
      value,
      processedOptions.removeUnusedCSS.scripts,
      value.indexOf('&') !== -1
        ? /** @type {(text: string) => string} */ (await getDecodeHTML())
        : undefined,
      // Where the mode is unknown, it may be quirks mode
      findDocumentMode(value, processedOptions.useShortDoctype) !== 'no-quirks'
    ));
  }

  const result = await minifyHTML(value, processedOptions);

  processedOptions.log('minified in: ' + (Date.now() - start) + 'ms');
  return result;
};

export {
  countTokens,
  presets,
  getPreset,
  getPresetNames
};

export default {
  minify,
  countTokens,
  presets,
  getPreset,
  getPresetNames,
  getCacheStats
};