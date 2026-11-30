import { describe, test } from 'node:test';
import assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import HTMLMinifier from '../../src/htmlminifier.js';
import { defaultOptions as siteDefaultOptions } from '../lib/option-defaults.js';
import { example } from '../lib/example.js';
import { changedOptionIds, matchesFilter, optionFilterText } from '../lib/filter.js';
import { getOptions } from '../lib/options.js';
import { annotateInvisibles } from '../lib/invisibles.js';
import { describeResult, describeTokens, prefersTokens, rememberTokens } from '../lib/stats.js';
import { decodeState, encodeState } from '../lib/state.js';

// The web version takes LZ-String from a script the page loads, which is read the way a page
// would read it: as a script that hands itself to whatever holds it
const lzString = { exports: {} };
new Function('module', readFileSync(new URL('../public/lz-string.min.js', import.meta.url), 'utf8'))(lzString);
const LZString = lzString.exports;
globalThis.LZString = LZString;

const defaultOptions = [
  { id: 'collapseWhitespace', type: 'checkbox', checked: true },
  { id: 'removeComments', type: 'checkbox', checked: false },
  { id: 'maxLineLength', type: 'number', value: '' }
];

/** @param {Partial<{input: string, options: object[], showInvisibles: boolean}>} state */
const roundTrip = (state) => decodeState(encodeState({
  input: '',
  options: defaultOptions,
  defaultOptions,
  showInvisibles: false,
  ...state
}));

/**
 * @param {string} id
 * @param {string} value
 */
const textOption = (id, value) => ({ id, type: 'text', value });

