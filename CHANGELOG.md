# Changelog

As of version 5.0.0, all notable changes to HTML Minifier (HM) are documented in this file, which is (mostly) AI-generated and (always) human-edited. Dependency updates may or may not be called out specifically.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

* Fixed whitespace next to template blocks getting lost where removing or decoding markup puts it there, which could join words
  - This affected tabs next to removed comments and empty elements, and tabs written as character references (e.g., with `removeComments`, `<%= a %><!--x-->⇥b` became `<%= a %>b`, where `⇥` is a tab)
  - It also affected other whitespace where the template block had some of its own, and in elements like `pre` and `textarea` with `collapseWhitespace` and `decodeEntities`

## [5.8.10] - 2027-01-02

### Fixed

* Fixed denial of service through deeply nested classes with `minifyJS` (part of the comprehensive preset) and Terser, its default engine, which took exponential time (e.g., 5 seconds for 21 classes extending each other inline, in less than 400 bytes, and twice that with each further one) ([GHSA-4qm4-2jrc-xm5x](https://github.com/j9t/html-minifier/security/advisories/GHSA-4qm4-2jrc-xm5x)); [GHSA-mm86-qmwr-2xc8](https://github.com/j9t/html-minifier/security/advisories/GHSA-mm86-qmwr-2xc8) had only considered SWC
  - Scripts and event handlers with more than 8 levels of classes in `extends` clauses, computed keys, static fields, or static blocks are now left as written, or throw an error when `continueOnMinifyError` is `false`; with SWC, this now includes the latter three, too
  - Scripts that contain more than 8 classes are now parsed to check this; those that can’t be parsed (e.g., as they use syntax that isn’t standard yet) are left as written, too
* Fixed escaped or separated text turning into template code where it follows a template block that `ignoreCustomFragments` covers, and extends it (e.g., with the documented patterns, `@&#40;a)` became `@(a)` for Razor, and `$a&#46;b` became `$a.b` for Velocity) ([GHSA-6j7p-9mq6-973x](https://github.com/j9t/html-minifier/security/advisories/GHSA-6j7p-9mq6-973x)—thanks [@QaisCyber](https://github.com/QaisCyber))
  - In text and attribute values, such text now stays escaped; scripts and style sheets are left as written
* Fixed `minifyJS` naming variables differently each time in scripts that hold template blocks, so that output wasn’t reproducible, and changed when minified again

## [5.8.9] - 2027-01-01

### Fixed

* Fixed cross-site scripting through `htmlmin:ignore` comments being removed where browsers read them as text or as the end of a tag—in attribute values (e.g., `java<!-- htmlmin:ignore --><!-- htmlmin:ignore -->script:`), template blocks, CDATA sections, and processing instructions—by default ([GHSA-9w23-wr4f-xc7f](https://github.com/j9t/html-minifier/security/advisories/GHSA-9w23-wr4f-xc7f)—thanks [@prateek-0490](https://github.com/prateek-0490))
  - The comments now stay in `type`, `rel`, `srcdoc`, and similar attributes, around what would be a `javascript:` URL without them, and in template blocks
  - They also stay where removing them would form an opening delimiter that `ignoreCustomFragments` covers (e.g., `{<!-- htmlmin:ignore --><!-- htmlmin:ignore -->{ a }}`)
  - The same goes for values in tags that hold a template block, whose `>` was taken for the end of the tag (e.g., `<!-- htmlmin:ignore --><a <%= a %> href="<!-- htmlmin:ignore -->javascript:`)
  - And for what follows `<![CDATA[` in SVG and MathML where a template block before it holds HTML, as it then isn’t clear whether browsers read a CDATA section (e.g., `<math><% <h1> %><![CDATA[>`)
* Fixed cross-site scripting through `svg` and `math` tags that an `htmlmin:ignore` block opens and a template block closes (or the other way around), by default, as what the template block holds may not be there once rendered
* Fixed denial of service with `collapseWhitespace` (part of all presets) through text in thousands of parts, as with no-break spaces between comments under `removeComments`, or `<` characters under `continueOnParseError`, which took quadratic time (seconds for 64 KB) ([GHSA-x23r-q6m8-h46q](https://github.com/j9t/html-minifier/security/advisories/GHSA-x23r-q6m8-h46q)—thanks [@tenkai515](https://github.com/tenkai515))
* Fixed `minifyCSS` applying CSS in `style` and `media` attributes that browsers ignored before, as it’s in or behind braces (e.g., `color:red}*{position:fixed`) (thanks [@prateek-0490](https://github.com/prateek-0490)); such values are now left as written
* Fixed `minifyCSS` adding a `}` to `style` attributes that end in an unclosed string or URL, or an escape (e.g., `--a:'b` became `--a:"b}"`)
* Fixed `minifySVG` changing whitespace in `style` attributes that CSS depends on, in strings and after escapes, which could apply declarations that browsers ignored before; such `svg` elements now skip SVGO
* Fixed `collapseAttributeWhitespace` trimming `type` on `input` and `button` elements, which could turn text fields into buttons (e.g., `<input type=" image">`, which browsers read as a text field)
* Fixed the caches for minified CSS, JavaScript, SVG, and URLs growing to gigabytes in long-running processes that minify many large style sheets, scripts, or URLs; they’re now limited by size, too

## [5.8.8] - 2027-01-01

### Fixed

* Fixed cross-site scripting through `selfCloseForeignElements` with `removeAttributeQuotes` (both part of the comprehensive preset) writing the slash right after unquoted values that hold characters like no-break spaces (e.g., `<math title=a b/>`), so that browsers read it as part of the value, and left the element open ([GHSA-9j8r-x4jf-5r3j](https://github.com/j9t/html-minifier/security/advisories/GHSA-9j8r-x4jf-5r3j)—thanks [@tenkai515](https://github.com/tenkai515))
* Fixed cache poisoning with `minifyCSS`, `minifyJS`, and `minifySVG`, where a document could be crafted to replace style sheets, scripts, and SVGs longer than 2,048 characters in other documents minified by the same process ([GHSA-hmx2-9qxx-r9f8](https://github.com/j9t/html-minifier/security/advisories/GHSA-hmx2-9qxx-r9f8)—thanks [@tenkai515](https://github.com/tenkai515))
  - Caches now identify content by the content itself instead of a hash, which takes more memory; `cacheCSS`, `cacheJS`, and `cacheSVG` limit it
* Fixed denial of service through end tags without start tags (e.g., thousands of `</p>`) with `collapseWhitespace`, which took quadratic time (seconds for 64 KB) ([GHSA-f57q-3537-6cvj](https://github.com/j9t/html-minifier/security/advisories/GHSA-f57q-3537-6cvj)—thanks [@m0nk3ygod](https://github.com/m0nk3ygod) as well as [@tenkai515](https://github.com/tenkai515))
* Fixed the same denial of service where the end tags follow text that keeps its trailing whitespace (e.g., with `conservativeCollapse`, or after a no-break space) ([GHSA-53g3-357c-rh4j](https://github.com/j9t/html-minifier/security/advisories/GHSA-53g3-357c-rh4j)—thanks [@SarahAHA121](https://github.com/SarahAHA121))
* Fixed cross-site scripting through `<![` blocks (e.g., `<![>` or, in HTML, `<![CDATA[a>b]]>`), which were read up to the next `]>` instead of the first `>`, as browsers do, by default ([GHSA-hgwp-3486-w4xh](https://github.com/j9t/html-minifier/security/advisories/GHSA-hgwp-3486-w4xh)—thanks [@tenkai515](https://github.com/tenkai515))
  - `<![ … >` blocks without a `]>` after them are no parse errors anymore
  - With `<![CDATA[` behind template or `htmlmin:ignore` blocks that hold `svg` or `math` tags, the rest of the markup is now left as written
* Fixed `decodeEntities`, `minifyCSS`, `minifyJS`, and `minifySVG` removing or escaping the `<![CDATA[` of sections in SVG and MathML that hold template or `htmlmin:ignore` blocks, which turned what’s in these blocks into markup
* Fixed `htmlmin:ignore` comments being removed where they end a tag that holds a template block (e.g., `<p <%= a %> <!-- htmlmin:ignore -->`), which turned the text after them into attributes
* Fixed `mergeScripts` merging SVG scripts with CDATA sections or character references that are kept as written, which could make code run in strict mode, no longer do so, or not run at all
* Fixed `minifySVG` merging `style` elements within an SVG, which could drop an `@import`, apply CSS regardless of its `media` attribute (also with a single `style` element), let an unclosed rule swallow the CSS after it, and move CSS without a `nonce` to an element with one (if you set SVGO `plugins` of your own, add `mergeStyles: false`)
* Fixed `collapseAttributeWhitespace` (part of the comprehensive preset) changing whitespace in `style` attributes that CSS depends on, in strings (e.g., a line break, which ends them) and after escapes (e.g., `\70  osition:fixed`), which could apply declarations that browsers ignored before (thanks [@prateek-0490](https://github.com/prateek-0490))
  - The same goes for trimming `style` attributes that end in an unclosed string or URL, or an escape, by default

## [5.8.7] - 2027-01-01

### Fixed

* Fixed cross-site scripting through template blocks (e.g., `<% … %>`) and `htmlmin:ignore` blocks that hold tags, or stand before a `head` or `frameset`, by default—cases that 5.8.5 missed ([GHSA-3hg3-hhgc-6xp8](https://github.com/j9t/html-minifier/security/advisories/GHSA-3hg3-hhgc-6xp8))
  - The same goes for `svg`, `math`, and `annotation-xml` tags that hold or touch template blocks, `svg` and `math` elements in a `frameset`, a `head` behind an `html` tag with a stray quote (with `continueOnParseError`), and escaped markup in elements like `title` in a `frameset` (with `decodeEntities`)
  - It also goes for elements that `</body>` leaves open, a `form` in an element closed before it (with `includeAutoGeneratedTags` or `removeEmptyElements`), and for MathML that holds an `html` element (with `removeOptionalTags`)
* Fixed cross-site scripting through `removeEmptyElements` removing `template` elements that hold table parts, or the first element in a `template` ([GHSA-w728-gjgh-qgv9](https://github.com/j9t/html-minifier/security/advisories/GHSA-w728-gjgh-qgv9))
* Fixed cross-site scripting through `keepClosingSlash` reading elements like `<textarea/>` and `<table/>` as closed, which browsers leave open ([GHSA-2jmw-f555-6j46](https://github.com/j9t/html-minifier/security/advisories/GHSA-2jmw-f555-6j46)); where that makes a difference, the rest of the markup is now left as written
* Fixed denial of service through `sortAttributes` and `sortClassNames`, which took quadratic time on tags with thousands of attributes or class names (seconds for 20 KB), and failed with a stack overflow beyond that ([GHSA-f4pp-w7xq-hvv7](https://github.com/j9t/html-minifier/security/advisories/GHSA-f4pp-w7xq-hvv7))
  - Names that differ in very many ways between tags may now be left unsorted, and attributes or class names that are repeated in a tag may be sorted differently
* Fixed `template` elements that hold table parts (e.g., `<template><tr>…</tr></template>`) losing their end tag in table cells, by default, which hid the content after the table
* Fixed `decodeEntities` replacing `htmlmin:ignore` blocks with an internal placeholder in `title` and `textarea` elements within SVG and MathML text (e.g., in `desc`)
* Fixed `minifySVG` with `removeOptionalTags` removing the start tag of an `svg` element that comes first in `body` (e.g., `<body><svg></svg></body>` became `<body></svg>`)
* Fixed `maxLineLength` with `collapseWhitespace` removing the space before an attribute if a stray end tag followed (e.g., `a <b title="c"></i>d</b>` became `a <btitle="c"> d</b>`)
* Fixed `minifySVG` adding `=""` to template blocks between attributes (e.g., `<svg <%= attrs %>>` became `<svg <%= attrs %>="">`)

### Added

* Added a development-only check that minifies random markup, `npm run test:random`

## [5.8.6] - 2026-12-31

### Fixed

* Fixed denial of service through deeply nested CSS with `minifyCSS`, which crashed the process (e.g., thousands of nested rules, selector functions, or media conditions) or took exponential time (e.g., 30 nested `calc()` functions) in Lightning CSS ([GHSA-xpgw-c937-v494](https://github.com/j9t/html-minifier/security/advisories/GHSA-xpgw-c937-v494)—thanks [@Tenguu0](https://github.com/Tenguu0))
  - Style sheets and `style` and `media` attributes with more than 100 levels of nesting, or more than 8 levels of math functions or `light-dark()`, are now left as written, or throw an error when `continueOnMinifyError` is `false`
* Fixed denial of service through deeply nested JavaScript with `minifyJS` and `engine: 'swc'`, which crashed the process (thousands of levels) or took exponential time (e.g., 30 classes extending each other inline) in SWC ([GHSA-mm86-qmwr-2xc8](https://github.com/j9t/html-minifier/security/advisories/GHSA-mm86-qmwr-2xc8))
  - Scripts and event handlers with more than 1,000 levels of nesting (fewer for some syntax, like brackets), or more than 8 levels of classes in `extends` clauses, are now left as written, or throw an error when `continueOnMinifyError` is `false`
  - With SWC, scripts longer than 1,000 characters are now parsed to check this, which takes some extra time; those that can’t be parsed (e.g., as they use syntax that isn’t standard yet) are left as written, too

## [5.8.5] - 2026-12-31

### Fixed

* Fixed cross-site scripting through tag names that don’t start with an ASCII letter (e.g., `<_ …>` or `</é …>`), which browsers read as text or comments ([GHSA-w22p-m98m-ggq7](https://github.com/j9t/html-minifier/security/advisories/GHSA-w22p-m98m-ggq7)—thanks [@Farinassi](https://github.com/Farinassi)); these are now parse errors, unless `continueOnParseError` is set
* Fixed cross-site scripting through SVG and MathML content that browsers read differently, and through `noscript`, `noembed`, and `noframes` with their end tag in an attribute, by default ([GHSA-6777-p9r5-x45j](https://github.com/j9t/html-minifier/security/advisories/GHSA-6777-p9r5-x45j)—thanks [@Farinassi](https://github.com/Farinassi))
* Fixed cross-site scripting through template blocks (e.g., `<% … %>`) and `htmlmin:ignore` blocks between attributes, and in text where they open or close elements (e.g., `<% <svg> %>`), by default ([GHSA-7vf8-22h9-rwc8](https://github.com/j9t/html-minifier/security/advisories/GHSA-7vf8-22h9-rwc8)—thanks [@Farinassi](https://github.com/Farinassi))
* Fixed cross-site scripting through stray `head`, `frameset`, `html`, and `body` tags that browsers ignored only for what was removed before them (e.g., `</head><head onfocus=…>`), by default ([GHSA-g47c-q5fg-549p](https://github.com/j9t/html-minifier/security/advisories/GHSA-g47c-q5fg-549p))
* Fixed cross-site scripting through `noscript`, `noembed`, and `noframes` elements that end tags of other elements closed (e.g., `<div><noscript></div></noscript>`), by default (reported independently in [GHSA-3895-4778-7mx2](https://github.com/j9t/html-minifier/security/advisories/GHSA-3895-4778-7mx2)—thanks [@batky-ai](https://github.com/batky-ai))
* Fixed `removeEmptyElements` deleting elements that only hold an `htmlmin:ignore` block, with the block
* Fixed `removeOptionalTags` with `selfCloseForeignElements` deleting markup before elements in SVG and MathML that share their names with HTML elements (e.g., `option`)

## [5.8.4] - 2026-12-31

### Fixed

* Fixed cross-site scripting through `minifySVG` writing empty HTML elements within `svg` elements without their end tags (e.g., `<textarea></textarea>` in `foreignObject` became `<textarea/>`), which had browsers read the markup after them as their content ([GHSA-xwrh-r569-crmw](https://github.com/j9t/html-minifier/security/advisories/GHSA-xwrh-r569-crmw))
* Fixed `minifySVG` breaking HTML `style` and `script` elements in `desc`, `title`, `foreignObject`, and MathML text elements within `svg` elements, by writing their content as XML (e.g., `content:"x"` became `content:&quot;x&quot;`, and `b>i{…}` became `<![CDATA[b>i{…}]]>`)
  - `svg` elements that hold them outside of HTML in `foreignObject` now skip SVGO, which could otherwise merge their style sheets with those of the SVG
  - `mergeScripts` now also reads scripts in `foreignObject` that hold `&` or `<`, which it could merge so that code was lost to a comment, or ran in strict mode
  - Only `minifyCSS` and `minifyJS` now minify them, including in `desc`, `title`, and MathML text elements

## [5.8.3] - 2026-12-30

### Fixed

* Fixed cross-site scripting through CSS escapes that `minifySVG` decoded into markup that ends `style` elements in `desc`, `title`, `foreignObject`, and MathML text elements within `svg` elements ([GHSA-5rh6-f24p-jmm2](https://github.com/j9t/html-minifier/security/advisories/GHSA-5rh6-f24p-jmm2)—thanks [@zachary-satterly](https://github.com/zachary-satterly))

## [5.8.2] - 2026-12-30

### Fixed

* Fixed escaped template syntax in untrusted text turning into template code for more template engines, like Razor, Svelte, Dust, Pug, and Velocity ([GHSA-xxx6-3q67-wrq8](https://github.com/j9t/html-minifier/security/advisories/GHSA-xxx6-3q67-wrq8)—thanks [@watsaps](https://github.com/watsaps))
  - `decodeEntities` now keeps character references that may escape template syntax (e.g., `&#36;` for `$`)
  - **For escaped syntax in scripts, style sheets, JSON, and SVG, set `ignoreCustomFragments`** if you minify untrusted content before a template engine runs (see [“Untrusted Content”](README.md#untrusted-content))
* Fixed `decodeEntities` changing characters in attribute values that hold template delimiters, where a reference without a semicolon came before another one (e.g., `&#123&#49;` became `&#1231`)

### Changed

* Added `ignoreCustomFragments` patterns for Razor, Svelte, Dust, Pug, and Velocity to the documentation, and extended the one for Angular
* Clarified in the documentation and the security policy which template syntax stays escaped

## [5.8.1] - 2026-12-30

### Fixed

* Fixed cross-site scripting through attributes that browsers read differently ([GHSA-x6ww-q363-r3h3](https://github.com/j9t/html-minifier/security/advisories/GHSA-x6ww-q363-r3h3)—thanks [@Farinassi](https://github.com/Farinassi))
* Fixed `continueOnParseError` ending unquoted attribute values at quotes, which browsers read as part of them (e.g., `style=background-image:url('…')`)

## [5.8.0] - 2026-12-30

### Fixed

* Fixed `collapseWhitespace` removing whitespace that has browsers reopen a formatting element around the next block, where another block closed it (e.g., the `a` in `<p><a href="…"><div>a</div> <div>b</div></a></p>`), which left that block outside of the element
* Fixed `removeUnusedCSS` removing rules for elements, classes, and IDs that only event handler attributes name (e.g., `onclick="this.classList.toggle('active')"`), or that scripts write with escapes (e.g., `'\x61ctive'`)
* Fixed `removeUnusedCSS` removing rules in use where the markup that uses them follows something that only looks like a `style` start tag (e.g., `<p title="<style>" class="active">`, or `<!-- <style> -->`)
* Fixed `removeUnusedCSS` taking quadratic time on scripts with unclosed strings that hold many escaped quotes (e.g., `'\'\'\'…`)

### Changed

* Changed `removeUnusedCSS` to also remove selectors for hyphenated attributes the document doesn’t name (e.g., `[data-theme="dark"]`, `[aria-expanded]`); if only external scripts set such attributes, add them to `safelist`
* Changed `minifyCSS` and `removeUnusedCSS` to keep only the rules that contain invalid CSS as written (e.g., `a, {}` or `@media screen and(…)`), instead of the whole style sheet; what’s safe to minify or drop, like a misplaced `@import`, still is, and where a rule can’t be told apart (as when it’s never closed), the whole style sheet still stays as written

## [5.7.0] - 2026-12-29

### Fixed

* Fixed `collapseWhitespace` collapsing line breaks and other whitespace next to custom fragments (`ignoreCustomFragments`) in scripts, style sheets, and attribute values, where the same whitespace stays otherwise
* Fixed `minifyJS` writing line breaks between `return` and a custom fragment, which made functions return nothing
* Fixed `decodeEntities` writing `&amp` without a semicolon in text (e.g., `&amp;copy;` → `&ampcopy;`), which is a parse error
* Fixed `minifyCSS`, `minifyJS`, and `minifyJSON` writing characters that HTML doesn’t allow in place of their escapes (e.g., `"\u0004"`), which are parse errors

### Changed

* Changed `removeEmptyElements` to keep empty elements that others need (`dd`, `dt`, `rp`, `rt`, `summary`, `td`, `th`) or that show something even when empty (`meter`, `optgroup`, `option`, `progress`, `selectedcontent`, `slot`), as removing them could make markup invalid, shift table cells, or drop the placeholder of a `select`
* Improved performance of `sortAttributes` and `sortClassNames`, which now take the frequency of attributes and class names from the source instead of minifying documents twice; this can change the order of attributes and class names
* Improved performance of `minifyJS` where scripts repeat, and of `removeUnusedCSS` where pages share style sheets
* Moved the output buffer and what goes by position in it into a module of its own

## [5.6.5] - 2026-12-28

### Fixed

* Fixed cross-site scripting through closing template delimiters (`%>`) that minification forms in untrusted text and attribute values, and that EJS removes even without an opening one, with `decodeEntities`, `minifyCSS`, `minifyJS`, `minifyJSON`, `minifySVG`, and `removeAttributeQuotes`, and where what separates their characters is removed ([GHSA-83jv-p6jp-3v33](https://github.com/j9t/html-minifier/security/advisories/GHSA-83jv-p6jp-3v33)); escaped delimiters now stay escaped
  - In files that contain `<%`, tags that would end in `%>` are now written with a space, as when `removeAttributeQuotes` turns `<p style="width:50%">` into `<p style=width:50% >`
* Fixed `minifySVG` removing valid attributes that SVGO doesn’t know, which broke links and more—including `href`, `rel`, `referrerpolicy`, and `download` on `a`; `href` on animation elements; `lang`; `pathLength` on basic shapes; `crossorigin`; `nonce`; and event handlers like `onkeydown`
  - Links using `xlink:href` kept working, but lost `rel="noreferrer"` and `referrerpolicy`, so that browsers sent a referrer; if you rely on these, minify affected pages again
  - If you pass your own SVGO `plugins`, set `unknownAttrs: false` for `removeUnknownsAndDefaults` to keep these attributes, too
* Fixed `minifyCSS`, `minifyJS`, and `minifyJSON` losing `htmlmin:ignore` blocks in style sheets, scripts, and event handlers, leaving internal placeholders in the output or dropping code after a block; the code around a block is minified where that’s safe, as with blocks in strings, and otherwise kept as written and reported through `log`
* Fixed `minifyJS` computing values from the placeholders of custom fragments, which could remove code (e.g., all of `if ("<?= $a ?>" === "1") { … }`) or change values (e.g., `"<?= $a ?>".length`); in scripts and event handlers with custom fragments, Terser now runs with `evaluate: false` and `quote_style: 3` (so that code with fragments in single quotes is now minified, too), and SWC with `compress: false`
* Fixed `minifyCSS` moving declarations with custom fragments in their property names before others, which could then override them (e.g., `margin: 0; margin-<?= $side ?>: 1px`); CSS with such declarations is now kept as written
* Fixed `minifyJS` keeping scripts with custom fragments as written when a string shortly before a fragment’s held an escape, as with Terser’s `ascii_only`

## [5.6.4] - 2026-12-28

### Fixed

* Fixed escaped template delimiters in untrusted text (e.g., `&lt;%`, `\x3c%`, or `&#123;&#123;`) turning into template code, with `decodeEntities`, `minifyCSS`, `minifyJS`, `minifyJSON`, `minifySVG`, `processScripts`, and minified `srcdoc` attributes ([GHSA-fqqw-8w82-9whr](https://github.com/j9t/html-minifier/security/advisories/GHSA-fqqw-8w82-9whr)); these delimiters now stay escaped
  - Fixed the same for delimiters that only form when strings are joined, or whitespace, comments, or empty elements in them removed

## [5.6.3] - 2026-12-27

### Fixed

* Fixed the encoding of ampersands in attribute values with `minifyCSS` and `minifyJS` ([GHSA-xj2w-hgmw-33h3](https://github.com/j9t/html-minifier/security/advisories/GHSA-xj2w-hgmw-33h3)—thanks [@Jobzakung](https://github.com/Jobzakung)); `style` attributes that hold character references are now decoded before minification
  - `style` and event handler attributes in which an escaped ampersand directly precedes a custom fragment (e.g., `&amp;<?= $a ?>`) or `htmlmin:ignore` block are now kept as written
  - Functions passed to `minifyCSS` and `minifyJS` need to return code for attributes unescaped (e.g., `"`, not `&quot;`), as what they return is now always escaped
* Fixed `style` attributes losing empty custom properties (e.g., `style="--x:"`), by default
* Fixed `collapseNoBreakSpaces` taking quadratic time on long whitespace in text before `<html>`, or where a custom `canTrimWhitespace` returns `false`

## [5.6.2] - 2026-12-26

### Fixed

* Fixed cross-site scripting through template delimiters (e.g., `<%` and `%>`) and `htmlmin:ignore` comments in untrusted attribute values and scripts, by default ([GHSA-xwg2-h89f-j6f4](https://github.com/j9t/html-minifier/security/advisories/GHSA-xwg2-h89f-j6f4)—thanks [@Kr1shna4garwal](https://github.com/Kr1shna4garwal))
  - Fixed custom fragments (`ignoreCustomFragments`) and `htmlmin:ignore` blocks that start in one value and end in another hiding the markup between them; where browsers read the markup differently, everything from there on is now kept as written, and reported through `log`
  - Fixed attribute values changing to quotes that a custom fragment or `htmlmin:ignore` block in them holds (e.g., with `quoteCharacter`, `removeAttributeQuotes`, `decodeEntities`, or `minifySVG`)
  - Start tags with custom fragments that hold the quotes of the attribute value they’re in (e.g., `<a href="<%= url("a") %>">`), or any quotes in an unquoted value, are now kept as written, as are `srcdoc` attributes with custom fragments
* Fixed end tags that close elements from behind many open ones (e.g., `</b>` for many `b` elements with many open `div` elements in them) taking quadratic time, by default, and more so with `removeEmptyElements`
* Fixed `removeEmptyElements` removing empty elements whose `src`, `srcdoc`, `data`, or `code` attributes are written in uppercase or mixed case (e.g., `<script SRC="a.js"></script>`)
* Fixed `removeUnusedCSS` removing rules in use on pages in quirks mode, where browsers match classes and IDs regardless of ASCII case (e.g., `.Menu` for `class="menu"`); without a doctype, where the mode is unknown, such rules are now kept, too
* Fixed `removeUnusedCSS` ignoring safelisted element names that the style sheet writes in different case (e.g., `Dialog` for `safelist: ['dialog']`)
* Fixed `minifySVG` changing how inline SVG renders that CSS outside of the `svg` element styles, like dropping dots, stroke attributes, and default values, scaling strokes, merging paths, and replacing or removing elements that selectors rely on
* Fixed `removeOptionalTags` removing a stray `</p>`, which browsers read as an empty paragraph, in `srcdoc` and with `partialMarkup`—including a `</p>` after a `table` in `srcdoc` with a legacy doctype, which doesn’t set quirks mode there
* Fixed the CLI taking a file name after `--minify-svg` or `--remove-unused-css` as the option’s value instead of as input (e.g., `--minify-svg index.html`)
* Fixed the CLI moving a file name after `--minify-css`, `--minify-js`, or `--minify-urls` behind the other files (e.g., `--minify-css a.html b.html`), which changed the order of the combined output
* Fixed the CLI taking a site URL after `--minify-urls` as input when it ends like a file name (e.g., `--minify-urls=https://example.com/index.html`)

### Changed

* Improved performance by choosing attribute quotes and minifying URLs (`minifyURLs`) with less work
* Removed unreachable code, and simplified attribute lookups and the handling of `htmlmin:ignore` comments

## [5.6.1] - 2026-12-22

The security fixes in this release come from a proactive homemade audit.

### Fixed

* Fixed cross-site scripting through the content of `noscript`, `noframes`, and `noembed` elements ([GHSA-rhj3-8v7v-9x9v](https://github.com/j9t/html-minifier/security/advisories/GHSA-rhj3-8v7v-9x9v))
  - Fixed `decodeEntities`, `minifyCSS`, `minifyJS`, and the minification of `srcdoc` attributes writing character references and escapes they decoded into markup that ends these elements, which affected pages that put untrusted values, though escaped, into them
  - Fixed the handling of these elements when they hold their own end tag within a comment, script, style sheet, or similar—browsers end the element there, so everything from there on is now kept as written, and reported through `log`
* Fixed cross-site scripting through malformed markup that browsers read differently ([GHSA-8qm5-hj8f-2jcg](https://github.com/j9t/html-minifier/security/advisories/GHSA-8qm5-hj8f-2jcg))
  - Fixed `continueOnParseError` joining an unescaped `<` with the text after comments, elements, and tags the minifier removed, which could make that text a tag (e.g., `<<!-- -->img src=x onerror=alert(1)>`)
  - Fixed `continueOnParseError` keeping `<!` that starts neither a comment nor a doctype (e.g., `<!x>`) as text, when browsers read it as a comment up to the next `>`
  - Fixed end tags ending at a `>` in a quoted attribute value with a `<` in it (e.g., `</b a="><img src=x onerror=alert(1)>">`), by default; end tags that are never closed are now kept as written, with everything that follows, and reported through `log`
  - Fixed tag names ending at characters that browsers read as part of them (e.g., `<textarea@x>`, read as `textarea`), by default
  - Fixed `htmlmin:ignore` comments that split a tag (e.g., after its `<`) joining it when removed; such comments now stay, and what they enclose is minified as usual
  - Fixed `continueOnParseError` processing what follows tags, comments, and doctypes that are never closed or can’t be parsed (e.g., `<a title="<img src=x onerror=alert(1)>`, or `<!-- <img src=x onerror=alert(1)>` with `decodeEntities`), which could become tags in the output; everything from there on is now kept as written
* Fixed denial of service through crafted input that took quadratic time to process ([GHSA-8hjf-fpv2-qp3w](https://github.com/j9t/html-minifier/security/advisories/GHSA-8hjf-fpv2-qp3w))
  - Fixed processing time growing quadratically with the length of whitespace (anywhere in the input, by default, including in `srcset`, `style`, and script `type` values), of digits in viewport `meta` elements, of commas in `srcset` values, of no-break spaces (`collapseWhitespace`), of line breaks in scripts starting with `<!--` (`minifyJS`), and of repeated `url(` in CSS (`minifyCSS` with `minifyURLs`)
  - Fixed stray end tags in deeply nested elements (e.g., `</b>` in many open `div` elements) taking quadratic time
  - Fixed `collapseWhitespace` taking quadratic time on deeply nested elements with whitespace before inline end tags, or with `preserveLineBreaks`, and on long runs of elements that don’t render (e.g., `script`)
* Fixed `minifyURLs` breaking URLs with escapes in CSS (e.g., `url(https://example.com/a\(b\).png)`) by reading their backslashes as slashes; such URLs are now kept as written

## [5.6.0] - 2026-12-22

### Fixed

* Fixed `minifyURLs` rewriting URLs into ones that run as scripts or name another host, also by way of character references, which allowed cross-site scripting and open redirects where pages contain untrusted URLs ([GHSA-64vc-xmc6-68xc](https://github.com/j9t/html-minifier/security/advisories/GHSA-64vc-xmc6-68xc)—thanks [@5aranx](https://github.com/5aranx))
* Fixed `processScripts` writing character references and CSS escapes that `decodeEntities` and `minifyCSS` decoded into markup that ends or leaves the element holding the template (which allowed cross-site scripting where templates contain untrusted values); templates like that are now kept as written ([GHSA-w94h-pxwq-2r67](https://github.com/j9t/html-minifier/security/advisories/GHSA-w94h-pxwq-2r67)—thanks [@ooclaar](https://github.com/ooclaar))
* Fixed `mergeScripts` merging scripts with a `"use strict"` directive with scripts without one, which made the latter strict (where code that isn’t may throw) or the former not
* Fixed `collapseWhitespace`, `minifyCSS`, `removeUnusedCSS`, and `mergeStyles` changing style sheets that Angular renders on the server (with `ng-app-id`), which Angular then no longer reused, adding its own copies instead and leaving the originals in place
* Fixed `minifyCSS` dropping valid CSS along with what Lightning CSS can’t parse, like declarations directly in `@scope`, or those before an invalid one (e.g., `color: red; *zoom: 1`); such style sheets and `style` attributes are now kept as written
* Fixed `minifyURLs` breaking links on pages in other directories than the URL it’s given, by making URLs on the same origin root-relative (`/blog/post.html`) rather than relative to that URL (`post.html`), and leaving URLs relative to the page as written; the site’s URL can now be set once for all pages
* Fixed `minifyURLs` writing a login in the site’s URL (e.g., `https://user:pass@example.com/`) into root-relative URLs

### Added

* Added `mergeRemovingIDs` option to let `mergeStyles` and `mergeScripts` merge elements with an `id`, removing the IDs of the elements they merge (e.g., WordPress’s `*-inline-css` style sheets and `*-js-after` scripts); not part of a preset, as scripts may look these elements up by ID

### Changed

* Removed `mergeScripts` from the `comprehensive` preset and the web version’s defaults, and marked it unsafe there—across the backtest corpus, it saved 0.02% before compression and none after (Gzip and Brotli output grew slightly), while an uncaught error in a merged script stops the scripts merged after it
* Clarified that `processScripts` minifies the content of matching `script` elements as HTML, and corrected the web version’s pre-filling the option with `text/html`

## [5.5.3] - 2026-12-08

### Fixed

* Fixed `script` elements with a `type` of only whitespace being treated as JavaScript, when browsers take them as data blocks (thanks [@tonycoder-hub](https://github.com/tonycoder-hub))
* Fixed `script` elements with a padded `module`, `importmap`, or `speculationrules` type (e.g., `type=" module "`) having the type trimmed, which made these data blocks run, and being minified by `minifyJS`
* Fixed `style` elements with a padded or whitespace-only `type` (e.g., `type=" text/css "`) being treated as CSS, when browsers don’t apply them
* Fixed `script` elements without a `type` being treated as JavaScript regardless of their `language`, when browsers take those with another language (e.g., `language="vbscript"`, or a padded `language=" javascript "`) as data blocks
* Fixed `removeDefaultTypeAttributes` removing the `type` of scripts whose `language` would then make them data blocks (e.g., `<script type="text/javascript" language="vbscript">`)
* Fixed `minifySVG` making such style sheets apply and such scripts run within `svg` elements, where SVGO trims `type` values, merges and minifies the style sheets

## [5.5.2] - 2026-12-03

### Fixed

* Fixed `collapseWhitespace` removing line breaks at the end of elements inside `pre` that had more content after them (thanks [@anthonyeleven](https://github.com/anthonyeleven))

### Changed

* Made minification faster by detecting duplicate attributes without building a key array, and by looking up entries in the CSS, JavaScript, and SVG minification caches with one map probe instead of two
* Made parsing documents larger than 20 KB faster by matching attributes in one window of input shared across attributes rather than in a new one for each (except with `customAttrAssign` or `customAttrSurround`)

## [5.5.1] - 2026-12-01

### Fixed

* Fixed `minifyCSS` writing CSS escapes it decoded into markup that ends or leaves `style` elements, which allowed cross-site scripting where pages put untrusted values into CSS-escaped strings ([GHSA-82cr-xv6r-xmmx](https://github.com/j9t/html-minifier/security/advisories/GHSA-82cr-xv6r-xmmx)—thanks [@chrisdpurcell](https://github.com/chrisdpurcell))

## [5.5.0] - 2026-11-30

### Fixed

* Fixed the CLI reporting an unchanged input as saving “-0” bytes

### Added

* Added `countTokens()`, which counts the tokens text takes in OpenAI’s `o200k_base` encoding (GPT-4o and later) exactly as tiktoken does, to measure what minification saves in LLM tokens; the vocabulary (about 2 MB) ships with HM and loads on first use
* Added `--tokens` (`-t`) to the CLI, which adds token savings to the statistics it reports
* Added the change in bytes to the summary the CLI ends directory runs with, and in tokens with `--tokens` (“Processed 114 files: -5,237,021 bytes (-12.8%) · -1,493,175 LLM tokens (-11.2%)”)
* Added token savings to the web version’s status line, counted on _calculate_, which loads the vocabulary, and from then on with each result

### Changed

* Changed the web version to report sizes in bytes rather than characters, and the change rather than savings (“Change: -4 bytes (-26.7%)” rather than “savings: 4 bytes (26.67%)”)
* Changed the CLI to end directory runs with that summary outside terminals, too (e.g., in CI)
* Changed the CLI to sign percentages like the amounts they belong to, minus for what shrank (“1,234 → 892 bytes (-342, -27.7%)”), and to report a dry run’s result as “Change” rather than “Saved” (“Change: -342 bytes (-27.7%)” rather than “Saved: -342 bytes (27.7%)”)
* Changed the CLI to show percentages without trailing zeros (e.g., “25%” rather than “25.0%”) and to set off the list of files it could not process with a blank line

## [5.4.2] - 2026-11-28

### Fixed

* Fixed `removeEmptyElements` with `collapseWhitespace` dropping the space after an empty inline element it removes right after an element that doesn’t render, like a non-empty `script` (e.g., `<p>a<script>1</script><span></span> b</p>` became `<p>a<script>1</script>b</p>`)
* Fixed `collapseWhitespace` keeping whitespace next to `htmlmin:ignore` blocks that start or end with whitespace, which doubled it and changed the output when minified again (e.g., `a <!-- htmlmin:ignore --> x <!-- htmlmin:ignore --> b` became `a  x  b`), including at the edges of `partialMarkup` and, under `trimCustomFragments`, next to custom fragments
* Fixed `minifySVG` dropping `htmlmin:ignore` markup within `svg` elements, along with the markers (e.g., `<svg><!-- htmlmin:ignore --><g id="a"></g><!-- htmlmin:ignore --></svg>` became `<svg/>`); such `svg` elements now skip SVGO

## [5.4.1] - 2026-11-22

### Fixed

* Fixed `minifyJS` breaking scripts where a custom fragment starts a statement after a label or `case` the fragment check missed—after a template literal holding a backtick (``var s = `${"`"}`; l: <?= $x ?>;`` became ``var s="`";b(), <?= $x ?>``), after a label with a non-ASCII name, and after a label within a block (`switch (a) { case 1: { l: <?= $x ?> } }`)—by parsing JavaScript with Acorn rather than reading it by hand
* Fixed `minifyCSS` and `minifyJS` changing the quotes around custom fragments in strings; such code now stays as written
* Fixed `minifyJS` doubling whitespace next to custom fragments in strings that Terser escapes (e.g., a tab before `<?= $x ?>` in a string became `\t` and the tab)
* Fixed `minifyJS` rewriting escapes right before custom fragments in strings into ones the rendered fragment could extend (`"\x00<?= $x ?>"` became `"\0<?= $x ?>"`, which reads differently before a digit); such code now stays as written
* Fixed `minifyCSS` and `minifyJS` reordering custom fragments, which changes the order template code runs in; such code now stays as written
* Fixed `minifyCSS` reading escaped quotes (`x\"`) as the start of a string when checking custom fragments

### Changed

* Made minification faster by checking short attribute and class lists for repeats without building a set
* Changed the backtest’s user agent to `html-minifier-backtest (+https://github.com/j9t/html-minifier/tree/main/backtest)`, dropping the placeholder version and adding a URL

## [5.4.0] - 2026-11-20

### Fixed

* Fixed `partialMarkup` failing on a stray `</svg>` or `</math>` end tag (e.g., `</svg><svg><rect/></svg>` threw “Cannot read properties of undefined”)

### Changed

* Changed `collapseWhitespace` to keep whitespace at either end of `partialMarkup` fragments as a single space (or line break, with `preserveLineBreaks`) where it may separate the fragment from what surrounds it, as next to text, inline elements, and elements that don’t render (previously, ` <b>Jane</b>\n` became `<b>Jane</b>`, and `a <link rel="x">` became `a<link rel="x">`), while it still goes next to block elements
* Made pages with inline SVG or MathML faster to minify, as the first `svg` or `math` element slowed down the minification of the rest of the page (by 10–20% on pages without much SVG or MathML)

## [5.3.1] - 2026-11-19

### Fixed

* Fixed `</form>` closing the elements open in the form, which browsers leave open (e.g., `<form><div></form>x</div>y` became `<form><div></form>xy`), and closing elements beyond a scope boundary, where browsers ignore it (e.g., in a table cell, which lost the `</table>` that followed)
* Fixed `collapseWhitespace` removing spaces that separate text around elements that don’t render (like `script` and `link`) when custom fragments, comments, or elements removed by `removeComments` or `removeEmptyElements` follow them (e.g., `a <script></script><!--c-->b` became `a<script></script><!--c-->b`, and `<p>a<script></script> <script></script> <script></script>b</p>` with `removeEmptyElements` became `<p>ab</p>`)
* Fixed `removeEmptyElements` with `collapseWhitespace` dropping the space before or after an empty block element it removes (e.g., `<div>a <div></div>b</div>` and `<div>a<div></div> b</div>` became `<div>ab</div>`)

## [5.3.0] - 2026-11-17

### Changed

* Removed `useShortDoctype` from the `conservative` preset, as it converts any doctype to the short HTML doctype (which switches pages with legacy doctypes—e.g., HTML 4.01 Transitional—to standards mode and can change how they render); to keep the previous behavior, add `useShortDoctype` (e.g., `--preset=conservative --use-short-doctype`)

## [5.2.0] - 2026-11-14

### Fixed

* Fixed `collapseAttributeWhitespace` adding spaces around custom fragments in attribute values (e.g., `href="/invoices/<?= $inv->id ?>?tab=lines"` became `href="/invoices/ <?= $inv->id ?> ?tab=lines"`)

### Added

* Added a preview of zero-config mode with `--zero --dry`, or `--dry` without input (which used to wait silently for input)

### Changed

* Made the CLI say how to end input, and how to minify files instead, when it reads from STDIN in a terminal
* Made `--dry` and `--verbose` suggest `--preset=comprehensive` when no minification options are set

## [5.1.0] - 2026-11-11

### Fixed

* Fixed `removeUnusedCSS` keeping style sheets of which nothing is used as written, unminified, where they held a word of ten or more lowercase letters (e.g., `background`; taken for a custom-fragment placeholder)
* Fixed `mergeScripts` merging what only looks like scripts—text in `textarea` and `title` elements, comments, and markup kept with `htmlmin:ignore`—and losing code where a script holds `<!--<script>`, which browsers end only at a later `</script>` (e.g., `<script><!--<script></script><script></script></script>` lost `<script></script>`)
* Fixed `mergeScripts` joining a script that ends in a custom fragment on one line with the next, which the fragment may comment out
* Fixed `mergeScripts` merging scripts that start with a hashbang (`#!`), which only works at the very start of a script, so that none of the merged code ran
* Fixed `mergeScripts` dropping the attributes of scripts merged into another, whose own attributes then covered their code, too—which tools that rewrite pages in the browser or at the edge read (e.g., `data-cfasync="false"` for Cloudflare Rocket Loader, or `data-cookieconsent`)—scripts now merge only where their attributes match (other than a JavaScript `type`), and not where they have an `id`
* Fixed `removeDefaultTypeAttributes` removing JavaScript types with parameters (e.g., `type="text/javascript; charset=utf-8"`), which make the element a data block rather than a script, so that browsers then ran its content; `minifyJS` no longer minifies such blocks, either

### Added

* Added `mergeStyles` (part of the `comprehensive` preset) to merge consecutive `style` elements with compatible style sheets into one, which `minifyCSS` then minifies as one (e.g., `<style>a{color:red}</style><style>a{color:blue}</style>` becomes `<style>a{color:#00f}</style>`)

### Changed

* Made `mergeScripts` faster, as it merges what the minifier writes rather than scanning its output again
* Made `mergeScripts` merge scripts of any JavaScript type (e.g., `text/ecmascript`), not just of `text/javascript` and `application/javascript`
* Made `minifyJS`, `removeDefaultTypeAttributes`, and `mergeScripts` treat the remaining JavaScript types browsers run as such (`text/javascript1.0` to `text/javascript1.5`, and `text/livescript`)

## [5.0.4] - 2026-11-11

### Fixed

* Fixed `collapseWhitespace` taking quadratic time on deeply nested markup, as each end tag walked back over all those before it (e.g., 6,400 nested `div` elements took 1.5 s rather than 7 ms)
* Fixed `mergeScripts` joining scripts on one line after a last line holding `<!--` or `-->`, which browsers read as starting a comment, so that the next script didn’t run (e.g., `a()\n<!--b-->` before `c()`)
* Fixed `mergeScripts` merging a script holding `<!--` with one holding `<script`, which browsers then didn’t end at `</script>`, so that the rest of the document became script text (e.g., `a="<!--"` before `b="<script>"`)
* Fixed `mergeScripts` joining a script that starts with `-->` on the line before it, where browsers no longer read it as a comment, which broke the merged script (e.g., `a()` before `-->b`)
* Fixed `removeOptionalTags` omitting `</li>`, `</dd>`, and `</dt>` before end tags that don’t close these elements in browsers, which moved what follows into them (e.g., `<span><li>a</li></span><li>b`)
* Fixed `minifySVG` removing whitespace from HTML in `foreignObject` elements, which joined words (e.g., `<p>a <b>b</b> c</p>` rendered as “abc”)
* Fixed `minifyJS` turning `NUL` characters in scripts into `\0`, where browsers read `U+FFFD`
* Fixed `collapseAttributeWhitespace` trimming the `encoding` of `annotation-xml` elements, which browsers match as written, so that the element came to hold HTML rather than MathML (e.g., `encoding=" text/html "`)
* Fixed `collapseWhitespace` removing spaces around `marquee` elements, which browsers render as inline blocks (e.g., `a <marquee>b</marquee> c`)
* Fixed `removeEmptyElements` with `removeEmptyAttributes` keeping empty elements whose only reason to stay was an empty `id` that then got removed (e.g., `<div id=""></div>` became `<div></div>`)
* Fixed `removeUnusedCSS` keeping rules for elements whose names match only where non-ASCII letters are lowercased, which browsers don’t do (e.g., `kbd` rules for `<\u212Abd>`, written with a Kelvin sign)

### Changed

* Made `sortAttributes` and `sortClassNames` faster by not running CSS, JavaScript, JSON, SVG, and URL minification in their analysis pass, which only counts attributes and classes
* Made `removeUnusedCSS` faster at collecting the classes and IDs a document uses
* Made each `minify` call faster by reusing attribute and `ignoreCustomFragments` patterns across calls
* Documented how SWC compares to Terser for JavaScript minification

## [5.0.3] - 2026-11-10

### Fixed

* Fixed `mergeScripts` joining scripts with only a newline after a last line holding `//` (as in a URL), which made the next script a call where it starts with `(` or `[` (e.g., `a="https://b"` before `(c)()`)
* Fixed `collapseWhitespace` removing spaces that render:
  - after an inline element holding only an image, SVG, or other replaced content (e.g., `<a><img></a> text`)
  - within `bdi`, `bdo`, `cite`, `code`, `dfn`, `label`, `q`, and `ruby` elements next to text (e.g., `a<code> b</code>`)
  - after self-closed `svg` and `math` elements, after a no-break space, around end tags that get dropped, and before removed comments next to text
* Fixed scripts holding `<!-- <script>…</script> -->`, which browsers end only at a later `</script>`: The real end tag was dropped, which made the rest of the document script text
* Fixed `removeEmptyElements` with `removeOptionalTags` mishandling what surrounds removed elements:
  - deleting the element before an empty `body` (e.g., a `script` or `title`)
  - leaving a tag omitted because of an element that then got removed (e.g., `<a><p>b</p><footer></footer></a>` lost `</p>`, and without a `body` start tag before a removed element, a following `script` moved to the `head`)
* Fixed `removeEmptyElements` removing an element that closes another one with no end tag, which moved what follows into that other element (e.g., `<p>a<div></div>b` became `<p>ab`)
* Fixed `removeEmptyElements` removing empty `html`, `head`, and `body` elements with attributes, which browsers don’t recreate (e.g., `<body class="a"></body>`), and `frameset` elements, without which browsers render what follows
* Fixed `removeRedundantAttributes`, `removeDefaultTypeAttributes`, and `removeEmptyAttributes` removing attributes that a `style` element in the document selects on (e.g., `type` given `input[type=text]`)
* Fixed `removeRedundantAttributes` removing `name` from `a` elements with a different `id`, which broke links to the name
* Fixed `collapseWhitespace` removing a trailing newline from `textarea` elements, which is part of their value
* Fixed comments not ending at `--!>`, and `<!-->` and `<!--->` not being read as empty comments—with `removeComments`, content up to the next `-->` was deleted
* Fixed end tags browsers read differently from the parser, which moved or merged content:
  - `</tr>` and `</tbody>` closing rows and sections that only have implied start tags were dropped, merging table rows
  - `tr` and section start tags didn’t close an implied cell, which `removeEmptyElements` saw as emptying the row
  - End tags of table parts reached outside their own table
  - End tags of formatting elements closed block elements inside them (e.g., `<a><div></a>x</div>`), and weren’t ignored from within a table when the element is outside it
  - End tags of ordinary elements weren’t ignored with a block element open inside them (e.g., `<span><div></span>x</div>`)
  - End tags weren’t ignored with an element open inside that ends their scope, such as a `table` or, for `li`, a list (e.g., `<li><ul></li></ul>x` lost `</ul>`)
* Fixed whitespace handling and `removeEmptyElements` losing track of what is open after the end tag of a formatting element with a block element open inside it (e.g., `<pre><b><p></b>a</p></pre>` kept whitespace after it, and `<b><p></b></p>x` lost `</b>`)
* Fixed whitespace being collapsed within doctype identifiers, which changed them and could change the document mode (e.g., `PUBLIC "a  b"`)
* Fixed doctypes that browsers ignore after a tag or another doctype staying in the output, where `removeOptionalTags` could leave one first and have it set the document mode (e.g., `<body></body><!doctype html>`)
* Fixed `removeOptionalTags` omitting the `body` start tag before `base`, `basefont`, `bgsound`, `noframes`, and `title` elements, which moved them to the `head`
* Fixed `minifyCSS` emptying invalid `media` queries, which made the style sheet apply (e.g., `media="only screen and 8px)"`)
* Fixed quotes running into an attribute name being dropped with the value before them, which turned `<a href="x""target="_blank">` into a real `target` attribute—such a tag is now a parse error, and with `continueOnParseError` keeps its `"target` attribute
* Fixed `continueOnParseError` turning tags with quotes in attribute names into text (e.g., `<img alt="a "b" c">`, with `decodeEntities`, became `&lt;img…`)
* Fixed CDATA sections directly in `svg` and `math` elements being read as comments, `svg` elements in `annotation-xml` being read as MathML, and `isindex` being read as a void element

### Added

* Added a development-only check that minified output means the same to browsers as its source: `npm test` compares parse5 trees and rendered whitespace across option combinations, generated markup, and html5lib’s parser tests, and `npm run test:equivalence` does so for the real-world corpus

### Changed

* Made CLI directory runs (`--input-dir`, `--zero`) skip and report a file that fails rather than stop at it; a run with failures ends by listing the files and exits with code `1`

## [5.0.2] - 2026-11-09

### Fixed

* Fixed `minifyCSS` and `minifyJS` deleting or breaking custom fragments that start a rule or statement, follow a `case` clause or label, or sit in an `@charset`, `@import`, or `@namespace` statement that would be dropped with them—CSS and JavaScript with such a fragment are now kept as written:
  - `<style>b { top: 0 }\n<?php echo 1; ?></style>` lost the PHP block
  - `<style>a { top: 0 }\n<?php echo 1; ?>\nb { top: 0 }</style>` had its rules merged across the fragment
  - `<script>b()\n<?php if (x): ?>\nc()\n<?php endif; ?>\nd()</script>` became a syntax error when the condition was false
  - `<style>@import <?= $u ?>;a{top:0}</style>` lost the at-rule and the fragment
  - `<script>switch (a) { case 1: <?= $x ?> }</script>` became `if(1===a) <?= $x ?>`, which is wrong if the fragment renders several statements
  - `<script>l: <?= $x ?>;</script>` lost the label
* Fixed `collapseBooleanAttributes` turning `hidden="until-found"` into `hidden`, which made the content unfindable
* Fixed `collapseBooleanAttributes` removing values that hold a custom fragment or `htmlmin:ignore` markup, which deleted template code (e.g., `checked="<?= $c ?>"`), and `hidden` and `draggable` values that hold a character reference, where only decoding shows the state
* Fixed `collapseBooleanAttributes` removing the loop count of `marquee` elements (`<marquee loop="3">` became `<marquee loop>`, which loops forever) and the values of attributes in SVG and MathML, where HTML’s Boolean attributes don’t apply (e.g., `<mfenced open="[">` lost its delimiter)
* Fixed `collapseWhitespace` removing spaces around and within SVG `tspan` and `textPath` elements, which joined words (e.g., `a <tspan>b</tspan>` became `a<tspan>b</tspan>`)
* Fixed `collapseWhitespace` collapsing whitespace within SVG `script` and `style` elements written in uppercase, which could break their code (e.g., a line comment in `<svg><SCRIPT>` swallowed the next line)
* Fixed `collapseBooleanAttributes` not collapsing `alpha`, `headingreset`, `nomodule`, `playsinline`, `shadowrootclonable`, `shadowrootcustomelementregistry`, `shadowrootdelegatesfocus`, and `shadowrootserializable`
* Fixed `collapseBooleanAttributes` removing the values of `defaultchecked`, `defaultmuted`, `defaultselected`, `enabled`, `indeterminate`, `pauseonexit`, and `visible`, none of which are HTML attributes (e.g., `<my-widget visible="false">` became `<my-widget visible>`)

### Changed

* Made `collapseBooleanAttributes` leave custom elements alone, as these define what their attributes mean (e.g., `<my-toggle checked="false">` keeps its value)
* Made the CLI show the help when run in a terminal without any arguments, rather than waiting for input

## [5.0.1] - 2026-11-03

### Fixed

* Fixed two regular expression denial-of-service (ReDoS) issues ([GHSA-9wmg-23wv-h297](https://github.com/j9t/html-minifier-next/security/advisories/GHSA-9wmg-23wv-h297)—thanks [@aweiaaaaa](https://github.com/aweiaaaaa)), each causing quadratic (O(n²)) backtracking on the `minify()` path, now replaced by linear-time scans

## [5.0.0] - 2026-11-03

### Fixed

* Fixed `decodeEntities` (and `minifyJS`, in event handler attributes) turning an escaped ampersand into one that starts a character reference, which changed the value browsers read (e.g., `title="&amp;copy b"` → `title="&copy b"`, read as “© b,” now kept; and in text, `&amp;#169` → `&#169`, now `&amp#169`)
* Fixed `decodeEntities` (and `minifyJS`, in event handler attributes) leaving character references without a semicolon in attributes undecoded where browsers decode them (e.g., `title="&copy b"`, now `title="© b"`)

### Changed

* **BREAKING:** Rebuilt HTML Minifier on [HTML Minifier Next](https://github.com/j9t/html-minifier-next) 9.1.1 (see [its changelog](https://github.com/j9t/html-minifier-next/blob/main/CHANGELOG.md) for many changes since HTML Minifier 4.0.0)
  - **Migration:** Follow [the HTML Minifier 4 to 5 upgrade guide](https://meiert.com/blog/html-minifier-4-5/)
* **BREAKING:** Made HTML Minifier ESM-only, requiring Node.js ≥22.13
* Added `hm` as a short CLI command next to `html-minifier`