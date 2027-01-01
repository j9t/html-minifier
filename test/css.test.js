import { describe, test } from 'node:test';
import assert from 'node:assert';
import { minify } from '../src/htmlminifier.js';
import { collectUsedSymbols } from '../src/lib/unused-css.js';
import { assertLinearGrowth } from './timing.js';

describe('CSS', () => {
  test('Minifies CSS', async () => {
    let input, output;

    input = '<style></style>div#foo { background-color: red; color: white }';
    assert.strictEqual(await minify(input, { minifyCSS: true }), input);

    input = '<style>div#foo { background-color: red; color: white }</style>';
    output = '<style>div#foo{color:#fff;background-color:red}</style>'; // Lightning CSS may reorder properties
    assert.strictEqual(await minify(input), input);
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);

    input = '<style>div > p.foo + span { border: 10px solid black }</style>';
    output = '<style>div>p.foo+span{border:10px solid #000}</style>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);

    input = '<div style="background: url(images/<% image %>);"></div>';
    assert.strictEqual(await minify(input), input);
    output = '<div style="background:url(images/<% image %>)"></div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
    assert.strictEqual(await minify(input, {
      collapseWhitespace: true,
      minifyCSS: true
    }), output);

    input = '<div style="background: url(\'images/<% image %>\')"></div>';
    assert.strictEqual(await minify(input), input);
    // Lightning CSS would remove the quotes, which the fragment may need
    assert.strictEqual(await minify(input, { minifyCSS: true }), input);
    assert.strictEqual(await minify(input, {
      collapseWhitespace: true,
      minifyCSS: true
    }), input);

    input = '<style>\np {\n  background: url(images/<% image %>);\n}\n</style>';
    assert.strictEqual(await minify(input), input);
    output = '<style>p{background:url(images/<% image %>)}</style>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
    assert.strictEqual(await minify(input, {
      collapseWhitespace: true,
      minifyCSS: true
    }), output);

    input = '<style>p { background: url("images/<% image %>") }</style>';
    assert.strictEqual(await minify(input), input);
    // Lightning CSS would remove the quotes, which the fragment may need
    assert.strictEqual(await minify(input, { minifyCSS: true }), input);
    assert.strictEqual(await minify(input, {
      collapseWhitespace: true,
      minifyCSS: true
    }), input);

    input = '<link rel="stylesheet" href="css/style-mobile.css" media="(max-width: 737px)">';
    assert.strictEqual(await minify(input), input);
    output = '<link rel="stylesheet" href="css/style-mobile.css" media="(width<=737px)">'; // Lightning CSS uses modern range syntax
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
    output = '<link rel=stylesheet href=css/style-mobile.css media="(width<=737px)">'; // Quotes required: contains `<` and `=`
    assert.strictEqual(await minify(input, {
      minifyCSS: true,
      removeAttributeQuotes: true
    }), output);

    input = '<style media="(max-width: 737px)"></style>';
    assert.strictEqual(await minify(input), input);
    output = '<style media="(width<=737px)"></style>'; // Lightning CSS uses modern range syntax
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
    output = '<style media="(width<=737px)"></style>'; // Quotes required: contains `<` and `=`
    assert.strictEqual(await minify(input, {
      minifyCSS: true,
      removeAttributeQuotes: true
    }), output);
  });

  test('Minifies `style` attributes', async () => {
    const input = '<div style="color: red; background-color: yellow; font-family: Verdana, Arial, sans-serif;"></div>';
    const output = '<div style="color:red;background-color:#ff0;font-family:Verdana,Arial,sans-serif"></div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
  });

  // Tests for minifyCSS configuration options
  test('Minifies with `minifyCSS: true`', async () => {
    const input = '<style>body { color: red; font-size: 12px; }</style>';
    const output = '<style>body{color:red;font-size:12px}</style>';

    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
  });

  test('Applies custom options', async () => {
    const input = '<style>.a { &.b { color: red; } }</style>';

    // Lightning CSS keeps nesting by default and lowers it for targets that predate it
    // (versions are encoded as `major << 16`)
    assert.strictEqual(await minify(input, { minifyCSS: true }), '<style>.a{&.b{color:red}}</style>');
    assert.strictEqual(
      await minify(input, { minifyCSS: { targets: { chrome: 80 << 16 } } }),
      '<style>.a.b{color:red}</style>'
    );
  });

  test('Minifies an inline `style` attribute', async () => {
    const input = '<div style="  color: red;  margin: 10px;  "></div>';
    const output = '<div style="color:red;margin:10px"></div>';

    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
  });

  test('Preserves important comments', async () => {
    const input = '<style>/*! Important license */ body { color: red; }</style>';
    // Lightning CSS preserves `/*!` comments by default, followed by a line break
    assert.strictEqual(await minify(input, { minifyCSS: true }), '<style>/*! Important license */\nbody{color:red}</style>');
  });

  test('Works with `collapseWhitespace`', async () => {
    const input = `
      <style>
        body {
          color: red;
          font-size: 14px;
        }
      </style>
    `;
    const result = await minify(input, {
      minifyCSS: true,
      collapseWhitespace: true
    });

    assert.ok(result.includes('<style>body{color:red;font-size:14px}</style>'));
    assert.ok(!result.includes('\n'), 'Whitespace should be collapsed');
  });

  test('Minifies media queries', async () => {
    const input = '<link rel="stylesheet" media="  screen  and  ( min-width: 768px )  " href="style.css">';
    const result = await minify(input, { minifyCSS: true });

    // Media query should be minified
    assert.ok(!result.includes('  screen  '), 'Extra spaces should be removed from media query');
    assert.ok(result.includes('screen'), 'Media type should be preserved');
  });

  test('Keeps escapes in CSS URLs with `minifyURLs`', async () => {
    const toStyle = (/** @type {string} */ url) => `<style>a{background:url(${url})}</style>`;
    const options = { minifyCSS: true, minifyURLs: 'https://example.com/' };

    assert.strictEqual(await minify(toStyle('https://example.com/a.png'), options), toStyle('/a.png'));
    for (const url of ['https://example.com/a\\(b\\).png', '"https://example.com/a\\(b\\).png"']) {
      assert.strictEqual(await minify(toStyle(url), options), toStyle('https://example.com/a\\(b\\).png'));

      // A function gets the URL as written, and whole
      /** @type {string[]} */
      const urls = [];
      await minify(toStyle(url), { minifyCSS: true, minifyURLs: text => { urls.push(text); return text; } });
      assert.deepStrictEqual(urls, ['https://example.com/a\\(b\\).png']);
    }
  });

  test('Keeps CSS-escaped `</style` from ending `style` elements', async () => {
    const cases = [
      ['a::before{content:"\\3c /style>\\3c script>x()\\3c /script>"}', 'a:before{content:"\\3c /style><script>x()</script>"}'],
      [':root{--x:"\\3c /StYlE >"}', ':root{--x:"\\3c /StYlE >"}'],
      ['a{background:url("\\3c /style>")}', 'a{background:url(\\3c /style>)}'],
      // Only an end tag ends the element
      ['a::before{content:"\\3c /styles"}', 'a:before{content:"</styles"}']
    ];
    for (const [css, minified] of cases) {
      assert.strictEqual(await minify(`<style>${css}</style><p>x`, { minifyCSS: true }), `<style>${minified}</style><p>x`, css);
    }

    // Style sheets that may be merged, merged or not
    assert.strictEqual(
      await minify('<style>a::before{content:"\\3c /style>"}</style>', { mergeStyles: true, minifyCSS: true }),
      '<style>a:before{content:"\\3c /style>"}</style>'
    );
    assert.strictEqual(
      await minify('<style>a{color:red}</style><style>b::before{content:"\\3c /style>"}</style>', { mergeStyles: true, minifyCSS: true }),
      '<style>a{color:red}b:before{content:"\\3c /style>"}</style>'
    );
  });

  test('Keeps invalid media queries, which an empty value would turn into matching everything', async () => {
    for (const query of ['only screen and 8px)', '(', '(max-width: 8px), )']) {
      assert.strictEqual(await minify(`<link rel="stylesheet" media="${query}" href="a">`, { minifyCSS: true }), `<link rel="stylesheet" media="${query}" href="a">`);
      assert.strictEqual(await minify(`<style media="${query}">a{top:0}</style>`, { minifyCSS: true }), `<style media="${query}">a{top:0}</style>`);
    }

    // Trimmed all the same
    assert.strictEqual(await minify('<link rel="stylesheet" media=" ( " href="a">', { minifyCSS: true }), '<link rel="stylesheet" media="(" href="a">');
  });

  test('Removes invalid and empty CSS in `style` attributes', async () => {
    let input, output;

    // Properties with no value should be detected as empty
    input = '<div style="color: ">Test</div>';
    output = '<div style="">Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);

    input = '<div style="margin:">Test</div>';
    output = '<div style="">Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);

    // With `removeEmptyAttributes`, empty styles should be removed entirely
    input = '<div style="color: ">Test</div>';
    output = '<div>Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true, removeEmptyAttributes: true }), output);

    // Multiple invalid properties; custom properties may be empty, which differs from not being set
    for (const css of ['--a:', '--a:;color:', 'color:;--a:']) {
      input = `<div style="${css}">Test</div>`;
      assert.strictEqual(await minify(input), input);
      assert.match(await minify(input, { minifyCSS: true }), /--a:/);
    }

    input = '<div style="color:;margin:;padding:">Test</div>';
    output = '<div>Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true, removeEmptyAttributes: true }), output);

    // Mix of valid and invalid—Lightning CSS preserves as-is (conservative behavior)
    input = '<div style="color: ; background: red">Test</div>';
    output = '<div style="color: ;background:red">Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);

    // Lightning CSS adds default for background shorthand—should be kept
    input = '<div style="background: ">Test</div>';
    output = '<div style="background:0 0">Test</div>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), output);
  });

  test('Handles CSS minification errors', async () => {
    // Invalid CSS syntax—should attempt to minify or preserve original
    let input = '<style>body { color: #invalid!!! }</style>';
    let result = await minify(input, { minifyCSS: true });
    assert.ok(result.includes('<style>'));
    assert.ok(result.includes('</style>'));
    // Should crash with continueOnMinifyError: false
    await assert.rejects(
      minify(input, { continueOnMinifyError: false, minifyCSS: true }),
      { message: /Unexpected token/ }
    );

    // Completely malformed CSS
    input = '<style>this is not valid css at all { { { </style>';
    result = await minify(input, { minifyCSS: true });
    assert.ok(result.includes('<style>'));
    assert.ok(result.includes('</style>'));
    await assert.rejects(
      minify(input, { continueOnMinifyError: false, minifyCSS: true }),
      { message: /Unexpected end of input/ }
    );

    // CSS with unclosed braces
    input = '<style>body { color: red;</style>';
    result = await minify(input, { minifyCSS: true });
    assert.ok(result.includes('style'));
    // Lightning CSS handles unclosed braces without error, even with `errorRecovery: false`
    await assert.doesNotReject(minify(input, { continueOnMinifyError: false, minifyCSS: true }));

    // Empty `style` element
    input = '<style></style>';
    result = await minify(input, { minifyCSS: true, removeEmptyElements: false });
    assert.strictEqual(result, '<style></style>');
    await assert.doesNotReject(minify(input, {
      continueOnMinifyError: false,
      minifyCSS: true,
      removeEmptyElements: false
    }));

    // `style` attribute with invalid CSS
    input = '<div style="color: #invalid!!!">Test</div>';
    result = await minify(input, { minifyCSS: true });
    assert.ok(result.includes('div'));
    assert.ok(result.includes('Test'));
    await assert.rejects(
      minify(input, { continueOnMinifyError: false, minifyCSS: true }),
      { message: /Unexpected token/ }
    );

    // Valid CSS still works
    input = '<style>  body { color: red; }  </style>';
    result = await minify(input, { minifyCSS: true });
    assert.strictEqual(result, '<style>body{color:red}</style>');
    await assert.doesNotReject(minify(input, { continueOnMinifyError: false, minifyCSS: true }));
  });

  test('Keeps the original CSS where Lightning CSS would drop valid declarations', async () => {
    const inputs = [
      // Declarations directly in `@scope`
      '<style>@scope (.poem) { white-space: pre-line }</style>',
      '<style>@scope (.poem) { white-space: pre-line; p { color: red } }</style>',
      '<style>@scope (.poem) { color: red }</style>',
      // Valid declarations before an invalid one
      '<style>a { color: red; *zoom: 1; margin: 0 }</style>',
      '<style>a { color: red; @keyframes b { from { top: 0 } } margin: 0 }</style>',
      '<style>a { color: red; @property --b { syntax: "invalid"; inherits: false } margin: 0 }</style>',
      // CDATA markers in comments and strings, which browsers don’t read as such
      '<style>a { content: "<![CDATA[ ]]>"; *zoom: 1 }</style>',
      '<p style="color: red; *zoom: 1">a</p>',
      '<p style="color: red; *zoom: 1; margin: 0">a</p>'
    ];
    for (const input of inputs) {
      const logs = [];
      const output = await minify(input, { minifyCSS: true, log: message => logs.push(String(message)) });
      assert.strictEqual(output, input);
      assert.ok(logs.some(message => message.startsWith('Warning: Lightning CSS reported invalid CSS')), input);
    }
  });

  test('Keeps only the rules as written that Lightning CSS can’t read', async () => {
    const cases = [
      ['a { color: red; *zoom: 1 } b { top: 0 }', 'a { color: red; *zoom: 1 }b{top:0}'],
      ['b { top: 0 }\n\na, { color: red }\n\ni { top: 0 }', 'b{top:0}a, { color: red }i{top:0}'],
      ['b { top: 0 } @media print and(width > 1px) { a { top: 0 } } i { top: 0 }', 'b{top:0}@media print and(width > 1px) { a { top: 0 } }i{top:0}'],
      // Within rules that group others
      ['@media print { a { color: red; *zoom: 1 } b { top: 0 } }', '@media print{a { color: red; *zoom: 1 }b{top:0}}'],
      ['@media print { @supports (top: 0) { a, { top: 0 } b { top: 0 } } } i { top: 0 }', '@media print{@supports (top:0){a, { top: 0 }b{top:0}}}i{top:0}'],
      // What looks like the end of a rule, but isn’t
      ['a { content: "}"; background: url(}); /* } */ *zoom: 1; top: 0 } b { top: 0 }', 'a { content: "}"; background: url(}); /* } */ *zoom: 1; top: 0 }b{top:0}'],
      ['a { background: \\75 rl(}); *zoom: 1; top: 0 } b { top: 0 }', 'a { background: \\75 rl(}); *zoom: 1; top: 0 }b{top:0}'],
      ['a:not(}, ) { top: 0 } b { top: 0 }', 'a:not(}, ) { top: 0 }b{top:0}'],
      // Stray characters belong to the next rule
      ['a { top: 0 } } b { top: 0 } i { top: 0 }', 'a{top:0}} b { top: 0 }i{top:0}'],
      // Positions count UTF-16 code units, and all line breaks
      ['/* 😀 */ b { top: 0 }\f/* 😀 */ a, { top: 0 } i { top: 0 }', 'b{top:0}a, { top: 0 }i{top:0}'],
      // Comments around rules
      ['/*<![CDATA[*/ a { color: red; *zoom: 1 } /*]]>*/', 'a { color: red; *zoom: 1 }'],
      ['.a\\"b { top: 0 } p { color: red; *zoom: 1 } a { content: "<![CDATA[ ]]>" }', '.a\\"b{top:0}p { color: red; *zoom: 1 }a{content:"<![CDATA[ ]]>"}']
    ];
    for (const [input, output] of cases) {
      const logs = [];
      assert.strictEqual(
        await minify(`<style>${input}</style>`, { minifyCSS: true, log: message => logs.push(String(message)) }),
        `<style>${output}</style>`
      );
      assert.ok(logs.some(message => message.startsWith('Warning: Lightning CSS reported invalid CSS')), input);
    }
  });

  test('Keeps the order of rules around those kept as written', async () => {
    assert.strictEqual(
      await minify('<style>a { top: 0 } a { color: red; *zoom: 1 } a { margin: 0 }</style>', { minifyCSS: true }),
      '<style>a{top:0}a { color: red; *zoom: 1 }a{margin:0}</style>'
    );
    const inputs = [
      // Lightning CSS moves layers across other rules, which may change their order
      '<style>@layer a; @supports foo { @layer b { a { top: 0 } } } @layer c;</style>',
      '<style>@layer a; @l\\61yer b ] ; @layer c; a { top: 0 }</style>',
      // A rule the end of the style sheet or the group ends could take in what follows
      '<style>b { top: 0 } a { color: red; *zoom: 1; top: 0</style>',
      '<style>@media print { b { top: 0 } foo } @media print { a { top: 0 } }</style>'
    ];
    for (const input of inputs) {
      assert.strictEqual(await minify(input, { minifyCSS: true }), input);
    }
  });

  test('Keeps rules alone that only mention at-rules in strings and comments', async () => {
    assert.strictEqual(
      await minify('<style>a { top: 0 } a, { content: "@layer" /* @import */ } a { left: 0 }</style>', { minifyCSS: true }),
      '<style>a{top:0}a, { content: "@layer" /* @import */ }a{left:0}</style>'
    );
  });

  test('Removes unused CSS around rules kept as written', async () => {
    assert.strictEqual(
      await minify('<style>.a { top: 0 } .b, { top: 0 } .c { top: 0 } .d, .a { left: 0 }</style><p class="a">x</p>', { minifyCSS: true, removeUnusedCSS: true }),
      '<style>.a{top:0}.b, { top: 0 }.a{left:0}</style><p class="a">x</p>'
    );
  });

  test('Minifies CSS whose warnings cost no valid declarations', async () => {
    assert.strictEqual(
      await minify('<style>a:unknown { color: red } a::unknown { color: red }</style>', { minifyCSS: true }),
      '<style>a:unknown{color:red}a::unknown{color:red}</style>'
    );
    assert.strictEqual(
      await minify('<style>@scope (.poem) { & { white-space: pre-line } }</style>', { minifyCSS: true }),
      '<style>@scope(.poem){&{white-space:pre-line}}</style>'
    );
    assert.strictEqual(
      await minify('<style>a { color: red } @import "b.css";</style>', { minifyCSS: true }),
      '<style>a{color:red}</style>'
    );
  });

  test('Reports invalid CSS Lightning CSS flags under error recovery', async () => {
    const input = '<style>@property --p{syntax:"<percentage>";inherits:false;initial-value:0}.a{color:red}</style>';
    const logs = [];
    const output = await minify(input, { minifyCSS: true, log: message => logs.push(String(message)) });

    assert.strictEqual(output, input, 'The rule should be kept, as warnings don’t tell what else was dropped');
    assert.ok(
      logs.some(message => message.startsWith('Warning: Lightning CSS reported invalid CSS')),
      'The rule should be reported through `log`'
    );
  });

  test('Reports invalid CSS Lightning CSS keeps, without claiming it was dropped', async () => {
    // Lightning CSS passes an unknown at-rule through and still warns, so the
    // wording may not promise the rule is gone
    const input = '<style>@unknown-thing{foo:bar}.a{color:red}</style>';
    const logs = [];
    const output = await minify(input, { minifyCSS: true, log: message => logs.push(String(message)) });

    assert.ok(output.includes('@unknown-thing'), 'The rule is kept, so the report must not say it was skipped');
    assert.ok(
      logs.some(message => message.startsWith('Warning: Lightning CSS reported invalid CSS')),
      'The rule should still be reported through `log`'
    );
    assert.ok(!logs.some(message => message.includes('skipped')), 'Nothing was skipped here');
  });

  test('Reports invalid CSS once per document, and for every document', async () => {
    const invalid = '@unknown-thing{foo:bar}';
    const collect = sink => message => {
      if (String(message).includes('reported invalid CSS')) {
        sink.push(String(message));
      }
    };

    // One defect across two style sheets: the document should hear about it once
    const perDocument = [];
    await minify(
      `<style>${invalid}.a{color:red}</style><style>${invalid}.b{color:blue}</style><p class="a b"></p>`,
      { minifyCSS: true, log: collect(perDocument) }
    );
    assert.strictEqual(perDocument.length, 1, 'One defect, one warning');

    // The same document four times over, so every pass but the first is a cache
    // hit: A hit must not swallow the warning for the document that hit it, or a
    // batch would report the first file and pass the rest off as clean
    const perBatch = [];
    const options = { minifyCSS: true, log: collect(perBatch) };
    for (let pass = 0; pass < 4; pass++) {
      await minify(`<style>${invalid}.c{color:red}</style><p class="c"></p>`, options);
    }
    assert.strictEqual(perBatch.length, 4, 'Every document should hear about its own invalid rule');
  });

  test('Leaves Angular’s server-rendered style sheets as they are', async () => {
    const options = { minifyCSS: true, mergeStyles: true, mergeRemovingIDs: true };
    let input;

    // Angular reuses them only where their text matches its components’ styles exactly
    for (input of [
      '<style ng-app-id="ng">a { color: red }</style>',
      '<style ng-app-id="ng">a{color:red}</style><style ng-app-id="ng">b{color:blue}</style>',
      '<style ng-app-id="ng" id="a">a{color:red}</style><style ng-app-id="ng" id="b">b{color:blue}</style>'
    ]) {
      assert.strictEqual(await minify(input, options), input);
    }
    assert.strictEqual(await minify('<style NG-APP-ID="ng">a { color: red }</style>', options), '<style ng-app-id="ng">a { color: red }</style>');
    input = '<style ng-app-id="ng">.a { color: red }</style><p>x</p>';
    assert.strictEqual(await minify(input, { ...options, removeUnusedCSS: true }), input);
    input = '<style ng-app-id="ng">a { color: red }</style>';
    assert.strictEqual(await minify(input, { minifyCSS: () => 'x' }), input);
    input = '<style ng-app-id="ng">\n  a { color: red }\n</style>';
    assert.strictEqual(await minify(input, { ...options, collapseWhitespace: true }), input);

    // Other style sheets are still minified, and merged
    input = '<style>a { color: red }</style><style>b { color: blue }</style><style ng-app-id="ng">c { color: red }</style>';
    assert.strictEqual(await minify(input, options), '<style>a{color:red}b{color:#00f}</style><style ng-app-id="ng">c { color: red }</style>');
  });

  // Unused-CSS removal tests
  describe('Unused CSS removal', () => {
    const style = css => `<!doctype html><html><head><style>${css}</style></head><body>`;
    const styleOf = html => (html.match(/<style>([\s\S]*?)<\/style>/) ?? ['', ''])[1];

    test('Removes rules the document doesn’t reference', async () => {
      const input = style('.used{color:red}.unused{color:red}#gone{color:red}#kept{color:red}') +
        '<p id="kept" class="used"></p>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.used'), 'Referenced class should be kept');
      assert.ok(styleOf(output).includes('#kept'), 'Referenced ID should be kept');
      assert.ok(!styleOf(output).includes('.unused'), 'Unreferenced class should be removed');
      assert.ok(!styleOf(output).includes('#gone'), 'Unreferenced ID should be removed');
    });

    test('Requires `minifyCSS`, and says so', async () => {
      const input = style('.unused{color:red}') + '<p></p>';
      const logs = [];
      const output = await minify(input, { removeUnusedCSS: true, log: message => logs.push(String(message)) });

      assert.ok(styleOf(output).includes('.unused'), 'Without `minifyCSS` nothing should be removed');
      assert.ok(
        logs.some(message => message.includes('removeUnusedCSS') && message.includes('use with')),
        'Silently doing nothing would be the surprise, so it should warn'
      );
      assert.ok(
        logs.some(message => message.includes('--minify-css')),
        'The warning should name the flag a CLI user would reach for'
      );
    });

    test('Refuses a string value instead of reading it as “on”', async () => {
      // A configuration file holding `"false"` would otherwise delete rules
      const input = style('.unused{color:red}') + '<p></p>';
      const logs = [];
      const output = await minify(input, {
        minifyCSS: true,
        removeUnusedCSS: 'false',
        log: message => logs.push(String(message))
      });

      assert.ok(styleOf(output).includes('.unused'), 'A string must not enable the option');
      assert.ok(
        logs.some(message => message.includes('removeUnusedCSS') && message.includes('string')),
        'The rejected value should be reported'
      );
    });

    test('Reports that a `minifyCSS` function takes over', async () => {
      // The removal rides along with Lightning CSS, which a custom function replaces
      const input = style('.unused{color:red}') + '<p></p>';
      const logs = [];
      const output = await minify(input, {
        minifyCSS: text => text,
        removeUnusedCSS: true,
        log: message => logs.push(String(message))
      });

      assert.ok(styleOf(output).includes('.unused'), 'A `minifyCSS` function minifies CSS itself');
      assert.ok(
        logs.some(message => message.includes('removeUnusedCSS') && message.includes('function')),
        'The combination should warn rather than pass silently'
      );
    });

    test('Keeps symbols referenced from ID references and `data-*` attributes', async () => {
      const input = style('.late{color:red}#target{color:red}') +
        '<button aria-controls="target" data-toggle-class="late"></button>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('#target'), '`aria-controls` should count as a reference');
      assert.ok(styleOf(output).includes('.late'), '`data-*` values should count as references');
    });

    test('Keeps symbols named in inline scripts unless `scripts` is disabled', async () => {
      const input = style('.js-only{color:red}') +
        '<p></p><script>document.body.classList.add("js-only")</script>';

      const guarded = await minify(input, { minifyCSS: true, removeUnusedCSS: true });
      assert.ok(styleOf(guarded).includes('.js-only'), 'Inline script references should be kept by default');

      const unguarded = await minify(input, { minifyCSS: true, removeUnusedCSS: { scripts: false } });
      assert.ok(!styleOf(unguarded).includes('.js-only'), '`scripts: false` should drop the guard');
    });

    test('Keeps symbols named in foreign scripts as HTML reads them', async () => {
      // In SVG and MathML, `script` content resolves character references
      const input = style('.js-only{color:red}') +
        '<p></p><svg><script>document.body.classList.add("js-&#111;nly")</script></svg>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });
      assert.ok(styleOf(output).includes('.js-only'), 'Decoded foreign script references should be kept');
    });

    test('Keeps hyphen-leading class names found in scripts and `data-*` values', async () => {
      // `.-mt-4` and the like are ordinary CSS identifiers a script hands to `classList`
      const cases = [
        ['.-foo{color:red}', '<script>document.body.classList.add("-foo")</script>', '.-foo'],
        ['.-mt-4{margin-top:-1rem}', '<script>el.classList.add("-mt-4")</script>', '.-mt-4'],
        ['.--foo{color:red}', '<script>el.classList.add("--foo")</script>', '.--foo'],
        ['.-foo{color:red}', '<p data-toggle="-foo"></p>', '.-foo'],
        // Two hyphens start an identifier whatever follows them
        ['.--1foo{color:red}', '<script>el.classList.add("--1foo")</script>', '.--1foo'],
        ['.---foo{color:red}', '<script>el.classList.add("---foo")</script>', '.---foo'],
        ['.--1foo{color:red}', '<p data-toggle="--1foo"></p>', '.--1foo']
      ];

      for (const [css, markup, expected] of cases) {
        const output = await minify(style(css) + '<p></p>' + markup, { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(styleOf(output).includes(expected), `${markup} should keep ${expected}`);
      }

      // Hyphen-leading names nothing references should still go
      for (const name of ['-gone', '--gone', '---gone']) {
        const unused = await minify(style(`.${name}{color:red}`) + '<p></p>', {
          minifyCSS: true,
          removeUnusedCSS: true
        });
        assert.ok(!styleOf(unused).includes(`.${name}`), `Unreferenced .${name} should still be removed`);
      }
    });

    test('Honors the safelist, as strings and as regular expressions', async () => {
      const input = style('.keep-me{color:red}.keep-prefix-a{color:red}.drop{color:red}') + '<p></p>';
      const output = await minify(input, {
        minifyCSS: true,
        removeUnusedCSS: { safelist: ['keep-me', /^keep-prefix-/] }
      });

      assert.ok(styleOf(output).includes('.keep-me'), 'Safelisted string should be kept');
      assert.ok(styleOf(output).includes('.keep-prefix-a'), 'Safelisted pattern should be kept');
      assert.ok(!styleOf(output).includes('.drop'), 'Unsafelisted symbol should still be removed');
    });

    test('Does not remove `@keyframes` or `@counter-style` a class name collides with', async () => {
      const input = style('@keyframes spin{from{opacity:0}}.spin{animation:spin 1s}' +
        '@counter-style tick{system:cyclic}.tick{list-style:tick}') + '<p></p>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('@keyframes spin'), '`@keyframes` must survive a colliding class name');
      assert.ok(styleOf(output).includes('@counter-style tick'), '`@counter-style` must survive a colliding class name');
    });

    test('Leaves `style` and `media` attributes alone', async () => {
      // The style sheet is what turns removal on; without one, nothing would be exercised
      const input = style('.used{color:red}.unused{color:red}') +
        '<p style="color:red" class="used"></p><link media="(min-width:0)" rel="stylesheet" href="a.css">';
      const baseline = await minify(input, { minifyCSS: true });
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });
      const withoutSheet = html => html.replace(/<style>[\s\S]*?<\/style>/, '');

      assert.ok(!styleOf(output).includes('.unused'), 'Unreferenced class should be removed');
      // Attributes carry declarations and media queries, never selectors
      assert.strictEqual(withoutSheet(output), withoutSheet(baseline));
    });

    test('Does not leak one document’s result into another through the CSS cache', async () => {
      const sheet = '.alpha{color:red}.beta{color:red}';
      const options = { minifyCSS: true, removeUnusedCSS: true };

      const first = await minify(style(sheet) + '<p class="alpha"></p>', options);
      const second = await minify(style(sheet) + '<p class="beta"></p>', options);

      assert.ok(styleOf(first).includes('.alpha') && !styleOf(first).includes('.beta'));
      assert.ok(styleOf(second).includes('.beta'), 'Second document must not inherit the first document’s output');
      assert.ok(!styleOf(second).includes('.alpha'));
    });

    test('Resolves escaped identifiers when matching markup', async () => {
      const input = style('.md\\:flex{display:flex}.lg\\:grid{display:grid}') + '<p class="md:flex"></p>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('flex'), 'Escaped class present in markup should be kept');
      assert.ok(!styleOf(output).includes('grid'), 'Escaped class absent from markup should be removed');
    });

    test('Survives out-of-range escapes instead of throwing', async () => {
      // `\FFFFFF` exceeds the maximum code point; per CSS Syntax it resolves to `U+FFFD`
      const input = style(String.raw`.\FFFFFF{color:red}.b{color:red}`) + '<p class="b"></p>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.b'), 'Referenced class should survive an out-of-range escape');
    });

    test('Still applies when a custom fragment is present', async () => {
      // `<%…%>` is matched by the default `ignoreCustomFragments`, which swaps in a
      // wrapper around `minifyCSS` that must keep forwarding the symbol set
      const input = style('.used{color:red}.unused{color:red}') + '<p class="used"></p><%= tpl %>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.used'), 'Referenced class should be kept');
      assert.ok(!styleOf(output).includes('.unused'), 'Custom fragments must not disable the option');
    });

    test('Reads raw-text elements whose end tag carries whitespace', async () => {
      const input = style('.js-x{color:red}') +
        '<p></p><script>document.body.classList.add("js-x")</script >';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.js-x'), '`</script >` should still be recognized as an end tag');
    });

    test('Reads raw-text elements whose end tag carries attributes or a slash', async () => {
      // Browsers close the element on all of these, so the script body still runs
      const endTags = ['</script\t\n bar>', '</script foo="bar">', '</script/>', '</script >trailing'];

      for (const endTag of endTags) {
        const input = style('.js-x{color:red}') +
          `<p></p><script>document.body.classList.add("js-x")${endTag}`;
        const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

        assert.ok(styleOf(output).includes('.js-x'), `“${endTag}” should be recognized as an end tag`);
      }
    });

    test('Does not mistake a longer tag name for a raw-text tag', async () => {
      // `</scriptfoo>` closes nothing, so what follows is still script content
      const input = style('.js-x{color:red}') +
        '<p></p><script>void 0</scriptfoo>document.body.classList.add("js-x")';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.js-x'), 'Script content should run past a non-matching end tag');

      // Likewise, `<styles>` is a different element and must not be stripped as a style sheet
      const other = '<styles class="kept"></styles>' + style('.kept{color:red}') + '<p></p>';
      assert.ok(
        styleOf(await minify(other, { minifyCSS: true, removeUnusedCSS: true })).includes('.kept'),
        '`<styles>` must not be treated as a `style` element'
      );
    });

    test('Decodes character references in attribute values', async () => {
      const cases = [
        ['.used{color:red}', '<p class="us&#101;d"></p>', '.used'],
        ['.used{color:red}', '<p class="us&#x65;d"></p>', '.used'],
        ['#tgt{color:red}', '<p id="t&#103;t"></p>', '#tgt'],
        ['.two{color:red}', '<p class="one&#32;two"></p>', '.two']
      ];

      for (const [css, markup, expected] of cases) {
        const output = await minify(style(css) + markup, { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(styleOf(output).includes(expected), `${markup} should reference ${expected}`);
      }

      // A decoded value must not turn into a match for something else
      const unrelated = await minify(style('.gone{color:red}') + '<p class="us&#101;d"></p>', {
        minifyCSS: true,
        removeUnusedCSS: true
      });
      assert.ok(!styleOf(unrelated).includes('.gone'), 'Unreferenced rules should still be removed');
    });

    test('Keeps offsets aligned when lowercasing changes length', async () => {
      // `U+0130` lowercases to two code units, which would shift every later offset—and
      // a shifted strip leaves `class` glued to the preceding text, so it stops parsing
      const input = '<p title="\u0130\u0130\u0130">x</p>' +
        '<style>.used{color:red}.gone{color:red}</style><p class="used"></p>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(styleOf(output).includes('.used'), 'Referenced rule must survive a length-changing character');
      assert.ok(!styleOf(output).includes('.gone'), 'Unreferenced rule should still be removed');
    });

    test('Scans raw-text elements in linear time', async () => {
      // A regular expression permissive enough for malformed end tags backtracked
      // quadratically over near-matches. No `>` may follow the repetitions—one lets
      // the pattern succeed immediately, which is what makes the near-matches
      // pathological rather than merely long.
      await assertLinearGrowth(count => collectUsedSymbols('<style>' + '</style\t'.repeat(count), true), 8000, 'Scanning');
    });

    test('Scans strings that are never closed in linear time', async () => {
      for (const quote of ['\'', '"', '`']) {
        await assertLinearGrowth(count => collectUsedSymbols(`<script>${quote}${`\\${quote}`.repeat(count)}</script>`, true), 8000, `Scanning ${quote}`);
      }
    });

    test('Reads strings after quotes that close nothing', () => {
      const used = collectUsedSymbols('<script>// Don\'t \\\' "a:b"\nx(\'c:d\', `e\n\\`f:g`)</script>', true);
      for (const name of ['a:b', 'c:d', '\\`f:g']) {
        assert.ok(used.has(name), name);
      }
    });

    test('Finds style sheets, scripts, and elements in any ASCII case', () => {
      // A length-changing character must not shift where the bodies are found
      for (const prefix of ['', '<p title="İ">x</p>']) {
        const elements = new Set();
        const used = collectUsedSymbols(prefix + '<STYLE>.sheet{}</STYLE><Script>scripted</Script><DIV class="a"></DIV><Kbd></Kbd>', true, undefined, elements);

        assert.ok(!used.has('sheet'), 'Style sheet contents should not count as used');
        assert.ok(used.has('scripted') && used.has('a'));
        assert.ok(elements.has('div') && elements.has('style') && elements.has('script'));
        // The Kelvin sign lowercases to `k`, but browsers fold ASCII only
        assert.ok(!elements.has('kbd'));
      }
    });

    test('Collects identifiers and whitespace-separated tokens as their patterns describe', () => {
      // Random text over the characters that start, continue, end, and separate symbols,
      // checked against the patterns the collection follows
      let seed = 1;
      const random = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      const alphabet = [...'aZq_-09.:#/ ', '\t', '\n', '\v', '\f', '\r', '\xA0', ' ', ' ', ' ', ' ', '　', '﻿', 'é'];
      const textOf = (/** @type {string[]} */ characters) =>
        Array.from({ length: 1 + Math.floor(random() * 24) }, () => characters[Math.floor(random() * characters.length)]).join('');
      const identifiers = (/** @type {string} */ text) => text.match(/--[\w-]*|-?[A-Za-z_][\w-]*/g) ?? [];
      const tokens = (/** @type {string} */ text) => text.split(/\s+/).filter(Boolean);

      for (let run = 0; run < 300; run++) {
        const data = textOf(alphabet);
        const classes = textOf(alphabet);
        const script = textOf([...alphabet, '\'', '"', '`', '\\']);
        const elements = new Set();
        const used = collectUsedSymbols(`<p data-x="${data}" class="${classes}"></p><script>${script}</script>`, true, undefined, elements);

        const literals = [...script.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)]
          .flatMap(literal => tokens(literal[1] ?? literal[2] ?? literal[3] ?? ''));
        const expected = new Set([...identifiers(data), ...tokens(data), ...tokens(classes), ...identifiers(script), ...literals]);
        const expectedElements = new Set(['html', 'head', 'body', 'p', 'script', ...identifiers(script).map(name => name.toLowerCase())]);
        const context = JSON.stringify({ data, classes, script });
        assert.deepStrictEqual([...used].sort(), [...expected].sort(), context);
        assert.deepStrictEqual([...elements].sort(), [...expectedElements].sort(), context);
      }
    });

    test('Stops stripping a stylesheet at its own end tag, however malformed', async () => {
      // A missed end tag would let the body run on to the next one, swallowing markup
      const input = '<style>.a{color:red}</style bar><p class="a b"></p><style>.b{color:red}</style>';
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(output.includes('.a{color:red}'), 'Class before the second stylesheet should be kept');
      assert.ok(output.includes('.b{color:red}'), 'Class after the first stylesheet should be kept');
    });

    test('Honors a safelist entry that is a global regular expression', async () => {
      const input = style('.js-a{color:red}.js-b{color:red}.js-c{color:red}') + '<p></p>';
      const output = await minify(input, {
        minifyCSS: true,
        removeUnusedCSS: { safelist: [/^js-/g] }
      });

      // A stateful pattern would otherwise match only every other symbol
      for (const name of ['.js-a', '.js-b', '.js-c']) {
        assert.ok(styleOf(output).includes(name), `${name} should be safelisted`);
      }
    });

    test('Keeps IDs reached through a fragment URL', async () => {
      // `:target` rules and SVG sprites name their element by fragment, never by
      // an `id` attribute on the element doing the referencing
      const cases = [
        ['#sec:target{color:red}', '<a href="#sec">go</a>', '#sec'],
        ['#ic{fill:red}', '<svg><use href="#ic"/></svg>', '#ic'],
        ['#ic{fill:red}', '<svg><use xlink:href="#ic"/></svg>', '#ic'],
        ['#m{color:red}', '<img usemap="#m">', '#m'],
        // Presentation attributes reach a paint server the same way `style` does
        ['#grad>*{stop-color:red}', '<svg><rect fill="url(#grad)"/></svg>', '#grad'],
        ['#blur{flood-color:red}', '<p style="filter:url(#blur)"></p>', '#blur']
      ];

      for (const [css, markup, expected] of cases) {
        const output = await minify(style(css) + markup, { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(styleOf(output).includes(expected), `${markup} should keep ${expected}`);
      }

      // A fragment on another document names nothing here, so it protects nothing
      const external = await minify(style('#gone{color:red}') + '<a href="/page#gone">x</a>', {
        minifyCSS: true,
        removeUnusedCSS: true
      });
      assert.ok(!styleOf(external).includes('#gone'), 'A fragment on another document is not a local reference');
    });

    test('Keeps class names whose characters end a CSS identifier', async () => {
      // `md:flex`, `w-1/2`, and `p-[3px]` are ordinary class names in utility CSS;
      // an identifier scan stops at the `:`, `/`, or `[` and would lose them
      const cases = [
        ['.md\\:flex{display:flex}', '<script>el.classList.add("md:flex")</script>', 'flex'],
        ['.w-1\\/2{width:50%}', '<script>el.classList.add(\'w-1/2\')</script>', 'width'],
        ['.p-\\[3px\\]{padding:3px}', '<script>el.classList.add("p-[3px]")</script>', 'padding'],
        ['.tpl\\:x{color:red}', '<script>el.className=`tpl:x`</script>', 'color'],
        // A name may not start with a digit unescaped, but it may be one
        ['.\\31 col{width:1px}', '<script>el.classList.add("1col")</script>', 'width'],
        ['.md\\:flex{display:flex}', '<p data-c="md:flex"></p>', 'flex']
      ];

      for (const [css, markup, expected] of cases) {
        const output = await minify(style(css) + '<p></p>' + markup, { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(styleOf(output).includes(expected), `${markup} should keep ${css}`);
      }

      // Nothing references these, so the widened scan must not keep them, either
      const unused = await minify(style('.md\\:gone{display:flex}.q-\\[1px\\]{padding:1px}') + '<p></p>', {
        minifyCSS: true,
        removeUnusedCSS: true
      });
      assert.strictEqual(styleOf(unused), '', 'Unreferenced names should still be removed');
    });

    test('Reads a style sheet’s own attributes, not its contents', async () => {
      const output = await minify(
        '<style id="theme" class="t">#theme{color:red}.t{color:red}.gone{color:red}</style><p></p>',
        { minifyCSS: true, removeUnusedCSS: true }
      );

      assert.ok(output.includes('#theme'), '`<style id="theme">` is what `#theme` refers to');
      assert.ok(output.includes('.t'), 'A class on the element itself counts, too');
      assert.ok(!output.includes('.gone'), 'The sheet is still no evidence for its own selectors');
    });

    test('Reports values it has to ignore rather than silently protecting nothing', async () => {
      // Each case uses a distinct message: `processOptions` reports a given warning
      // once per process, as it does for unknown option keys
      const cases = [
        [{ safelist: 'js-' }, 'safelist'],
        [{ safelist: [42] }, 'type number'],
        [{ scripts: 'false' }, 'scripts'],
        [{ safeList: ['x'] }, 'safeList']
      ];

      for (const [config, expected] of cases) {
        const logs = [];
        await minify(style('.drop{color:red}') + '<p></p>', {
          minifyCSS: true,
          removeUnusedCSS: config,
          log: message => logs.push(String(message))
        });
        assert.ok(
          logs.some(message => message.includes(expected)),
          `${JSON.stringify(config)} should be reported (got ${JSON.stringify(logs)})`
        );
      }
    });

    test('Recognizes classes and IDs that follow an element name', async () => {
      const input = style('p.unused{color:red}ul#gone li{color:red}body.used p.used{color:blue}') + '<p class="used"></p>';
      assert.strictEqual(
        styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })),
        'body.used p.used{color:#00f}'
      );
    });

    test('Empties style sheets of which nothing is used', async () => {
      // Long words used to pass for custom-fragment placeholders, which kept the CSS as written
      const input = '<style>.unused { background: red; transition: all .2s }</style><p>x</p>';
      assert.strictEqual(await minify(input, { minifyCSS: true, removeUnusedCSS: true }), '<style></style><p>x</p>');
      assert.strictEqual(await minify(input, { minifyCSS: true, removeUnusedCSS: true, removeEmptyElements: true }), '<p>x</p>');
    });

    test('Removes unused selectors from a list and keeps the rule for the rest', async () => {
      const options = { minifyCSS: true, removeUnusedCSS: true };

      assert.strictEqual(
        styleOf(await minify(style('.used,.unused,#gone .used{color:red}') + '<p class="used"></p>', options)),
        '.used{color:red}'
      );
      assert.strictEqual(
        styleOf(await minify(style('@media print{.used,.unused{margin:0}}.a{&.unused,&.used{color:red}}') + '<p class="a used"></p>', options)),
        '@media print{.used{margin:0}}.a{&.used{color:red}}'
      );
      assert.strictEqual(
        styleOf(await minify(style('.used,.js-late{color:red}') + '<p class="used"></p>', { minifyCSS: true, removeUnusedCSS: { safelist: [/^js-/] } })),
        '.used,.js-late{color:red}'
      );
    });

    test('Leaves names inside pseudo-class and pseudo-element arguments alone', async () => {
      // `:not(.unused)` matches everything, and the others are not this document’s to judge
      const sheet = '.used:not(.unused){color:red}:is(.unused,.used){color:red}.used:has(.unused){color:red}:host(.unused){color:red}::slotted(.unused){color:red}';
      const output = styleOf(await minify(style(sheet) + '<p class="used"></p>', { minifyCSS: true, removeUnusedCSS: true }));

      for (const selector of ['.used:not(.unused)', ':is(.unused,.used)', '.used:has(.unused)', ':host(.unused)', '::slotted(.unused)']) {
        assert.ok(output.includes(selector), `${selector} should be kept (got ${output})`);
      }
    });

    test('Removes selectors for elements the document does not contain', async () => {
      const options = { minifyCSS: true, removeUnusedCSS: true };

      assert.strictEqual(
        styleOf(await minify(style('p,dialog{color:red}h6{color:red}') + '<p></p>', options)),
        'p{color:red}'
      );

      // Elements the parser supplies count, whether or not the markup spells them out
      const implied = 'html{font-size:62.5%}head{display:none}body{margin:0}table tbody tr td{padding:0}colgroup{width:1px}';
      assert.strictEqual(
        styleOf(await minify(`<style>${implied}</style><table><col><td>x</table>`, options)),
        implied
      );

      // Element names are compared case-insensitively, and SVG’s mixed-case ones keep their rules
      assert.strictEqual(
        styleOf(await minify(style('P{color:red}linearGradient{color:red}') + '<p></p><svg><linearGradient/></svg>', options)),
        'P,linearGradient{color:red}'
      );
    });

    test('Keys cached results to the elements the document contains', async () => {
      const sheet = style('p,dialog{color:red}');
      assert.strictEqual(styleOf(await minify(sheet + '<p></p>', { minifyCSS: true, removeUnusedCSS: true })), 'p{color:red}');
      assert.strictEqual(styleOf(await minify(sheet + '<p></p><dialog></dialog>', { minifyCSS: true, removeUnusedCSS: true })), 'p,dialog{color:red}');
    });

    test('Keeps selectors for safelisted elements, after the same sheet was minified without them', async () => {
      // The CSS cache outlives a `minify()` call, so the safelist has to tell results apart
      const input = style('p,dialog{color:red}') + '<p></p>';

      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })), 'p{color:red}');
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { safelist: ['dialog'] } })), 'p,dialog{color:red}');
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { safelist: [/^dia/] } })), 'p,dialog{color:red}');
    });

    test('Keeps selectors for elements named in inline scripts unless `scripts` is disabled', async () => {
      const input = style('dialog{color:red}') + '<p></p><script>document.body.append(document.createElement("dialog"))</script>';

      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })), 'dialog{color:red}');
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { scripts: false } })), '');
    });

    test('Compares element names from inline scripts case-insensitively', async () => {
      const options = { minifyCSS: true, removeUnusedCSS: true };
      const script = '<script>document.body.append(document.createElement("DIALOG"))</script>';

      assert.strictEqual(styleOf(await minify(style('dialog{color:red}') + '<p></p>' + script, options)), 'dialog{color:red}');
      assert.strictEqual(styleOf(await minify(style('Dialog{color:red}') + '<p></p>' + script, options)), 'Dialog{color:red}');
    });

    test('Keeps parser-supplied table elements when an inline script names a table', async () => {
      const input = style('tbody{color:red}tr{color:red}colgroup{color:red}') +
        '<p></p><script>const t = document.createElement("TABLE"), c = document.createElement("col")</script>';
      const output = styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true }));

      assert.strictEqual(output, 'tbody,tr,colgroup{color:red}');
    });

    test('Keeps selectors for elements named in foreign scripts as HTML reads them', async () => {
      const input = style('dialog{color:red}') + '<p></p><svg><script>document.createElement("di&#97;log")</script></svg>';
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })), 'dialog{color:red}');
    });

    test('Does not leak one document’s script-named elements into another through the CSS cache', async () => {
      const sheet = style('p{color:red}dialog{color:red}');
      const options = { minifyCSS: true, removeUnusedCSS: true };

      assert.strictEqual(styleOf(await minify(sheet + '<p></p><script>x("dialog")</script>', options)), 'p,dialog{color:red}');
      assert.strictEqual(styleOf(await minify(sheet + '<p></p><script>x("other")</script>', options)), 'p{color:red}');
      assert.strictEqual(styleOf(await minify(sheet + '<p></p><script>x("dialog")</script>', options)), 'p,dialog{color:red}');
    });

    test('Does not count an element as evidence for a class of the same name, or vice versa', async () => {
      const output = styleOf(await minify(style('.header{color:red}header{color:blue}') + '<header></header>', { minifyCSS: true, removeUnusedCSS: true }));
      assert.strictEqual(output, 'header{color:#00f}');

      const reverse = styleOf(await minify(style('.footer{color:red}footer{color:blue}') + '<p class="footer"></p>', { minifyCSS: true, removeUnusedCSS: true }));
      assert.strictEqual(reverse, '.footer{color:red}');
    });

    test('Removes selectors for hyphenated attributes the document doesn’t name', async () => {
      const options = { minifyCSS: true, removeUnusedCSS: true };
      const sheet = style('p,[data-gone=a],p[x-gone] p{color:red}[aria-gone]{top:0}[DATA-Kept]{left:0}');

      assert.strictEqual(styleOf(await minify(sheet + '<p data-kept></p>', options)), 'p{color:red}[DATA-Kept]{left:0}');
      // The CSS cache outlives a `minify()` call
      assert.strictEqual(
        styleOf(await minify(sheet + '<p DATA-GONE=b x-gone></p>', options)),
        'p,[data-gone=a],p[x-gone] p{color:red}'
      );
    });

    test('Keeps selectors for attributes that markup or inline scripts may set', async () => {
      const sheet = style('[data-menu-open]{color:red}');
      const sources = [
        '<p :data-menu-open="isOpen"></p>',
        '<p x-bind="{ \'data-menu-open\': isOpen }"></p>',
        '<script>x.setAttribute("data-menu-open", "")</script>',
        '<script>x.dataset.menuOpen = ""</script>',
        '<svg><script>x.setAttribute("data&#45;menu-open", "")</script></svg>'
      ];
      for (const source of sources) {
        assert.strictEqual(styleOf(await minify(sheet + source, { minifyCSS: true, removeUnusedCSS: true })), '[data-menu-open]{color:red}', source);
      }
      assert.strictEqual(
        styleOf(await minify(style('[aria-expanded]{color:red}') + '<script>x.ariaExpanded = "true"</script>', { minifyCSS: true, removeUnusedCSS: true })),
        '[aria-expanded]{color:red}'
      );
      assert.strictEqual(
        styleOf(await minify(sheet + '<script>x.dataset.menuOpen = ""</script>', { minifyCSS: true, removeUnusedCSS: { scripts: false } })),
        ''
      );
    });

    test('Keeps selectors for what event handler attributes name, unless `scripts` is disabled', async () => {
      const cases = [
        ['[data-active]{color:red}', 'this.dataset.active = 1'],
        ['[data-active]{color:red}', 'this.data&#115;et.active = 1'],
        ['.active{color:red}', 'this.classList.add(&quot;active&quot;)'],
        ['.md\\:flex{color:red}', 'this.classList.add(\'md:flex\')'],
        ['dialog{color:red}', 'document.createElement(\'dialog\')']
      ];
      for (const [css = '', handler] of cases) {
        const input = style(css) + `<button onclick="${handler}">x</button>`;
        assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })), css, handler);
        assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { scripts: false } })), '', handler);
      }
    });

    test('Keeps selectors for names that scripts write with escapes', async () => {
      const css = '[data-active]{color:red}';
      const names = ['data\\x2dactive', 'data\\u002Dactive', 'data\\u{2d}active', 'data\\55active', 'data\\-active', 'data-\\x61ctive', 'data-\\\nactive'];
      for (const name of names) {
        for (const markup of [`<script>x.setAttribute('${name}', '')</script>`, `<p onclick="x.setAttribute('${name}', '')"></p>`]) {
          assert.strictEqual(styleOf(await minify(style(css) + markup, { minifyCSS: true, removeUnusedCSS: true })), css, markup);
        }
      }
      assert.strictEqual(
        styleOf(await minify(style('.active,.gone{color:red}') + '<script>x.classList.add("\\x61ctive", "\\u{ffffff}")</script>', { minifyCSS: true, removeUnusedCSS: true })),
        '.active{color:red}'
      );
      // The escaped backslash doesn’t escape the line break, nor what follows it
      assert.strictEqual(
        styleOf(await minify(style('.md\\:flex{color:red}') + '<script>x(`a\\\\\n`, "md:flex")</script>', { minifyCSS: true, removeUnusedCSS: true })),
        '.md\\:flex{color:red}'
      );
      // Characters that only class names may hold, and quotes, which end names
      for (const name of ['md\\x3aflex', 'md\\u003aflex', 'md\\u{3a}flex', 'md\\72flex', '<p class=\\u0022md:flex\\u0022>']) {
        const input = style('.md\\:flex{color:red}') + `<script>x("${name}")</script>`;
        assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: true })), '.md\\:flex{color:red}', name);
      }
      // Raw strings resolve no escapes
      assert.strictEqual(
        styleOf(await minify(style('.md\\\\x3aflex{color:red}') + '<script>x(String.raw`md\\x3aflex`)</script>', { minifyCSS: true, removeUnusedCSS: true })),
        '.md\\\\x3aflex{color:red}'
      );
    });

    test('Keeps selectors for attributes that scripts set through properties', async () => {
      const cases = [
        ['data-step-one', 'x.dataset.stepOne = 1'],
        ['data-step-1', 'x.dataset["step-1"] = 1'],
        ['data-step-1-a', 'x.dataset["step-1A"] = 1'],
        ['data-1', 'x.dataset[1] = 1'],
        ['data--1', 'x.dataset[-1] = 1'],
        ['aria-labelledby', 'x.ariaLabelledByElements = [x]'],
        ['aria-activedescendant', 'x.ariaActiveDescendantElement = x']
      ];
      for (const [name, script] of cases) {
        const css = `[${name}]{color:red}`;
        assert.strictEqual(styleOf(await minify(style(css) + `<script>${script}</script>`, { minifyCSS: true, removeUnusedCSS: true })), css, script);
      }
    });

    test('Keeps selectors for what follows text that only looks like a style sheet', async () => {
      const sheet = '<style>.active,[data-active]{color:red}</style>';
      const sources = [
        '<p title="<style>" class="active" data-active>x</p>',
        '<p title="<style>" data-active class="active" data-z="</style>">x</p>',
        "<p title='<style>' data-active class='active' data-z='</style>'>x</p>",
        '<p title="<style>" lang=en class=active data-active data-z="</style>">x</p>',
        '<p title="<style>" class=active data-active><!-- </style> --></p>',
        '<p title="<b><style>" class=active data-active>x</p>',
        '<!-- " --><script>x = "<p title=\\"";</script><p title="<style>" class=active data-active><!-- </style> --></p>',
        '<!-- <style> --><p class="active" data-active>x</p><!-- </style> -->',
        '<textarea><style></textarea><p class="active" data-active>x</p>',
        '<svg><style/></svg><p class="active" data-active>x</p>'
      ];
      for (const source of sources) {
        const output = await minify(source + sheet, { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(output.endsWith(sheet), output);
      }
    });

    test('Removes unused rules from style sheets with strings that look like attributes', async () => {
      for (const css of ['[data-absent="x=y"]{color:red}', '/* Don’t, don\'t */[data-absent="x"]{color:red}']) {
        assert.strictEqual(styleOf(await minify(style(css), { minifyCSS: true, removeUnusedCSS: true })), '', css);
      }
      // Nor does what looks like a style sheet before keep any
      for (const source of ['<p title="<style>">x</p>', '<!-- <style> -->', '<!-- x --!>', '<script>x("<style>")</script>', '<TITLE><style></TITLE>']) {
        const output = await minify(source + '<STYLE>[data-absent]{color:red}p{top:0}</STYLE><p>x</p>', { minifyCSS: true, removeUnusedCSS: true });
        assert.ok(output.includes('>p{top:0}</'), output);
      }
    });

    test('Keeps selectors for attributes that can’t be judged', async () => {
      // Browsers and scripts set `open` and the like without the document naming them
      const css = '[open],[style*=color],[data-a\\:b],p:not([data-gone]){color:red}';
      assert.strictEqual(styleOf(await minify(style(css) + '<p></p>', { minifyCSS: true, removeUnusedCSS: true })), css);
    });

    test('Keeps selectors for safelisted attributes', async () => {
      const input = style('p,[data-late],[data-gone]{color:red}') + '<p></p>';

      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { safelist: ['data-late'] } })), 'p,[data-late]{color:red}');
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { safelist: [/^data-/] } })), 'p,[data-late],[data-gone]{color:red}');
    });

    test('Leaves selector lists in `@scope` style sheets alone', async () => {
      // Dropping a scope limit would widen the scope, not narrow it
      const sheet = '@scope (.used) to (.unused){p{color:red}}.used,.other{color:red}';
      const output = styleOf(await minify(style(sheet) + '<div class="used"><p></p></div>', { minifyCSS: true, removeUnusedCSS: true }));

      assert.ok(output.includes('to (.unused)'), `The scope limit should be kept (got ${output})`);
    });

    test('Does not leak one document’s elements into another through the CSS cache', async () => {
      const sheet = 'p{color:red}dialog{color:red}';
      const options = { minifyCSS: true, removeUnusedCSS: true };

      assert.strictEqual(styleOf(await minify(style(sheet) + '<p></p>', options)), 'p{color:red}');
      assert.strictEqual(styleOf(await minify(style(sheet) + '<p></p><dialog></dialog>', options)), 'p,dialog{color:red}');
    });

    test('Keeps what an `iframe srcdoc` document references', async () => {
      // `srcdoc` holds a document of its own, and its style sheets are minified
      // against its own symbol set
      const quote = String.fromCharCode(39);
      const input = style('.outer{color:red}') + '<p class="outer"></p>' +
        `<iframe srcdoc=${quote}<style>.inner{color:blue}.gone{color:red}</style><p class="inner">hi</p>${quote}></iframe>`;
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(output.includes('.inner'), 'A class the nested document uses should survive');
      assert.ok(!output.includes('.gone'), 'A class nothing uses should still go');
      assert.ok(output.includes('.outer'), 'The outer document should be unaffected');
    });

    test('Scopes `iframe srcdoc` style sheets to the nested document', async () => {
      // Parent styles do not reach into the nested browsing context, and vice
      // versa: A parent rule only the `srcdoc` uses goes, the `srcdoc`’s own stays
      const quote = String.fromCharCode(39);
      const input = style('.outer{color:red}.inner{color:green}') + '<p class="outer"></p>' +
        `<iframe srcdoc=${quote}<style>.inner{color:blue}</style><p class="inner">hi</p>${quote}></iframe>`;
      const output = await minify(input, { minifyCSS: true, removeUnusedCSS: true });

      assert.ok(!output.includes('color:green'), 'A parent rule only the nested document references should go');
      assert.ok(output.includes('color:#00f'), 'The nested document’s own rule should stay');
      assert.ok(output.includes('color:red'), 'The parent’s referenced rule should stay');
    });

    test('Reads an entity-encoded `srcdoc` document', async () => {
      // Without a literal style element in the parent, the symbols come from the
      // decoded `srcdoc` markup alone
      const output = await minify(
        '<iframe srcdoc="&lt;style&gt;.used{color:red}.gone{color:blue}&lt;/style&gt;&lt;p class=&#39;used&#39;&gt;x&lt;/p&gt;"></iframe>',
        { minifyCSS: true, removeUnusedCSS: true }
      );

      assert.ok(output.includes('.used'), 'A class the nested document uses should survive');
      assert.ok(!output.includes('.gone'), 'A class nothing uses should still go');
    });

    test('Reads a start tag past a `>` inside a quoted attribute value', async () => {
      // The tag ends where the parser says it does, so `id` is still an attribute
      const output = await minify(
        '<style media="(min-width:0)" title="a>b" id="theme">#theme{color:red}.gone{color:red}</style><p></p>',
        { minifyCSS: true, removeUnusedCSS: true }
      );

      assert.ok(output.includes('#theme'), '`id` after a `>`-carrying value should still be read');
      assert.ok(!output.includes('.gone'), 'Unreferenced rules should still be removed');
    });

    describe('Case sensitivity by document mode', () => {
      const options = { minifyCSS: true, removeUnusedCSS: true };
      const sheet = '<style>.Menu{color:red}#Main{color:#00f}</style>';
      const sheetEmpty = '<style></style>';
      const body = '<p class="menu" id="main">a</p>';
      const doctypeQuirks = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2//EN">';
      const doctypeLimitedQuirks = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">';

      test('Ignores ASCII case in quirks mode', async () => {
        for (const input of [
          doctypeQuirks + sheet + body,
          doctypeQuirks + '<style>.menu{color:red}#main{color:#00f}</style><p class="MENU" id="Main">a</p>',
          doctypeQuirks + '<style>.Menu{color:red}</style><p>a</p><script>document.body.className="menu"</script>'
        ]) {
          assert.strictEqual(await minify(input, options), input);
        }
        assert.strictEqual(
          await minify(doctypeQuirks + '<style>.Menu,.Gone{color:red}.gone{color:#00f}</style>' + body, options),
          doctypeQuirks + '<style>.Menu{color:red}</style>' + body
        );
      });

      test('Keeps non-ASCII case apart in quirks mode', async () => {
        assert.strictEqual(
          await minify(doctypeQuirks + '<style>.\\c4 B{color:red}.\\e4 B{color:#00f}</style><p class="äb">a</p>', options),
          doctypeQuirks + '<style>.äB{color:#00f}</style><p class="äb">a</p>'
        );
      });

      test('Compares exactly in no-quirks and limited-quirks mode', async () => {
        for (const start of ['<!doctype html>', '\uFEFF<!doctype html>', '<!-- a --> <!----><!doctype html>', doctypeLimitedQuirks]) {
          assert.strictEqual(await minify(start + sheet + body, options), start + sheetEmpty + body);
        }
      });

      test('Ignores case where the mode is unknown', async () => {
        // Text before the doctype may make browsers ignore it, as does markup
        for (const start of ['', '<?php x ?><!doctype html>', '<!-- <!doctype html> -->']) {
          assert.strictEqual(await minify(start + sheet + body, options), start + sheet + body);
        }
      });

      test('Goes by the doctype `useShortDoctype` writes', async () => {
        const optionsShort = { ...options, useShortDoctype: true };
        assert.strictEqual(await minify(doctypeQuirks + sheet + body, optionsShort), '<!doctype html>' + sheetEmpty + body);
        // Without a doctype, there is none to write, and an ignored one stays
        assert.strictEqual(await minify(sheet + body, optionsShort), sheet + body);
        assert.strictEqual(
          await minify('<!-- htmlmin:ignore -->' + doctypeQuirks + '<!-- htmlmin:ignore -->' + sheet + body, optionsShort),
          doctypeQuirks + sheet + body
        );
      });

      test('Compares exactly in `srcdoc`', async () => {
        const frame = content => `<iframe srcdoc='${content}'></iframe>`;
        // `srcdoc` is in no-quirks mode, whatever its doctype and the parent’s mode
        for (const start of ['', doctypeQuirks]) {
          assert.strictEqual(await minify(doctypeQuirks + frame(start + sheet + body), options), doctypeQuirks + frame(start + sheetEmpty + body));
        }
      });

      test('Honors the safelist regardless of case where class names are', async () => {
        const css = '<style>.Is-open{color:red}.JS-a{color:#00f}</style><p>a</p>';
        const optionsSafelist = { minifyCSS: true, removeUnusedCSS: { safelist: ['is-Open', /^js-/] } };
        assert.strictEqual(await minify(doctypeQuirks + css, optionsSafelist), doctypeQuirks + css);
        assert.strictEqual(await minify('<!doctype html>' + css, optionsSafelist), '<!doctype html><style></style><p>a</p>');
      });

      test('Does not leak results between modes through the CSS cache', async () => {
        for (let i = 0; i < 2; i++) {
          assert.strictEqual(await minify('<!doctype html>' + sheet + body, options), '<!doctype html>' + sheetEmpty + body);
          assert.strictEqual(await minify(doctypeQuirks + sheet + body, options), doctypeQuirks + sheet + body);
        }
      });
    });

    test('Honors safelisted elements regardless of case', async () => {
      // Type selectors match HTML elements case-insensitively in any mode
      const input = style('Dialog{color:red}') + '<p></p>';
      assert.strictEqual(styleOf(await minify(input, { minifyCSS: true, removeUnusedCSS: { safelist: ['dialog'] } })), 'Dialog{color:red}');
    });

    test('Leaves a document without a style sheet exactly as `minifyCSS` alone would', async () => {
      const input = '<p class="a" data-x="b"></p><script>el.classList.add("c")</script>';
      const baseline = await minify(input, { minifyCSS: true });

      assert.strictEqual(await minify(input, { minifyCSS: true, removeUnusedCSS: true }), baseline);
    });
  });

  test('Keeps `style` and `media` attributes as written that don’t end where CSS around them would', async () => {
    // Browsers ignore what’s in or behind braces, while in a rule, it applies
    for (const input of [
      '<p style="color:#ff0000}*{position:fixed}*{inset:0">x</p>',
      '<p style="color:#ff0000;@media all{position:fixed}">x</p>',
      '<p style="color:#ff0000;&{position:fixed}">x</p>',
      '<link rel="stylesheet" href="a" media="(a:b){}@media screen">',
      // Nor may the value take in the brace behind it
      '<p style="color:#ff0000;--a:\'b">x</p>',
      '<p style="color:#ff0000;--a:url(b">x</p>',
      '<p style="color:#ff0000;--a:b\\">x</p>'
    ]) {
      assert.strictEqual(await minify(input, { minifyCSS: true }), input);
      assert.strictEqual(await minify(input, { minifyCSS: { errorRecovery: false }, continueOnMinifyError: false }), input);
    }

    for (const [input, output] of [
      [`<p style="color:#ff0000;--a:'}{'">x</p>`, `<p style='color:red;--a:"}{"'>x</p>`],
      ['<p style="color:#ff0000;--a:url(});--b:\\}">x</p>', '<p style="color:red;--a:url(});--b:\\}">x</p>'],
      ['<p style="color:#ff0000/* } */">x</p>', '<p style="color:red">x</p>']
    ]) {
      assert.strictEqual(await minify(input, { minifyCSS: true }), output);
    }
  });

  test('Minifies CSS around `htmlmin:ignore` blocks', async () => {
    const ignore = '<!-- htmlmin:ignore -->';
    const sources = [
      [`<style>a::before { content: 'x${ignore}b  c${ignore}y' }</style>`, '<style>a:before{content:"xb  cy"}</style>'],
      [`<style>a { color: ${ignore}RED${ignore} ; top: 0 }</style>`, '<style>a{color:RED;top:0}</style>'],
      [`<p style="color : ${ignore}RED${ignore} ; top : 0">x</p>`, '<p style="color:RED;top:0">x</p>']
    ];
    for (const [source = '', output] of sources) {
      assert.strictEqual(await minify(source, { minifyCSS: true }), output);
    }
  });

  test('Keeps CSS as written where minifying could break or lose an `htmlmin:ignore` block', async () => {
    const ignore = '<!-- htmlmin:ignore -->';
    const sources = [
      `<style>a { color: red } ${ignore}b { color : blue }${ignore} c { color: red }</style>`,
      `<style>a { color: ${ignore}red } b { top: 0${ignore} ; left : 0 }</style>`,
      `<style>a ${ignore}:unknown${ignore} { color: red }  b { color: red }</style>`,
      `<style>a { margin : 0 ; margin${ignore}-top${ignore} : 1px }</style>`,
      `<style>a { color: ${ignore}red${ignore}; color: blue }</style>`,
      `<style>/* ${ignore}x${ignore} */ a { top : 0 }</style>`
    ];
    for (const source of sources) {
      assert.strictEqual(await minify(source, { minifyCSS: true }), source.replaceAll(ignore, ''));
    }
    // Other style sheets are still minified
    assert.strictEqual(
      await minify(`${sources[0]}<style>p { color: red }</style>`, { minifyCSS: true }),
      `${sources[0]?.replaceAll(ignore, '')}<style>p{color:red}</style>`
    );
  });

  describe('`canMinifyCSS`', () => {
    test('Leaves the CSS unminified on a `false` return', async () => {
      const input = '<style>body { color: red; font-size: 12px; }</style>';
      assert.strictEqual(await minify(input, { minifyCSS: true, canMinifyCSS: () => false }), input);
      const encoded = '<p style="font-family: &quot;Open Sans&quot;">x</p>';
      assert.strictEqual(await minify(encoded, { minifyCSS: true, canMinifyCSS: () => false }), encoded);
      assert.strictEqual(
        await minify(input, { minifyCSS: true, canMinifyCSS: () => true }),
        '<style>body{color:red;font-size:12px}</style>'
      );
    });

    test('Passes the CSS and its type to the hook', async () => {
      const received = [];
      const input = '<style>body { color: red; }</style><p style="margin: 0;"></p><link rel="stylesheet" href="a.css" media="screen and (min-width: 100px)">';
      await minify(input, {
        minifyCSS: true,
        canMinifyCSS: (text, type) => {
          received.push([text, type]);
          return true;
        }
      });
      assert.deepStrictEqual(received, [
        ['body { color: red; }', undefined],
        ['margin: 0;', 'inline'],
        ['screen and (min-width: 100px)', 'media']
      ]);
    });

    test('Pieces of CSS are exempted individually', async () => {
      const input = '<style>.keep { color: red; }</style><style>.skip { color: blue; }</style>';
      const result = await minify(input, {
        minifyCSS: true,
        canMinifyCSS: text => text.includes('.keep')
      });
      assert.strictEqual(result, '<style>.keep{color:red}</style><style>.skip { color: blue; }</style>');
    });

    test('Exempts attributes by type', async () => {
      const input = '<div style="color: red; font-size: 12px;"></div><link rel="stylesheet" href="a.css" media="screen and (min-width: 100px)"><style>body { color: blue; }</style>';
      const result = await minify(input, {
        minifyCSS: true,
        canMinifyCSS: (_, type) => type === 'inline'
      });
      assert.strictEqual(result, '<div style="color:red;font-size:12px"></div><link rel="stylesheet" href="a.css" media="screen and (min-width: 100px)"><style>body { color: blue; }</style>');
    });

    test('Keeps the URLs and unused rules of exempted CSS', async () => {
      const input = '<style>.a { background: url(https://example.com/x/a.png); } .unused { color: red; }</style><div class="a" style="background: url(https://example.com/x/b.png)"></div>';
      const options = { minifyCSS: true, minifyURLs: 'https://example.com/x/', removeUnusedCSS: true };
      assert.strictEqual(
        await minify(input, options),
        '<style>.a{background:url(/x/a.png)}</style><div class="a" style="background:url(/x/b.png)"></div>'
      );
      assert.strictEqual(await minify(input, { ...options, canMinifyCSS: () => false }), input);
    });

    test('Does not call the hook when `minifyCSS` is a function', async () => {
      let calls = 0;
      const logs = [];
      const input = '<style>body { color: red; }</style>';
      const result = await minify(input, {
        minifyCSS: text => text.replace(/\s+/g, ''),
        canMinifyCSS: () => {
          calls++;
          return false;
        },
        log: message => logs.push(String(message))
      });
      assert.strictEqual(result, '<style>body{color:red;}</style>');
      assert.strictEqual(calls, 0);
      assert.ok(logs.some(message => message.includes('canMinifyCSS') && message.includes('function of your own')));
    });

    test('Reports setting the hook without `minifyCSS`', async () => {
      const logs = [];
      await minify('<style>body { color: red; }</style>', {
        canMinifyCSS: () => true,
        log: message => logs.push(String(message))
      });
      assert.ok(logs.some(message => message.includes('canMinifyCSS') && message.includes('minifyCSS')));
    });

    test('Leaves the CSS unminified when the hook throws, or rejects without `continueOnMinifyError`', async () => {
      const input = '<style>body { color: red; }</style>';
      const canMinifyCSS = () => { throw new Error('Hook failure'); };
      const logs = [];
      const result = await minify(input, {
        minifyCSS: true,
        canMinifyCSS,
        log: message => logs.push(String(message))
      });
      assert.strictEqual(result, input);
      assert.ok(logs.some(message => message.includes('Hook failure')));

      await assert.rejects(minify(input, { minifyCSS: true, continueOnMinifyError: false, canMinifyCSS }), /Hook failure/);
    });

    test('Treats a hook that returns a promise as an error, whether it resolves or rejects', async () => {
      const input = '<style>body { color: red; }</style>';
      for (const canMinifyCSS of [async () => false, () => Promise.reject(new Error('Hook failure'))]) {
        const logs = [];
        const result = await minify(input, {
          minifyCSS: true,
          canMinifyCSS,
          log: message => logs.push(String(message))
        });
        assert.strictEqual(result, input, 'The CSS should be left unminified');
        assert.ok(logs.some(message => message.includes('`canMinifyCSS` must return a boolean')));
        await assert.rejects(minify(input, { minifyCSS: true, continueOnMinifyError: false, canMinifyCSS }), TypeError);
      }
    });
  });

  // Lightning CSS crashes the process on these, which fails this whole file
  describe('Deeply nested CSS', () => {
    const nest = (opener, content, closer, depth) => opener.repeat(depth) + content + closer.repeat(depth);
    const MESSAGE = /CSS is nested too deeply/;

    test('Leaves CSS as written that would exhaust the stack', async () => {
      const depth = 20000;
      const inputs = [
        `<style>${nest('a{', 'color:red', '}', depth)}</style>`,
        `<style>${'a{'.repeat(depth)}</style>`,
        `<style>${nest('@media print{', 'a{color:red}', '}', depth)}</style>`,
        `<style>${nest(':not(', 'a', ')', depth)}{color:red}</style>`,
        `<style>@supports ${nest('(', 'color:red', ')', depth)}{a{color:red}}</style>`,
        `<style>a{color:${nest('color-mix(in srgb,red,', 'blue', ')', depth)}}</style>`,
        `<p style="width:${nest('calc(', '1px + 1em', ')', depth)}">x</p>`,
        `<style media="${nest('(', 'width>1px', ')', depth)}">a{color:red}</style>`
      ];
      for (const input of inputs) {
        const logs = [];
        assert.strictEqual(await minify(input, { minifyCSS: true, log: message => logs.push(String(message)) }), input);
        assert.ok(logs.some(message => MESSAGE.test(message)), input.slice(0, 40));
        await assert.rejects(minify(input, { minifyCSS: true, continueOnMinifyError: false }), MESSAGE);
      }
    });

    test('Leaves CSS as written that would take exponential time', async () => {
      const depth = 40;
      const values = [
        nest('calc(', 'x', ')', depth),
        'calc('.repeat(depth),
        nest('calc(1px + ', 'var(--a)', ')', depth),
        nest('min(1px,max(1px,', 'x', '))', depth),
        nest('CA\\4c c((', 'x', '))', depth),
        nest('light-dark(', 'red', ')', depth)
      ];
      for (const value of values) {
        const input = `<style>a{width:${value}}</style>`;
        assert.strictEqual(await minify(input, { minifyCSS: true }), input);
      }
    });

    test('Finds nesting behind brackets that don’t count', async () => {
      const rules = 'a{'.repeat(20000);
      const prefixes = [
        'a{/*}*/',
        'a{b:"}";',
        'a{b:"\\"}";',
        'a{b:(}',
        'a{b:url(}"/*);',
        'a{b:url(\u00a0");',
        'a{b:\\75 rl("");',
        'a{b:\0url(',
        // No whitespace in CSS, but part of the name
        'a{b:\u00a0url(x")")}',
        'a{b:\ufeffurl(x")")}'
      ];
      const inputs = prefixes.map(prefix => prefix + rules);
      inputs.push(`a{b:\u00a0url(x")");width:${'calc('.repeat(40)}`);
      for (const input of inputs) {
        await assert.rejects(minify(`<style>${input}</style>`, { minifyCSS: true, continueOnMinifyError: false }), MESSAGE, input.slice(0, 40));
      }
    });

    test('Minifies CSS nested within reason', async () => {
      const cases = [
        [nest('a { ', 'color: red', ' }', 50), `a{${nest('& a{', 'color:red', '}', 49)}}`],
        // Brackets in strings, comments, and URLs open nothing
        [`a { content: "${'('.repeat(200)}" } /* ${'{'.repeat(200)} */`, `a{content:"${'('.repeat(200)}"}`],
        [`a { background: url(${'%7B{'.repeat(200)}) }`, `a{background:url(${'%7B{'.repeat(200)})}`],
        // Many functions, but not within each other
        [`a { --x: ${'constructor() '.repeat(200).trim()} }`, `a{--x:${'constructor() '.repeat(200).trim()}}`],
        [`a { margin: ${'calc(1px + 1em) '.repeat(4).trim()} } `.repeat(20), 'a{margin:calc(1px + 1em)}'],
        [`a { width: ${nest('calc(1em + ', '1px', ')', 5)} }`, 'a{width:calc(5em + 1px)}']
      ];
      for (const [css, output] of cases) {
        assert.strictEqual(await minify(`<style>${css}</style>`, { minifyCSS: true, continueOnMinifyError: false }), `<style>${output}</style>`);
      }
    });
  });

  test('Keeps characters escaped that HTML doesn’t allow', async () => {
    const input = '<style>a::before { content: "\\80 b\\fffe" } .\\9f c { color: red }</style>';
    assert.strictEqual(await minify(input, { minifyCSS: true }), '<style>a:before{content:"\\80 b\\fffe "}.\\9f c{color:red}</style>');
  });
});