describe('Web version', () => {
  describe('`getOptions`', () => {
    test('Reads a `/…/flags` pattern as the pattern it spells', () => {
      // The form the web version’s own `customAttrCollapse` example shows
      const options = getOptions([textOption('customAttrCollapse', '/ng-class/i')]);
      assert.ok(options.customAttrCollapse instanceof RegExp);
      assert.strictEqual(options.customAttrCollapse.source, 'ng-class');
      assert.strictEqual(options.customAttrCollapse.flags, 'i');
    });

    test('Reads a bare pattern as a source, carrying no flags', () => {
      const options = getOptions([textOption('customAttrCollapse', 'ng-class')]);
      assert.ok(options.customAttrCollapse instanceof RegExp);
      assert.strictEqual(options.customAttrCollapse.source, 'ng-class');
      assert.strictEqual(options.customAttrCollapse.flags, '');
    });

    test('Keeps each whitespace-separated pattern’s own flags', () => {
      const options = getOptions([textOption('ignoreCustomFragments', '/<%[\\s\\S]*?%>/ /\\{a%[\\s\\S]*?%a\\}/i')]);
      assert.deepStrictEqual(options.ignoreCustomFragments.map(re => [re.source, re.flags]), [
        ['<%[\\s\\S]*?%>', ''],
        ['\\{a%[\\s\\S]*?%a\\}', 'i']
      ]);
    });

    test('Drops a pattern that will not parse rather than throwing', (t) => {
      t.mock.method(console, 'warn', () => {});
      const options = getOptions([
        textOption('ignoreCustomFragments', '/<%[\\s\\S]*?%>/ /(/'),
        textOption('customAttrCollapse', '/(/')
      ]);
      assert.deepStrictEqual(options.ignoreCustomFragments.map(re => re.source), ['<%[\\s\\S]*?%>']);
      assert.strictEqual('customAttrCollapse' in options, false);
    });

    test('Warns about a risky fragment pattern rather than dropping it', (t) => {
      const warn = t.mock.method(console, 'warn', () => {});
      const options = getOptions([textOption('ignoreCustomFragments', '/a*a*/')]);
      assert.deepStrictEqual(options.ignoreCustomFragments.map(re => re.source), ['a*a*']);
      assert.ok(warn.mock.calls.length > 0);
    });

    test('Options that carry no pattern pass through as they are', () => {
      const options = getOptions([
        { id: 'collapseWhitespace', type: 'checkbox', checked: true },
        { id: 'maxLineLength', type: 'number', value: '80' },
        textOption('processScripts', 'text/html, text/ng-template'),
        textOption('removeComments', '')
      ]);
      assert.strictEqual(options.collapseWhitespace, true);
      assert.strictEqual(options.maxLineLength, 80);
      assert.deepStrictEqual(options.processScripts, ['text/html', 'text/ng-template']);
      assert.strictEqual('removeComments' in options, false);
    });

    test('Splits each list and pattern-list option as its definition types it', () => {
      const options = getOptions([
        textOption('inlineCustomElements', 'x-a, x-b'),
        textOption('removeEmptyElementsExcept', 'td'),
        textOption('customAttrAssign', '/\\$=/ /:=/'),
        textOption('ignoreCustomComments', '/^!/'),
        textOption('customEventAttributes', '/^on/ /^x-on:/')
      ]);
      assert.deepStrictEqual(options.inlineCustomElements, ['x-a', 'x-b']);
      assert.deepStrictEqual(options.removeEmptyElementsExcept, ['td']);
      assert.deepStrictEqual(options.customAttrAssign.map(re => re.source), ['\\$=', ':=']);
      assert.deepStrictEqual(options.ignoreCustomComments.map(re => re.source), ['^!']);
      assert.deepStrictEqual(options.customEventAttributes.map(re => re.source), ['^on', '^x-on:']);
    });
  });

  describe('`encodeState`/`decodeState`', () => {
    test('Carries the input as it was written', () => {
      assert.strictEqual(roundTrip({ input: '<p>Hello' })?.i, '<p>Hello');
    });

    test('Carries only options that stand apart from their default', () => {
      const options = [
        { id: 'collapseWhitespace', type: 'checkbox', checked: true },
        { id: 'removeComments', type: 'checkbox', checked: true },
        { id: 'maxLineLength', type: 'number', value: '80' }
      ];
      assert.deepStrictEqual(roundTrip({ options })?.o, { removeComments: true, maxLineLength: '80' });
    });

    test('Carries the “Show invisibles” view with the URL, and only when it is on', () => {
      assert.strictEqual(roundTrip({ showInvisibles: true })?.s, 1);
      assert.strictEqual('s' in (roundTrip({ showInvisibles: false }) ?? {}), false);
    });

    test('Reads a renamed option as the option it became', () => {
      const hash = LZString.compressToEncodedURIComponent(JSON.stringify({ i: '', o: { sortClassName: true } }));
      assert.deepStrictEqual(decodeState(hash)?.o, { sortClassNames: true });
    });

    test('Drops an option that no longer exists', () => {
      const hash = LZString.compressToEncodedURIComponent(JSON.stringify({ i: '', o: { html5: true, removeComments: true } }));
      assert.deepStrictEqual(decodeState(hash)?.o, { removeComments: true });
    });

    test('Takes a hash that will not decode as no state', () => {
      assert.strictEqual(decodeState('not-a-state'), null);
    });
  });

  describe('`optionFilterText`/`matchesFilter`/`changedOptionIds`', () => {
    const option = {
      id: 'removeEmptyElements',
      label: 'Remove empty elements',
      helpText: 'Remove all elements with empty contents (e.g., <code>&lt;td&gt;</code>)'
    };
    const text = optionFilterText(option);

    test('`optionFilterText` finds an option by its label, name, CLI flag, and description', () => {
      for (const query of ['remove empty', 'removeEmptyElements', '--remove-empty-elements', 'contents']) {
        assert.ok(matchesFilter(text, query), query);
      }
    });

    test('`optionFilterText` reads the description as text, not markup', () => {
      assert.ok(matchesFilter(text, '<td>'));
      assert.ok(!matchesFilter(text, 'code'));
    });

    test('`matchesFilter` ignores case and requires every word, in any order', () => {
      assert.ok(matchesFilter(text, 'ELEMENTS empty'));
      assert.ok(!matchesFilter(text, 'empty attributes'));
    });

    test('`matchesFilter` matches anything with an empty or blank query', () => {
      assert.ok(matchesFilter(text, ''));
      assert.ok(matchesFilter(text, '  '));
    });

    test('`changedOptionIds` names the options whose choice changed', () => {
      const before = [
        { id: 'collapseWhitespace', type: 'checkbox', checked: true },
        { id: 'removeComments', type: 'checkbox', checked: false },
        { id: 'maxLineLength', type: 'number', value: '' }
      ];
      const after = [
        { ...before[0] },
        { ...before[1], checked: true },
        { ...before[2], value: '80' }
      ];
      assert.deepStrictEqual(changedOptionIds(before, after), ['removeComments', 'maxLineLength']);
    });

    test('`changedOptionIds` takes a value of another type that reads the same as unchanged', () => {
      const before = [{ id: 'maxLineLength', type: 'number', value: '80' }];
      assert.deepStrictEqual(changedOptionIds(before, [{ ...before[0], value: 80 }]), []);
    });
  });

  describe('`annotateInvisibles`', () => {
    test('Escapes text that holds no invisible character, without marking it', () => {
      assert.strictEqual(annotateInvisibles('<p>a & b</p>'), '&lt;p&gt;a &amp; b&lt;/p&gt;');
    });

    test('Leaves single spaces and line breaks as they are', () => {
      assert.strictEqual(annotateInvisibles('a b c\nd\r\ne'), 'a b c\nd\r\ne');
    });

    test('Marks a tab within a line, so that it can be told from spaces', () => {
      assert.strictEqual(
        annotateInvisibles('a\tb'),
        'a<span class="invisible" title="U+0009 CHARACTER TABULATION">\t</span>b'
      );
    });

    test('Marks a run of spaces within a line space by space, so that it can be counted', () => {
      const space = '<span class="invisible space" title="U+0020 SPACE"> </span>';
      assert.strictEqual(annotateInvisibles('a  b   '), `a${space.repeat(2)}b${space.repeat(3)}`);
    });

    test('Marks a run of spaces after a tab within a line', () => {
      const space = '<span class="invisible space" title="U+0020 SPACE"> </span>';
      const tab = '<span class="invisible" title="U+0009 CHARACTER TABULATION">\t</span>';
      assert.strictEqual(annotateInvisibles('a\t  b'), `a${tab}${space.repeat(2)}b`);
    });

    test('Does not mark indentation, a run that opens a line', () => {
      assert.strictEqual(annotateInvisibles('  a\n    b\n\t  c\r  d'), '  a\n    b\n\t  c\r  d');
    });

    test('Does not mark indentation after a line or paragraph separator', () => {
      assert.strictEqual(
        annotateInvisibles('a\u2028  b\u2029\t  c'),
        'a<span class="invisible zero-width" title="U+2028 LINE SEPARATOR" data-marker="LS">\u2028</span>  b' +
        '<span class="invisible zero-width" title="U+2029 PARAGRAPH SEPARATOR" data-marker="PS">\u2029</span>\t  c'
      );
    });

    test('Marks a no-break space, keeping the character itself', () => {
      assert.strictEqual(
        annotateInvisibles('a\u00A0b'),
        'a<span class="invisible" title="U+00A0 NO-BREAK SPACE">\u00A0</span>b'
      );
    });

    test('Gives a zero-width character a marker to render', () => {
      assert.strictEqual(
        annotateInvisibles('a\u00ADb'),
        'a<span class="invisible zero-width" title="U+00AD SOFT HYPHEN" data-marker="SHY">\u00AD</span>b'
      );
    });

    test('Marks each character of a run on its own, so that runs can be counted', () => {
      const html = annotateInvisibles('\u00A0\u00A0\u202F');
      assert.strictEqual(html.match(/<span /g)?.length, 3);
      assert.ok(html.includes('U+202F NARROW NO-BREAK SPACE'));
    });

    test('Falls back to the code point for a control character', () => {
      assert.strictEqual(
        annotateInvisibles('\u0007'),
        '<span class="invisible zero-width" title="U+0007 CONTROL CHARACTER" data-marker="U+0007">\u0007</span>'
      );
    });

    test('Keeps the place of a null character, which HTML parsing drops, as a zero-width space', () => {
      assert.strictEqual(
        annotateInvisibles('a\u0000b'),
        'a<span class="invisible zero-width" title="U+0000 CONTROL CHARACTER" data-marker="U+0000">\u200B</span>b'
      );
    });

    test('Marks a bidi control by name', () => {
      assert.strictEqual(
        annotateInvisibles('a\u202Eb'),
        'a<span class="invisible zero-width" title="U+202E RIGHT-TO-LEFT OVERRIDE" data-marker="RLO">\u202E</span>b'
      );
    });

    test('Keeps the place of a bidi isolate control as a zero-width space, so as not to pair with the view’s isolates', () => {
      assert.strictEqual(
        annotateInvisibles('a\u2067b\u2069c'),
        'a<span class="invisible zero-width" title="U+2067 RIGHT-TO-LEFT ISOLATE" data-marker="RLI">\u200B</span>b' +
        '<span class="invisible zero-width" title="U+2069 POP DIRECTIONAL ISOLATE" data-marker="PDI">\u200B</span>c'
      );
    });

    test('Falls back to the code point for an unnamed default-ignorable character', () => {
      assert.strictEqual(
        annotateInvisibles('\u3164'),
        '<span class="invisible zero-width" title="U+3164 INVISIBLE CHARACTER" data-marker="U+3164">\u3164</span>'
      );
    });

    test('Marks an invisible character outside the BMP whole', () => {
      assert.strictEqual(
        annotateInvisibles('\u{E0041}'),
        '<span class="invisible zero-width" title="U+E0041 INVISIBLE CHARACTER" data-marker="U+E0041">\u{E0041}</span>'
      );
    });

    test('Does not mark variation selectors, as in emoji', () => {
      assert.strictEqual(annotateInvisibles('\u2764\uFE0F \u845B\u{E0100}'), '\u2764\uFE0F \u845B\u{E0100}');
    });

    test('Characters outside the BMP pass through whole', () => {
      assert.strictEqual(annotateInvisibles('\u{1D54F}'), '\u{1D54F}');
    });

    test('Produces marked text that reads back as the original, so that offsets in the view match the input’s', () => {
      const str = '<p title="a\u00A0b">x\t&amp;\u00AD y\u200B\u0007  \u202F\u202E\u{E0041}</p>\n  \u{1D54F}';
      const text = annotateInvisibles(str)
        .replace(/<span class="invisible(?: [a-z-]+)?" title="[^"]+"(?: data-marker="[^"]+")?>/g, '')
        .replace(/<\/span>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      assert.strictEqual(text, str);
    });

    test('Takes anything but a string as empty', () => {
      assert.strictEqual(annotateInvisibles(undefined), '');
      assert.strictEqual(annotateInvisibles(null), '');
    });
  });

  describe('`describeResult`/`describeTokens`', () => {
    test('`describeResult` reports sizes in bytes, and the change with minus for what shrank', () => {
      assert.strictEqual(
        describeResult('<p>  test  </p>', '<p>test</p>'),
        'Original size: 15 bytes · Minified size: 11 bytes · Change: -4 bytes (-26.7%) and ? LLM tokens'
      );
    });

    test('`describeResult` counts the bytes of non-ASCII text, not its characters', () => {
      assert.strictEqual(describeResult('ä  ', 'ä'), 'Original size: 4 bytes · Minified size: 2 bytes · Change: -2 bytes (-50%) and ? LLM tokens');
    });

    test('`describeResult` adds the change in tokens once they are counted', () => {
      assert.strictEqual(
        describeResult('<p>  test  </p>', '<p>test</p>', { input: 8, output: 6 }),
        'Original size: 15 bytes · Minified size: 11 bytes · Change: -4 bytes (-26.7%) and -2 LLM tokens (-25%)'
      );
    });

    test('`describeResult` reports no change for empty input rather than dividing by zero', () => {
      assert.strictEqual(
        describeResult('', '', { input: 0, output: 0 }),
        'Original size: 0 bytes · Minified size: 0 bytes · Change: 0 bytes (0%) and 0 LLM tokens (0%)'
      );
    });

    test('`describeResult` signs what grew with plus, alike in amount and percentage', () => {
      assert.strictEqual(describeResult('a', 'ab'), 'Original size: 1 byte · Minified size: 2 bytes · Change: +1 byte (+100%) and ? LLM tokens');
    });

    test('`describeResult` rounds percentages to one decimal, drops trailing zeros and the sign of what rounds to 0, and writes “1” in the singular', () => {
      assert.strictEqual(
        describeResult('abcdefghij', 'abcdefg', { input: 3, output: 2 }),
        'Original size: 10 bytes · Minified size: 7 bytes · Change: -3 bytes (-30%) and -1 LLM token (-33.3%)'
      );
      assert.strictEqual(describeResult('a', 'a'), 'Original size: 1 byte · Minified size: 1 byte · Change: 0 bytes (0%) and ? LLM tokens');
      assert.strictEqual(describeResult('a'.repeat(10_000), 'a'.repeat(9_999)), 'Original size: 10,000 bytes · Minified size: 9,999 bytes · Change: -1 byte (0%) and ? LLM tokens');
    });

    test('`describeTokens` reports both counts', () => {
      assert.strictEqual(describeTokens({ input: 12_345, output: 9_876 }), '12,345 → 9,876 tokens');
    });
  });

  describe('`prefersTokens`/`rememberTokens`', () => {
    const createStorage = () => {
      const items = new Map();
      return {
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => items.set(key, String(value))
      };
    };
    const storageBlocked = {
      getItem() { throw new Error('Blocked'); },
      setItem() { throw new Error('Blocked'); }
    };

    test('`prefersTokens` is false until token counts were asked for', () => {
      const storage = createStorage();
      assert.strictEqual(prefersTokens(() => storage), false);
    });

    test('`prefersTokens` is true once `rememberTokens` ran', () => {
      const storage = createStorage();
      rememberTokens(() => storage);
      assert.strictEqual(prefersTokens(() => storage), true);
    });

    test('`prefersTokens` and `rememberTokens` fall back where storage is blocked, missing, or fails to be gotten', () => {
      const getters = [() => storageBlocked, () => undefined, () => { throw new Error('Blocked'); }];
      for (const getStorage of getters) {
        assert.doesNotThrow(() => rememberTokens(getStorage));
        assert.strictEqual(prefersTokens(getStorage), false);
      }
    });
  });

  describe('Page', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const html = read('index.html');
    const css = read('default.css');
    const js = read('default.js');

    test('Uses only attribute names that validate as HTML', () => {
      for (const [tag] of html.matchAll(/<[a-z][^>]*>/g)) {
        const names = tag.replace(/"[^"]*"/g, '').matchAll(/\s([^\s=/>]+)/g);
        for (const [, name] of names) {
          assert.match(name, /^(?!x-)[a-z][a-z0-9-]*$/, `Invalid attribute “${name}” in ${tag}`);
        }
      }
    });

    test('Sets the matching Alpine prefix', () => {
      assert.match(js, /Alpine\.prefix\('data-x-'\)/);
    });

    test('Avoids Alpine shorthands, which ignore a custom prefix', () => {
      assert.doesNotMatch(js, /^\s*'[:@]/m);
      assert.doesNotMatch(js, /^\s*'x-/m);
    });

    test('Hides content until Alpine runs', () => {
      assert.match(html, /data-x-cloak/);
      assert.match(css, /\[data-x-cloak\]/);
    });

    test('Loads no third-party scripts or styles', () => {
      assert.doesNotMatch(html, /<(script|link)[^>]+(src|href)="https?:/);
    });

    test('Offers social markup with absolute URLs', () => {
      assert.match(html, /property="og:url" content="https:\/\/htmlminifier\.org\/"/);
      assert.match(html, /property="og:image" content="https:\/\/htmlminifier\.org\/logo\.png"/);
      assert.match(html, /name="twitter:card" content="summary"/);
    });

    test('Ships the icons the page refers to', () => {
      for (const file of ['logo.png', 'logo.svg']) {
        assert.ok(existsSync(new URL(`../public/${file}`, import.meta.url)), `Missing ${file}`);
      }
      assert.match(html, /<link rel="icon" href="\/logo\.svg" type="image\/svg\+xml">/);
    });

    test('Links the third-party licenses', () => {
      assert.match(html, /href="\/THIRD-PARTY-NOTICES\.txt"/);
    });

    test('Links related projects', () => {
      for (const url of [
        'https://www.npmjs.com/package/html-minifier',
        'https://www.npmjs.com/package/html-minifier-setup',
        'https://j9t.github.io/minifier-benchmarks/'
      ]) {
        assert.ok(html.includes(`href="${url}"`), `Missing link to ${url}`);
      }
    });

    test('Shows each message next to the buttons it answers', () => {
      const rows = [...html.matchAll(/<div class="actions">([\s\S]*?)<\/div>/g)].map(([, row]) => row);
      assert.strictEqual(rows.length, 2);
      assert.match(rows[0], /data-x-text="share"/);
      assert.match(rows[0], /data-x-text="stats\.text"/);
      assert.match(rows[1], /data-x-text="copied"/);
    });

    test('Offers to calculate token savings after the result until they are counted, then explains them, through links to the README that act in place', () => {
      const [, row = ''] = html.match(/<div class="actions">([\s\S]*?)<\/div>/) ?? [];
      assert.match(row, /data-x-text="stats\.text"[^>]*><\/span>\s*<small data-x-bind="bindTokenSavings">\(<a href="https:\/\/github\.com\/j9t\/html-minifier\?tab=readme-ov-file#llm-token-counts" data-x-bind="bindCountTokens"><\/a><a href="https:\/\/github\.com\/j9t\/html-minifier\?tab=readme-ov-file#llm-token-counts"[^>]*data-x-bind="bindTokenDetails"[^>]*>details<\/a><span id="token-details" data-x-bind="bindTokenExplanation">: <span data-x-text="stats\.tokens"><\/span>, counted as[^<]*<code>o200k_base<\/code>[^<]*<\/span>\)<\/small>/);
    });

    test('Counts tokens with each result once they were asked for, in an earlier visit, too', () => {
      assert.match(js, /tokensState: prefersTokens\(\) \? 'loading' : ''/);
      assert.match(js, /addTokenCounts\(run, input, output\) \{[^}]*if \(tokens\) rememberTokens\(\);/);
    });

    test('Announces messages through live regions that stay in place', () => {
      const regions = [...html.matchAll(/<span role="status"[^>]*>/g)].map(([tag]) => tag);
      assert.strictEqual(regions.length, 2);
      for (const tag of regions) assert.doesNotMatch(tag, /data-x-show/, `Hidden live region: ${tag}`);
    });

    test('Offers to clear input and output only when there is any', () => {
      assert.match(html, /<button type="button" data-x-show="input \|\| output" data-x-bind="bindClear">Clear<\/button>/);
      assert.match(js, /'data-x-on:click'\(\) \{\s+this\.clear\(\);/);
    });

    test('Offers the example only while there is no input, filling it in and minifying it', () => {
      assert.match(html, /<button type="button" data-x-show="!input" data-x-bind="bindExample">Example<\/button>/);
      assert.match(js, /loadExample\(\) \{[^}]*this\.input = example;\s+this\.minify\(\);/);
    });

    test('Offers to undo clearing until there is new input, re-running what clearing stopped', () => {
      assert.match(html, /<button type="button" data-x-show="_clearedState" data-x-bind="bindUndoClear">Undo clear<\/button>/);
      assert.match(js, /clear\(\) \{[^]*?this\._clearedState = \{[^}]*input: this\.input,[^}]*pending:/);
      assert.match(js, /this\.\$watch\('input', \(input\) => \{ if \(input\) this\._clearedState = null; \}\)/);
      assert.match(js, /scheduleMinify\(\) \{[^}]*this\._clearedState\.pending = true;/);
      assert.match(js, /undoClear\(\) \{[^]*?Object\.assign\(this, state, \{ _clearedState: null \}\);\s+if \(pending && this\.input\) this\.minify\(\);/);
    });

    test('Keeps input and output in view beside the options, until the layout stacks', () => {
      assert.match(css, /@media screen and \(min-width: 601px\) \{\s*\.workspace \{[^}]*position: sticky;/);
    });

    test('Updates a result when options change', () => {
      assert.match(js, /this\.\$watch\('options', \(\) => this\.scheduleMinify\(\)\)/);
      assert.match(js, /scheduleMinify\(\) \{[^}]*if \(!this\.input \|\| !this\._minified\) return;/);
    });

    test('Marks unsafe options beyond color, with text for screen readers', () => {
      assert.match(css, /\.unsafe::after \{[^}]*content: '[^']+' \/ '[^']*unsafe[^']*';/);
    });

    test('Follows the system color scheme', () => {
      assert.match(css, /:root \{[^}]*color-scheme: light dark;/);
    });

    test('Sets colors only through custom properties, so that both color schemes cover them', () => {
      const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root \{[^}]*\}/, '');
      assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(|light-dark\(/i);
    });

    test('Keeps links underlined, so that they don’t rely on color alone', () => {
      assert.doesNotMatch(css, /(^|\})\s*a \{[^}]*text-decoration: none/);
    });

    test('Sorts CSS declarations alphabetically', () => {
      for (const [, block] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\{([^{}]+)\}/g)) {
        const properties = block.split(';')
          .map(declaration => declaration.trim().split(':')[0])
          .filter(Boolean);
        assert.deepStrictEqual(properties, properties.toSorted(), `Unsorted block: ${block.trim()}`);
      }
    });
  });

  describe('`example`', () => {
    test('Shrinks by more than 45% with the web version’s default options', async () => {
      const output = await HTMLMinifier.minify(example, getOptions(siteDefaultOptions));
      assert.ok(output.length < example.length * .55, `${output.length} of ${example.length} characters`);
    });
  });
});