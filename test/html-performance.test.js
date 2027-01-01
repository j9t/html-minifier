import { describe, test } from 'node:test';
import assert from 'node:assert';
import { minify } from '../src/htmlminifier.js';
import { assertLinearGrowth } from './timing.js';

// Kept apart from html.test.js so that these slower tests run in parallel with it, in their own
// process (see `assertLinearGrowth`)
describe('HTML performance', () => {
  test('Avoids ReDoS on a long unclosed end tag', async () => {
    // A long end-tag name with no closing `>` (e.g., `</aaaa…`) makes the end-tag regex backtrack
    // quadratically (O(n²)), so the parser skips that regex when no `>` lies ahead: 500,000
    // chars take ~30 s per call that way, ~1 ms without
    const unclosed = (/** @type {number} */ count) => '<body></' + 'a'.repeat(count);

    // `continueOnParseError` recovers, treating the unterminated end tag as text
    await assertLinearGrowth(async count => {
      assert.strictEqual(await minify(unclosed(count), { continueOnParseError: true }), unclosed(count));
    }, 50000, 'Parsing an unclosed end tag');

    // The default path throws a parse error—but must do so promptly, not after an O(n²) scan
    await assertLinearGrowth(async count => {
      await assert.rejects(minify(unclosed(count)), { message: /^Parse error at line 1, column 7/ });
    }, 50000, 'Raising a parse error on an unclosed end tag');

    // Sanity: A well-formed long end tag is unaffected by the guard
    const longName = 'a'.repeat(500000);
    const nested = '<x-' + longName + '>hi</x-' + longName + '>';
    assert.strictEqual(await minify(nested), nested);
  });

  test('Stays cheap on end tags that are never complete', async () => {
    // Scanning for the end tag with a regex lazy enough to skip the content rescans the rest
    // of the input at every near match
    for (const tag of ['textarea', 'script']) {
      await assertLinearGrowth(async count => {
        const input = `<${tag}>` + `</${tag} `.repeat(count);
        assert.strictEqual(await minify(input), input, tag);
      }, 10000, `Scanning \`${tag}\``);
    }
  });

  test('Stays cheap on comments that are never terminated', async () => {
    // Searching for the end of a comment that has none rescans the rest of the input, at
    // every opener. Only `continueOnParseError` reaches the second one—without it the first
    // ends the run—so that is where this turns quadratic.
    for (const opener of ['<!--', '<![']) {
      await assertLinearGrowth(async count => {
        const input = opener.repeat(count);
        assert.strictEqual(await minify(input, { continueOnParseError: true }), input, opener);
      }, 50000, `Scanning \`${opener}\``);
    }
  });

  test('Stays cheap on custom fragments that are never closed', async () => {
    // Running the patterns as a regex costs O(n²) here
    await assertLinearGrowth(count => minify('<p>' + '<% '.repeat(count) + '</p>', { continueOnParseError: true }), 20000, 'Scanning unclosed fragments');
  });

  // The patterns are those the README recommends
  test('Stays cheap on template syntax that is never closed', async () => {
    const angular = [/\{\{[\s\S]{0,1000}?\}\}/, /@(?:case|default|defer|else|empty|error|for|if|let|loading|placeholder|switch)\b(?:\s*\([^)]{0,1000}\))?/];
    const pug = [/!\{[^}]*?\}/, /#\{[^}]*?\}/, /#\[[^\]]*?\]/];
    const razor = [/@\*[\s\S]*?\*@/, /@\{[^}]*?\}/, /@(?:[a-z_][\w.]*)?(?:\s*\([^)]{0,1000}\))?/i];
    const svelte = [/\{[^}]*?\}/];
    const velocity = [/\$!?\{?[a-z][\w.]*(?:\([^)]{0,1000}\))?/i, /#\{?(?:define|else|elseif|end|evaluate|foreach|if|include|macro|parse|set)\b\}?(?:\s*\([^)]{0,1000}\))?/];
    for (const [ignoreCustomFragments, part] of /** @type {Array<[RegExp[], string]>} */ ([
      [angular, '@if ('],
      [pug, '!{'],
      [pug, '#['],
      [razor, '@{'],
      [razor, '@a ('],
      [svelte, '{'],
      [velocity, '$a('],
      [velocity, '#if (']
    ])) {
      await assertLinearGrowth(count => minify(`<p>${part.repeat(count)}</p>`, { ignoreCustomFragments, strictCustomFragments: true }), 5000, `Scanning \`${part}\``);
    }
  });

  test('Keeps character references that may escape template syntax in linear time', async () => {
    await assertLinearGrowth(count => minify(`<p title="${'&#36;'.repeat(count)}">${'&#36;'.repeat(count)}</p>`, { decodeEntities: true }), 10000, 'Keeping references');
  });

  test('Prevents ReDoS in custom fragments processing', async () => {
    // Long whitespace that a backtracking pattern would scan quadratically
    const options = {
      ignoreCustomFragments: [/<%[\s\S]*?%>/g, /<\?[\s\S]*?\?>/g],
      collapseWhitespace: true
    };

    await assertLinearGrowth(async count => {
      const longWhitespace = ' '.repeat(count);

      // Long whitespace before custom fragment
      let result = await minify(`<div>${longWhitespace}<?php echo "test"; ?></div>`, options);
      assert.strictEqual(result, '<div> <?php echo "test"; ?></div>');

      // Multiple consecutive fragments with long whitespace
      result = await minify(`<div>${longWhitespace}<?php echo "test1"; ?>${longWhitespace}<?php echo "test2"; ?>${longWhitespace}</div>`, options);
      assert.strictEqual(result, '<div> <?php echo "test1"; ?> <?php echo "test2"; ?> </div>');
    }, 10000, 'Processing whitespace around fragments');
  });

  test('Avoids ReDoS on long whitespace inside a custom fragment', async () => {
    // Splitting a fragment’s leading and trailing whitespace off took a regex that backtracked
    // quadratically over inner whitespace runs: ~3 s for 64,000 chars, with default options
    await assertLinearGrowth(async count => {
      const input = '<p><?php a' + ' '.repeat(count) + 'a ?></p>';
      assert.strictEqual(await minify(input), input);
    }, 20000, 'Splitting fragment whitespace');
  });

  test('Avoids ReDoS on a long tagless `htmlmin:ignore` block', async () => {
    // Finding the block’s last tag (for whitespace collapsing before the next element) took a
    // regex that backtracked quadratically over content without tags: ~3 s for 64,000 chars
    await assertLinearGrowth(async count => {
      const content = 'a'.repeat(count);
      const result = await minify('<!-- htmlmin:ignore -->' + content + '<!-- htmlmin:ignore -->b<p>y</p>', { collapseWhitespace: true });
      assert.strictEqual(result, content + 'b<p>y</p>');
    }, 20000, 'Scanning ignored content');
  });

  test('Avoids ReDoS on long runs that a pattern matches in part', async () => {
    for (const [label, char, toInput, options] of /** @type {Array<[string, string, (run: string) => string, object]>} */ ([
      ['text', ' ', run => `a${run}b`, {}],
      ['comment', ' ', run => `<!--a${run}b-->`, {}],
      ['attribute', ' ', run => `<p title="a${run}b">x</p>`, {}],
      ['text beside a custom fragment', ' ', run => `<p>a${run}b<?php c ?></p>`, {}],
      ['`srcset` whitespace', ' ', run => `<img srcset="a${run}b">`, {}],
      ['`srcset` commas', ',', run => `<img srcset="a${run}b, c">`, {}],
      ['script `type`', ' ', run => `<script type="a${run}b"></script>`, {}],
      ['`style` attribute', ' ', run => `<p style="a:b${run}c;">x</p>`, {}],
      ['viewport `meta`', '1', run => `<meta name="viewport" content="${run}">`, {}],
      ['no-break spaces', '\xA0', run => `<p>a${run}b</p>`, { collapseWhitespace: true }],
      // Text before `<html>` isn’t collapsed beforehand
      ['text with `collapseNoBreakSpaces`', ' ', run => `&nbsp;a${run}b<html>`, { collapseWhitespace: true, collapseNoBreakSpaces: true }],
      ['text with `collapseNoBreakSpaces` and `decodeEntities`', ' ', run => `&nbsp;a${run}b<html>`, { collapseWhitespace: true, collapseNoBreakSpaces: true, decodeEntities: true }],
      ['text with `collapseNoBreakSpaces` and `preserveLineBreaks`', '\n', run => `&nbsp;a${run}b<html>`, { collapseWhitespace: true, collapseNoBreakSpaces: true, preserveLineBreaks: true }],
      ['script in a comment', '\n', run => `<script><!--${run}a()</script>`, { minifyJS: true }],
      ['CSS `url()`', 'url(', run => `<style>a{b:${run}}</style>`, { continueOnMinifyError: true, minifyCSS: true, minifyURLs: true }]
    ])) {
      await assertLinearGrowth(count => minify(toInput(char.repeat(count)), options), 20000, `Processing ${label}`);
    }
  });

  test('Closes elements inside nested `noframes` elements in linear time', async () => {
    await assertLinearGrowth(count => minify('<noframes>'.repeat(count) + '<b>x</b>'.repeat(count)), 20000, 'Closing elements');
  });

  test('Reads end tags with quoted values in linear time', async () => {
    for (const run of ['</b a="<">', '</b a=">', "</b a='<b>\"", '</b "<', '</b a="']) {
      await assertLinearGrowth(count => minify(run.repeat(count)).catch(() => {}), 10000, `Reading \`${run}\``);
      await assertLinearGrowth(count => minify('<textarea>' + run.repeat(count)).catch(() => {}), 10000, `Reading \`${run}\` in \`textarea\``);
    }
  });

  test('Reads text before `htmlmin:ignore` comments in linear time', async () => {
    for (const run of ['a', '<', 'a<!-- htmlmin:ignore -->', '<a b= ']) {
      await assertLinearGrowth(count => minify(run.repeat(count) + '<!-- htmlmin:ignore -->' + run.repeat(count) + '<!-- htmlmin:ignore -->', { continueOnParseError: true }), 10000, `Reading \`${run}\``);
    }
  });

  test('Reads stray end tags in deeply nested elements in linear time', async () => {
    // Not open, out of scope, behind a special element, and beyond a table
    for (const [before, open, stray] of /** @type {Array<[string, string, string]>} */ ([
      ['', '<div>', '</b>'],
      ['<p><button>', '<div>', '</p>'],
      ['<x-a><div>', '<span>', '</x-a><i></i>'],
      ['<b><table><tr><td>', '<span>', '</b>']
    ])) {
      await assertLinearGrowth(count => minify(before + open.repeat(count) + stray.repeat(count)), 10000, `Reading \`${stray}\``);
    }
  });

  test('Closes elements from behind many open ones in linear time', async () => {
    for (const [before, open, close, options] of /** @type {Array<[string, string, string, object]>} */ ([
      ['', '<div>', '</b>', {}],
      ['', '<div>', 'x </b>', { collapseWhitespace: true }],
      ['', '<div>', '</b>', { removeEmptyElements: true }],
      ['<pre>', '<div>', '</b>', { collapseWhitespace: true }],
      ['', '<form><div>', '</b></form><form>', {}]
    ])) {
      await assertLinearGrowth(count => minify(before + '<b>'.repeat(count) + open.repeat(count) + close.repeat(count), options), 10000, `Closing \`${close}\` in \`${before}\` with ${JSON.stringify(options)}`);
    }
  });

  test('Looks for tags behind end tags in linear time', async () => {
    for (const [open, close, after, options] of /** @type {Array<[string, string, string, object]>} */ ([
      ['<html><div>', '</html>', '', {}],
      ['<html><div>', '</html>', '<b>', {}],
      ['<html><div>', '</html>', '<% a %>', {}],
      ['<html><div>', '</html>', '<% <b> %>', {}],
      ['<svg><desc>', '</desc></svg>', '', { keepClosingSlash: true }]
    ])) {
      await assertLinearGrowth(count => minify(open.repeat(count) + '<b/>' + close.repeat(count) + after, options), 10000, `Reading \`${close}\` before \`${after}\``);
    }
  });

  test('Tracks formatting elements that blocks closed in linear time', async () => {
    for (const markup of ['<div><b>x</div>', '<div><b>x</div></i>']) {
      await assertLinearGrowth(count => minify(markup.repeat(count)), 10000, `Tracking \`${markup}\``);
    }
  });

  test('Collapses whitespace between elements that don’t render in linear time', async () => {
    for (const element of ['<script>x</script>', '<link rel="x">']) {
      await assertLinearGrowth(count => minify('<p>' + `${element} `.repeat(count) + 'x', { collapseWhitespace: true }), 4000, `Processing \`${element}\``);
    }
  });

  test('Trims whitespace before nested inline end tags in linear time', async () => {
    for (const options of [{ collapseWhitespace: true }, { collapseWhitespace: true, preserveLineBreaks: true }]) {
      await assertLinearGrowth(depth => minify('<b>'.repeat(depth) + 'x' + ' </b>'.repeat(depth), options), 4000, 'Minifying');
    }
    await assertLinearGrowth(depth => minify('<b>'.repeat(depth) + 'x' + ' <!-- --></b>'.repeat(depth), { collapseWhitespace: true, removeComments: true }), 4000, 'Minifying');
    await assertLinearGrowth(depth => minify('<div>'.repeat(depth) + 'x' + '</div>'.repeat(depth), { collapseWhitespace: true, preserveLineBreaks: true }), 4000, 'Minifying');
  });

  test('Trims whitespace before end tags without start tags in linear time', async () => {
    // No start tag or text ends the walk back, only the start of the document or a `pre` element
    for (const [before, stray] of /** @type {Array<[string, string]>} */ ([['', '</p>'], ['', '</a>'], ['<pre>x</pre>', '</p>']])) {
      await assertLinearGrowth(count => minify(before + stray.repeat(count), { collapseWhitespace: true }), 4000, `Processing \`${before}${stray}\``);
    }
  });

  test('Trims whitespace before end tags behind text that keeps it in linear time', async () => {
    for (const [text, options] of /** @type {Array<[string, object]>} */ ([
      ['a ', { conservativeCollapse: true }],
      ['a\n', { preserveLineBreaks: true }],
      ['a\u00A0', {}]
    ])) {
      for (const stray of ['</p>', '</a></p>']) {
        await assertLinearGrowth(count => minify('<p>' + text + stray.repeat(count), { collapseWhitespace: true, ...options }), 4000, `Processing ${JSON.stringify(text + stray)}`);
      }
    }
  });

  test('Collapses whitespace in text that comes in many parts in linear time', async () => {
    for (const [unit, options] of /** @type {Array<[string, object]>} */ ([
      ['\u00A0<!-->', { removeComments: true }],
      ['\u2003<!-->', { removeComments: true }],
      ['\u00A0<!-->', {}],
      [' <!-->', { removeComments: true }],
      ['<% %><', { continueOnParseError: true }],
      ['<', { continueOnParseError: true, decodeEntities: true }]
    ])) {
      await assertLinearGrowth(count => minify(unit.repeat(count), { collapseWhitespace: true, ...options }), 8000, `Processing ${JSON.stringify(unit)}`);
    }
    for (const runs of [2, 4]) {
      await assertLinearGrowth(count => minify(`a${' <!-->'.repeat(count)}`.repeat(runs), { collapseWhitespace: true, removeComments: true }), 8000, `Processing ${runs} runs of comments`);
    }
    // No-break spaces stay, and so does whitespace that browsers render around them
    assert.strictEqual(await minify('<p>a\u00A0<!-- -->\u00A0 <!-- --> b <!-- --> c</p>', { collapseWhitespace: true, removeComments: true }), '<p>a\u00A0\u00A0 b c</p>');
  });

  test('Checks around `htmlmin:ignore` blocks in linear time', async () => {
    const marker = '<!-- htmlmin:ignore -->';
    for (const unit of [`{${marker}${marker}`, `<a title="${marker}a${marker}">`, `<% ${marker}a${marker} %>`]) {
      await assertLinearGrowth(count => minify(unit.repeat(count), { ignoreCustomFragments: [/\{\{[\s\S]*?\}\}/, /@\w+/, /<%[\s\S]*?%>/] }), 4000, `Processing \`${unit}\``);
    }
  });

  test('Trims trailing whitespace in linear time on deeply nested markup', async () => {
    // Each end tag walked back over all those before it
    await assertLinearGrowth(depth => minify('<div> a '.repeat(depth) + 'x' + ' </div>'.repeat(depth), { collapseWhitespace: true }), 2000, 'Minifying');
  });

  test('Sorts attributes and class names in linear time', async () => {
    const names = (/** @type {number} */ count) => Array.from({ length: count }, (_, i) => `a${i}`);
    const sorted = names(20000).sort(new Intl.Collator().compare).join(' ');
    assert.strictEqual(await minify(`<p ${names(20000).join(' ')}>`, { sortAttributes: true }), `<p ${sorted}>`);
    assert.strictEqual(await minify(`<p class="${names(20000).join(' ')}">`, { sortClassNames: true }), `<p class="${sorted}">`);

    for (const lists of /** @type {Array<(all: string[]) => string[][]>} */ ([
      all => [all],
      all => [all, all.toReversed()],
      all => [all, all.slice(1), ['a1', 'b']],
      all => [all.flatMap(name => [name, name])],
      // Each list nests sorters of its own
      all => all.slice(0, Math.sqrt(10 * all.length)).map((name, _, some) => some.filter(other => other !== name))
    ])) {
      await assertLinearGrowth(count => minify(lists(names(count)).map(list => `<p ${list.join(' ')}>`).join(''), { sortAttributes: true }), 2000, 'Sorting attributes');
      await assertLinearGrowth(count => minify(lists(names(count)).map(list => `<p class="${list.join(' ')}">`).join(''), { sortClassNames: true }), 2000, 'Sorting class names');
    }
  });

  test('Removes repeated comments and empty elements in linear time', async () => {
    const comments = { collapseWhitespace: true, removeComments: true };
    const elements = { collapseWhitespace: true, removeEmptyElements: true };
    assert.strictEqual(await minify('<div>x</div>' + '<!--c--> '.repeat(3) + '<div>y</div>', comments), '<div>x</div><div>y</div>');

    for (const [before, part, after, options] of [
      ['<div>x</div>', '<!--c--> ', '<div>y</div>', comments],
      ['<div>x ', '<span></span> ', 'y</div>', elements],
      ['<div>x ', '<div></div> ', 'y</div>', elements],
      ['<div>x ', '<script></script> ', 'y</div>', elements],
      ['<div>x ', '<!--c--><b></b> ', 'y</div>', elements]
    ]) {
      await assertLinearGrowth(count => minify(before + part.repeat(count) + after, options), 10000, `Removing ${part.trim()}`);
    }
  });
});