import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import {describe, test} from 'node:test';
import { minify, getCacheStats } from '../src/htmlminifier.js';
import { svgoPluginsInline } from '../src/lib/constants.js';
import { assertLinearGrowth } from './timing.js';

// Makes SVGO fail whatever it reads
const failingSVGOPlugin = { name: 'fail', fn: () => { throw new Error('SVGO plugin failure'); } };

describe('SVG and MathML', () => {
  test('Keeps what CSS outside of inline SVG may rely on', async () => {
    for (const svg of [
      // Round line caps make this a dot
      '<path d="M1 1h0"/>',
      // With a stroke, `z` joins the ends
      '<path d="M0 0h9v9L0 0"/>',
      // Scaling the path data wouldn’t scale the stroke
      '<path d="M0 0h9v9" transform="scale(2)"/>',
      '<path stroke-linecap="round" stroke-width="3" d="M0 0h9v9"/>',
      // Values that are defaults or repeat the parent’s override what CSS sets on the parent
      '<path fill="#000" d="M0 0h9v9"/>',
      '<g fill="red"><path fill="red" d="M0 0h9v9"/><path d="M1 1h9"/></g>',
      '<g class="a"><path fill="red" d="M0 0h9v9"/><path fill="red" stroke="red" d="M1 1h9"/></g>',
      // `.a path`
      '<g class="a"><path d="M0 0h9v9"/></g>',
      // `path:nth-child(2)`, or a gradient for each path
      '<path d="M0 0h1v1z"/><path d="M5 5h1v1z"/>',
      // `rect`, `line`, and `ellipse`
      '<rect width="9" height="9"/><line x2="9" y2="9"/><ellipse cx="9" cy="9" rx="3" ry="3"/>',
      // A `transform` in CSS replaces that of the group
      '<g transform="translate(0 4)"><path d="M0 0h9v9"/></g>'
    ]) {
      const input = `<svg>${svg}</svg>`;
      assert.strictEqual(await minify(input, { minifySVG: true }), input);
    }
  });

  test('Optimizes path data with SVGO', async () => {
    // Path data optimization (relative commands, space removal)
    const result = await minify('<svg><path d="M 10.500 20.300 L 30.400 40.500"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.startsWith('<svg>'), 'Should start with <svg>');
    assert.ok(result.endsWith('</svg>') || result.endsWith('/>'), 'Should end with closing tag');
    assert.ok(result.length < '<svg><path d="M 10.500 20.300 L 30.400 40.500"/></svg>'.length, 'Should be shorter than input');
  });

  test('Drops trailing zeros from numbers', async () => {
    // Coordinates are optimized
    const result = await minify('<svg><circle cx="283.500" cy="487.500" rx="259.000" ry="80.000"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('283.5'), 'Trailing zeros should be removed');
    assert.ok(!result.includes('283.500'), 'Original precision should not be preserved');
  });

  test('Shortens colors', async () => {
    // RGB to hex
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10" fill="rgb(255,255,255)"/></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg><rect width="10" height="10" fill="#fff"/></svg>'
    );

    const result = await minify('<svg><rect width="10" height="10" fill="#000000"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(!result.includes('#000000'), 'Long hex should be shortened');
  });

  test('Removes namespace declarations HTML reads anyway', async () => {
    const options = { removeRedundantAttributes: true };
    const svgNS = 'http://www.w3.org/2000/svg';
    const xlinkNS = 'http://www.w3.org/1999/xlink';

    assert.strictEqual(await minify(`<svg xmlns="${svgNS}" xmlns:xlink="${xlinkNS}" viewBox="0 0 1 1"><svg xmlns=${svgNS}><use xlink:href="#a"></use></svg></svg>`, options), '<svg viewBox="0 0 1 1"><svg><use xlink:href="#a"></use></svg></svg>');
    assert.strictEqual(await minify('<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>', options), '<math><mi>x</mi></math>');
    assert.strictEqual(await minify('<html xmlns="http://www.w3.org/1999/xhtml"><svg><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">a</div></foreignObject></svg></html>', options), '<html><svg><foreignObject><div>a</div></foreignObject></svg></html>');

    // Only the namespace the element is in, and only that way spelled, goes
    let input = `<svg xmlns="${svgNS}/"><desc><math xmlns="${svgNS}"></math></desc></svg><p xmlns="${svgNS}" xmlns:xlink="${xlinkNS}">a</p><svg xmlns:xlink="${svgNS}" xmlns:svg="${svgNS}"></svg>`;
    assert.strictEqual(await minify(input, options), input);
    input = `<svg xmlns="${svgNS}" xmlns:xlink="${xlinkNS}"></svg>`;
    assert.strictEqual(await minify(input), input);

    // Wherever SVGO reads the SVG, it needs them, and they go after
    assert.strictEqual(await minify(`<svg xmlns="${svgNS}" xmlns:xlink="${xlinkNS}"><use xlink:href="#a"></use></svg>`, { ...options, minifySVG: true }), '<svg><use xlink:href="#a"/></svg>');
    assert.strictEqual(await minify(`<svg xmlns="${svgNS}"><path d="M0 0h1"/></svg>`, { minifySVG: true }), `<svg xmlns="${svgNS}"><path d="M0 0h1"/></svg>`);
  });

  test('Declares the XLink namespace for SVGO, which HTML needs not', async () => {
    const options = { minifySVG: true, continueOnMinifyError: false };
    assert.strictEqual(await minify('<svg><use xlink:href="#a" x="1.0"></use></svg>', options), '<svg><use xlink:href="#a" x="1"/></svg>');
    assert.strictEqual(await minify('<svg viewBox="0 0 1 1"><use xlink:href="#a"/></svg><svg><use xlink:href="#b"/></svg>', options), '<svg viewBox="0 0 1 1"><use xlink:href="#a"/></svg><svg><use xlink:href="#b"/></svg>');
    // A declaration written stays
    assert.strictEqual(await minify('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>', options), '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>');
    // As does one on a nested `svg`, which declares it for that one only
    const input = '<svg><use xlink:href="#a"/><svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#b"/></svg></svg>';
    assert.strictEqual(await minify(input, options), input);
    // Unless redundant
    assert.strictEqual(await minify(input, { ...options, removeRedundantAttributes: true }), '<svg><use xlink:href="#a"/><svg><use xlink:href="#b"/></svg></svg>');
    // A root start tag holding `>` in a value is read to its end
    assert.strictEqual(await minify('<svg aria-label="a>b"><use xlink:href="#a"/></svg>', options), '<svg aria-label="a&gt;b"><use xlink:href="#a"/></svg>');
    // A value naming the declaration is no declaration
    assert.strictEqual(await minify('<svg aria-label="xmlns:xlink"><use xlink:href="#a"/></svg>', options), '<svg aria-label="xmlns:xlink"><use xlink:href="#a"/></svg>');
    // Every pass of `multipass` reads XML again, so the declarations go after the last
    const multipass = { ...options, minifySVG: { multipass: true } };
    assert.strictEqual(await minify('<svg><use xlink:href="#a" x="1.0"/></svg>', multipass), '<svg><use xlink:href="#a" x="1"/></svg>');
    assert.strictEqual(await minify('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>', { ...multipass, removeRedundantAttributes: true }), '<svg><use xlink:href="#a"/></svg>');
    // Comments SVGO keeps stay as written
    assert.strictEqual(await minify('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><!--! xmlns:xlink="http://www.w3.org/1999/xlink" --><use xlink:href="#a"/></svg>', { ...options, removeRedundantAttributes: true }), '<svg><!--! xmlns:xlink="http://www.w3.org/1999/xlink"--><use xlink:href="#a"/></svg>');
  });

  test('Removes redundant SVG attributes', async () => {
    const options = { removeRedundantAttributes: true };
    assert.strictEqual(
      await minify('<svg version="1.1" x="0" y="0" preserveAspectRatio="xMidYMid meet"><filter id="f" x="-10%" y="-10%" width="120%" height="120%" filterUnits="objectBoundingBox" primitiveUnits="userSpaceOnUse"><feColorMatrix type="matrix" values="0"/><feBlend mode="normal"/><feOffset dx="0" dy="0"/><feDropShadow dx="2" dy="2" stdDeviation="2"/></filter></svg>', options),
      '<svg><filter id="f"><feColorMatrix values="0"/><feBlend/><feOffset/><feDropShadow/></filter></svg>'
    );
    assert.strictEqual(
      await minify('<svg><linearGradient id="a" x1="0" y1="0%" x2="100%" y2="0" gradientUnits="objectBoundingBox" spreadMethod="pad"><stop offset="0" stop-color="#000"/></linearGradient><radialGradient id="b" cx="50%" cy="50%" r="50%"/></svg>', options),
      '<svg><linearGradient id="a"><stop stop-color="#000"/></linearGradient><radialGradient id="b"/></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect x="0" y="0" width="1" height="1"/><circle cx="0" cy="0" r="1"/><text x="0" y="0">a<tspan x="0">b</tspan></text><animateTransform type="translate"/><marker markerUnits="strokeWidth" refX="0" markerWidth="3"/><use x="0" href="#a"/></svg>', options),
      '<svg><rect width="1" height="1"/><circle r="1"/><text>a<tspan x="0">b</tspan></text><animateTransform/><marker/><use href="#a"/></svg>'
    );
    // Names are matched as HTML reads them
    assert.strictEqual(await minify('<svg><fecolormatrix TYPE="matrix"/><svg preserveaspectratio="xMidYMid meet"/></svg>', options), '<svg><fecolormatrix/><svg/></svg>');

    // A gradient, pattern, or filter referring to another inherits what it does not set itself
    let input = '<svg><linearGradient href="#a" x1="0"/><radialGradient xlink:href="#b" r="50%"/><pattern href="#c" x="0"/><filter href="#d" x="-10%"/></svg>';
    assert.strictEqual(await minify(input, options), input);

    // Unset, `refX` and `refY` set no reference point on `symbol`, which zero does
    input = '<svg><symbol viewBox="10 10 20 20" refX="0" refY="0"></symbol></svg>';
    assert.strictEqual(await minify(input, options), input);

    // Presentation attributes inherit, values other than the default mean something,
    // and HTML defaults stay out of SVG
    input = '<svg><g fill="#000" stroke-width="1" opacity="1"><rect x="1" fill="#000"/><stop offset="0.5"/><textarea rows="2"/></g></svg>';
    assert.strictEqual(await minify(input, options), input);
    assert.strictEqual(await minify('<svg version="1.1"><stop offset="0"/></svg>'), '<svg version="1.1"><stop offset="0"/></svg>');
  });

  test('Keeps end tags of start tags kept as written under `selfCloseForeignElements`', async () => {
    // A slash would become part of the value, and leave the element open
    const input = `<svg><g {{a}}x=${'a'.repeat(21000)}"></g><path d="M0 0"/></svg>`;
    const options = { continueOnParseError: true, customAttrSurround: [[/\{\{a\}\}/, /\{\{b\}\}/]], selfCloseForeignElements: true };
    assert.strictEqual(await minify(input, /** @type {any} */ (options)), input);
  });

  test('Self-closes empty foreign elements under `selfCloseForeignElements`', async () => {
    const options = { selfCloseForeignElements: true };
    assert.strictEqual(await minify('<svg><path d="M0 0"></path><g><use href="#a"></use></g><stop offset=".5" ></stop><g></g></svg>', options), '<svg><path d="M0 0"/><g><use href="#a"/></g><stop offset=".5"/><g/></svg>');
    assert.strictEqual(await minify('<svg></svg><math><mi></mi><mspace width="1em"></mspace></math>', options), '<svg/><math><mi/><mspace width="1em"/></math>');

    // A slash after an unquoted value would belong to the value
    assert.strictEqual(await minify('<svg><use href="#a"></use><path hidden></path></svg>', { ...options, removeAttributeQuotes: true }), '<svg><use href=#a /><path hidden/></svg>');
    // Also where the value holds what is only whitespace outside HTML
    for (const value of ['a\u00A0b', 'a\u3000', '\uFEFF', 'a\vb']) {
      assert.strictEqual(await minify(`<math title="${value}"></math>`, { ...options, removeAttributeQuotes: true }), `<math title=${value} />`);
    }

    // Elements holding anything stay as they are
    let input = '<svg><text>a</text><g> </g><g><!-- c --></g><g><path/></g><g><?php x ?></g></svg>';
    assert.strictEqual(await minify(input, options), input);

    // HTML stays HTML, in integration points and where it ends foreign content
    input = '<svg><foreignObject><div></div><p></p></foreignObject></svg><math><annotation-xml encoding="text/html"><span></span></annotation-xml></math>';
    assert.strictEqual(await minify(input, options), input);
    assert.strictEqual(await minify('<svg><foreignObject></foreignObject></svg>', options), '<svg><foreignObject/></svg>');
    assert.strictEqual(await minify('<svg><g></g><p></p></svg>', options), '<svg><g/></svg><p></p>');
    // As in SVG `title` and `desc` and in MathML token elements (`mglyph` and `malignmark` are
    // MathML there only right inside them, which is not told apart here)
    input = '<svg><title><b></b></title><desc><g></g><i>a</i></desc></svg><math><mi><mo></mo></mi><mtext><span></span></mtext></math>';
    assert.strictEqual(await minify(input, options), input);
    assert.strictEqual(await minify('<svg><title></title><desc><svg><path></path></svg></desc><g></g></svg><math><mi><mglyph></mglyph></mi><mi></mi></math>', options), '<svg><title/><desc><svg><path/></svg></desc><g/></svg><math><mi><mglyph></mglyph></mi><mi/></math>');
    input = '<math><mtext><span><mglyph></mglyph>x</span></mtext></math>';
    assert.strictEqual(await minify(input, options), input);
    // The names alone do not make an integration point
    input = '<svg></svg><annotation-xml></annotation-xml><foreignObject></foreignObject><p>a</p>';
    assert.strictEqual(await minify(input, options), '<svg/><annotation-xml></annotation-xml><foreignobject></foreignobject><p>a</p>');

    // Custom fragments may write anything into a tag
    input = '<svg><path <?php echo $d ?>></path></svg>';
    assert.strictEqual(await minify(input, options), input);
    input = '<svg><path d="a"></path <?php echo 1 ?>></svg>';
    assert.strictEqual(await minify(input, options), input);

    // Lines break within tags, which the slash closes all the same
    assert.strictEqual(await minify('<svg><path d="M0 0" fill="red"></path></svg>', { ...options, maxLineLength: 10 }), '<svg><path\nd="M0 0"\nfill="red"/></svg>');

    // Without the option, or where SVGO writes the SVG anyway
    input = '<svg><path d="M0 0"></path></svg>';
    assert.strictEqual(await minify(input), input);
    assert.strictEqual(await minify(input, { ...options, minifySVG: true }), '<svg><path d="M0 0"/></svg>');
  });

  test('Preserves case sensitivity', async () => {
    // SVG element and attribute names preserve case (camelCase)
    const result = await minify('<svg><text textLength="100" lengthAdjust="spacingAndGlyphs">Text</text></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('textLength="100"'), 'camelCase attribute `textLength` preserved');
    assert.ok(result.includes('lengthAdjust="spacingAndGlyphs"'), 'camelCase attribute `lengthAdjust` preserved');
  });

  test('Preserves self-closing slashes in SVG', async () => {
    // Self-closing tags should keep slashes within SVG
    const result = await minify('<svg><circle cx="5" cy="5" r="2"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('/>'), 'Self-closing slash should be preserved in SVG');

    // HTML elements outside SVG should not have slashes
    const mixed = await minify('<div><img src="test.jpg"/><svg><circle cx="5" cy="5" r="2"/></svg><br/></div>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(mixed.includes('<img src="test.jpg">'), 'HTML img should not have self-closing slash');
    assert.ok(mixed.includes('<br>'), 'HTML `br` should not have self-closing slash');
  });

  test('Closes the element on a slash on a start tag in foreign content', async () => {
    assert.strictEqual(await minify('<svg><rect/><circle/></svg>'), '<svg><rect/><circle/></svg>');
    assert.strictEqual(await minify('<math><mspace/>a</math>'), '<math><mspace/>a</math>');

    // `svg` and `math` lead out of HTML themselves, so their own slash counts
    assert.strictEqual(await minify('<svg/>a'), '<svg/>a');
    assert.strictEqual(await minify('<math/>a'), '<math/>a');

    // `title` is SVG here, and holds markup rather than text
    assert.strictEqual(await minify('<svg><title/>a</title>b</svg>'), '<svg><title/>ab</svg>');

    // Integration points lead back into HTML, where the slash is ignored again
    assert.strictEqual(
      await minify('<svg><foreignObject><div/>a</div>b</foreignObject></svg>'),
      '<svg><foreignObject><div>a</div>b</foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><div/>a</div>b</annotation-xml></math>'),
      '<math><annotation-xml encoding="text/html"><div>a</div>b</annotation-xml></math>'
    );
  });

  test('Leaves the context a unary foreign element opened', async () => {
    // `<svg/>` has no end tag to fall back to HTML on, so the start tag has to do it
    assert.strictEqual(await minify('<svg/><br/>x'), '<svg/><br>x');
    assert.strictEqual(await minify('<math/><br/>x'), '<math/><br>x');
    assert.strictEqual(await minify('<svg/><IMG SRC="a.PNG">'), '<svg/><img src="a.PNG">');
    assert.strictEqual(await minify('<div><svg/></div><br/>x'), '<div><svg/></div><br>x');

    // What follows is read as HTML raw text again, whitespace and all
    assert.strictEqual(
      await minify('<svg/><textarea> a </textarea>', { collapseWhitespace: true }),
      '<svg/><textarea> a </textarea>'
    );

    // A self-closed `<svg>` holds nothing for SVGO, and ends no block for it either
    assert.strictEqual(await minify('<svg/><br/>x', { minifySVG: true }), '<svg/><br>x');
    assert.strictEqual(await minify('<svg><svg/></svg><br/>x', { minifySVG: true }), '<svg><svg/></svg><br>x');
  });

  test('Keeps the slash of the namespace a self-closed integration point sits in', async () => {
    // `foreignObject` is an SVG element, however HTML what it holds is
    assert.strictEqual(
      await minify('<svg><foreignObject/><rect width="10" height="10"/></svg>'),
      '<svg><foreignObject/><rect width="10" height="10"/></svg>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"/></math><br/>x'),
      '<math><annotation-xml encoding="text/html"/></math><br>x'
    );
    assert.strictEqual(await minify('<svg><foreignObject/></svg><br/>x'), '<svg><foreignObject/></svg><br>x');
  });

  test('Extends `keepClosingSlash` to the HTML an integration point holds', async () => {
    // The parser reads the slash as closing the element wherever the option is on, so the
    // output has to keep it there too—otherwise `a` and `b` end up inside the `div`
    assert.strictEqual(
      await minify('<svg><foreignObject><div/>a</div>b</foreignObject></svg>', { keepClosingSlash: true }),
      '<svg><foreignObject><div/>ab</foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><div/>a</div>b</annotation-xml></math>', { keepClosingSlash: true }),
      '<math><annotation-xml encoding="text/html"><div/>ab</annotation-xml></math>'
    );
    assert.strictEqual(
      await minify('<svg><foreignObject><br/>x</foreignObject></svg>', { keepClosingSlash: true }),
      '<svg><foreignObject><br/>x</foreignObject></svg>'
    );

    // With the option off, the HTML in there is written as HTML
    assert.strictEqual(
      await minify('<svg><foreignObject><div/>a</div>b<br/></foreignObject></svg>'),
      '<svg><foreignObject><div>a</div>b<br></foreignObject></svg>'
    );
  });

  test('Writes HTML inside `foreignObject` as XML wherever SVGO reads it', async () => {
    /** @type {string[]} */
    const messages = [];
    const log = (/** @type {unknown} */ message) => messages.push(String(/** @type {Error} */ (message)?.message ?? message));
    const parseErrors = () => messages.filter((message) => message.includes('Unexpected close tag'));

    // A void element that closes nothing leaves the block invalid XML, which SVGO rejects—
    // and one rejected block costs the whole graphic its optimization
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><br>x</foreignObject></svg>', { minifySVG: true, log }),
      '<svg><rect width="10" height="10"/><foreignObject><br/>x</foreignObject></svg>'
    );
    assert.deepStrictEqual(parseErrors(), [], 'SVGO should never see markup it cannot parse');

    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><img src="a"></foreignObject></svg>', { minifySVG: true, log }),
      '<svg><rect width="10" height="10"/><foreignObject><img src="a"/></foreignObject></svg>'
    );
    assert.deepStrictEqual(parseErrors(), []);

    // What the block is holds through nested MathML, whose own HTML SVGO reads all the same
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><math><annotation-xml encoding="text/html"><br>x</annotation-xml></math></foreignObject></svg>', { minifySVG: true, log }),
      '<svg><rect width="10" height="10"/><foreignObject><math><annotation-xml encoding="text/html"><br/>x</annotation-xml></math></foreignObject></svg>'
    );
    assert.deepStrictEqual(parseErrors(), []);

    // The slash is there for SVGO, so it is written where SVGO reads and nowhere else
    assert.strictEqual(
      await minify('<svg><foreignObject><br>x</foreignObject></svg>'),
      '<svg><foreignObject><br>x</foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><br>x</annotation-xml></math>', { minifySVG: true }),
      '<math><annotation-xml encoding="text/html"><br>x</annotation-xml></math>'
    );
    assert.strictEqual(
      await minify('<div><br></div><svg><foreignObject><br></foreignObject></svg><br>', { minifySVG: true }),
      '<div><br></div><svg><foreignObject><br/></foreignObject></svg><br>'
    );
  });

  test('Keeps attribute values in SVG and MathML with `collapseBooleanAttributes`', async () => {
    for (const input of [
      '<svg open="x"></svg>',
      '<svg><path open="x"/></svg>',
      '<math open="x"><mi>x</mi></math>',
      '<math><mfenced open="[" close="]"><mi>x</mi></mfenced></math>',
      '<svg><foreignObject open="x"></foreignObject></svg>',
      '<math><annotation-xml encoding="text/html" open="x"></annotation-xml></math>'
    ]) {
      assert.strictEqual(await minify(input, { collapseBooleanAttributes: true }), input);
    }

    // The HTML within is HTML all the same
    assert.strictEqual(
      await minify('<svg><foreignObject open="x"><input checked="checked"></foreignObject></svg>', { collapseBooleanAttributes: true }),
      '<svg><foreignObject open="x"><input checked></foreignObject></svg>'
    );
  });

  test('Keeps whitespace that separates words in SVG text', async () => {
    const options = { collapseWhitespace: true };

    assert.strictEqual(await minify('<svg><text>a   <tspan>b</tspan>  c</text></svg>', options), '<svg><text>a <tspan>b</tspan> c</text></svg>');
    assert.strictEqual(await minify('<svg><text>a<tspan> b </tspan>c</text></svg>', options), '<svg><text>a<tspan> b </tspan>c</text></svg>');
    assert.strictEqual(await minify('<svg><text><tspan>a</tspan> <tspan>b</tspan></text></svg>', options), '<svg><text><tspan>a</tspan> <tspan>b</tspan></text></svg>');
    assert.strictEqual(await minify('<svg><text>a  <textPath href="#p">b</textPath>  c</text></svg>', options), '<svg><text>a <textPath href="#p">b</textPath> c</text></svg>');
    assert.strictEqual(await minify('<svg><text>a  <textpath href="#p">b</textpath>  c</text></svg>', options), '<svg><text>a <textpath href="#p">b</textpath> c</text></svg>');
    assert.strictEqual(await minify('<svg><text>a  <TSPAN>b</TSPAN>  c</text></svg>', options), '<svg><text>a <TSPAN>b</TSPAN> c</text></svg>');
  });

  test('Reads whitespace in foreign content alike in any letter case', async () => {
    const options = { collapseWhitespace: true };

    for (const [lower, upper] of [
      ['<svg><script>//a\nb()</script></svg>', '<svg><SCRIPT>//a\nb()</SCRIPT></svg>'],
      ['<svg><style>  a  b  </style></svg>', '<svg><STYLE>  a  b  </STYLE></svg>'],
      ['<svg><textarea>  a  b  </textarea></svg>', '<svg><TEXTAREA>  a  b  </TEXTAREA></svg>'],
      ['<svg><text>a  <style></style>  b</text></svg>', '<svg><text>a  <STYLE></STYLE>  b</text></svg>'],
      ['<svg><text>a  <script></script>  b</text></svg>', '<svg><text>a  <SCRIPT></SCRIPT>  b</text></svg>'],
      ['<svg><textarea>a  </textarea>  <tspan>b</tspan>  </svg>', '<svg><TEXTAREA>a  </TEXTAREA>  <tspan>b</tspan>  </svg>']
    ]) {
      const output = await minify(lower, options);
      assert.strictEqual((await minify(upper, options)).toLowerCase(), output.toLowerCase());
    }
  });

  test('Omits no optional tag from before an SVG SVGO reads once that is written', async () => {
    const options = { minifySVG: true, removeOptionalTags: true };
    assert.strictEqual(await minify('<body><svg></svg></body>', options), '<body><svg/>');
    assert.strictEqual(await minify('</tr><svg></svg><p>a', { ...options, collapseWhitespace: true, partialMarkup: true }), '</tr><svg/><p>a');
  });

  test('Options that write markup no XML parser accepts stop at an SVG SVGO reads', async () => {
    // A valueless attribute is invalid XML, and costs the graphic its optimization
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><input type="checkbox" checked="checked"></foreignObject></svg>',
        { minifySVG: true, collapseBooleanAttributes: true }),
      '<svg><rect width="10" height="10"/><foreignObject><input checked="checked" type="checkbox"/></foreignObject></svg>'
    );

    // Without `minifySVG` nothing reads the block as XML, and the option applies as always
    assert.strictEqual(
      await minify('<svg><foreignObject><input type="checkbox" checked="checked"></foreignObject></svg>',
        { collapseBooleanAttributes: true }),
      '<svg><foreignObject><input type="checkbox" checked></foreignObject></svg>'
    );

    // The same goes for empty values, which SVGO keeps (`alt=""` marks an image as decorative),
    // and which are collapsed once SVGO is done
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><img src="a.png" alt=""></foreignObject></svg>',
        { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><img alt="" src="a.png"/></foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><img src="a.png" alt=""></foreignObject></svg>',
        { minifySVG: true, collapseEmptyAttributes: true }),
      '<svg><rect width="10" height="10"/><foreignObject><img alt src="a.png"/></foreignObject></svg>'
    );
    // SVGO escapes the quotes in text, so text that looks like an empty attribute stays
    assert.strictEqual(
      await minify('<svg><text x="1"> a=""</text></svg>', { minifySVG: true, collapseEmptyAttributes: true }),
      '<svg><text x="1"> a=&quot;&quot;</text></svg>'
    );
    assert.strictEqual(
      await minify('<svg><foreignObject><img src="a.png" alt=""></foreignObject></svg>',
        { collapseEmptyAttributes: true }),
      '<svg><foreignObject><img src="a.png" alt></foreignObject></svg>'
    );

    // A valueless attribute from the source (as in Vue’s scoped-style markers) gets an empty value
    assert.strictEqual(
      await minify('<svg data-v-14fe2051 viewBox="0 0 10 10"><rect data-v-14fe2051 width="10.0" height="10"/></svg>', { minifySVG: true }),
      '<svg data-v-14fe2051="" viewBox="0 0 10 10"><rect width="10" height="10" data-v-14fe2051=""/></svg>'
    );
    assert.strictEqual(
      await minify('<svg data-v-14fe2051 viewBox="0 0 10 10"><rect data-v-14fe2051 width="10.0" height="10"/></svg>', { minifySVG: true, collapseEmptyAttributes: true }),
      '<svg data-v-14fe2051 viewBox="0 0 10 10"><rect width="10" height="10" data-v-14fe2051/></svg>'
    );
    assert.strictEqual(
      await minify('<svg data-v-14fe2051><rect width="10" height="10"/></svg>'),
      '<svg data-v-14fe2051><rect width="10" height="10"/></svg>'
    );

    // MathML never reaches SVGO, so nothing is held back there
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><input type="checkbox" checked="checked"><p>a</p><p>b</p></annotation-xml></math>',
        { minifySVG: true, collapseBooleanAttributes: true, removeOptionalTags: true }),
      '<math><annotation-xml encoding="text/html"><input type="checkbox" checked><p>a<p>b</p></annotation-xml></math>'
    );

    // An end tag HTML lets the source leave out is written back wherever SVGO reads it
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p>a<p>b</p></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p>a</p><p>b</p></foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><ul><li>a<li>b</ul></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><ul><li>a</li><li>b</li></ul></foreignObject></svg>'
    );

    // Outside the block the option stands as it is, and writes no tag the source left out
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/></svg><div><p>a<p>b</div>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/></svg><div><p>a<p>b</div>'
    );

    // A unary element written without a slash anywhere in the block, not only in `foreignObject`
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><math><mspace/></math></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><math><mspace/></math></foreignObject></svg>'
    );
  });

  test('Keeps whitespace in HTML within SVG that SVGO reads', async () => {
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p>a <b>b</b> c</p></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p>a <b>b</b> c</p></foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p>a <b>b</b> c</p></foreignObject></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p>a <b>b</b> c</p></foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p><b>a</b> <i>b</i> &amp; c</p></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p><b>a</b> <i>b</i> &amp; c</p></foreignObject></svg>'
    );
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p>a <b>b</b></p></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p>a <b>b</b></p></foreignObject></svg>'
    );
    // SVG text elements keep their whitespace anyway
    assert.strictEqual(
      await minify('<svg><text>a <tspan>b</tspan></text></svg>', { minifySVG: true }),
      '<svg><text>a <tspan>b</tspan></text></svg>'
    );
  });

  test('Keeps the quotes of attribute values wherever SVGO reads them', async () => {
    // An unquoted value is valid HTML the source may well be written in, and invalid XML
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><p class=a>x</p></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><p class="a">x</p></foreignObject></svg>'
    );

    // Nested MathML does not lead out of the block SVGO reads
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject><math><annotation-xml encoding="text/html"><p class=a>x</p></annotation-xml></math></foreignObject></svg>', { minifySVG: true }),
      '<svg><rect width="10" height="10"/><foreignObject><math><annotation-xml encoding="text/html"><p class="a">x</p></annotation-xml></math></foreignObject></svg>'
    );

    // Outside an SVG, and inside one no SVGO reads, the source’s own style stands
    assert.strictEqual(await minify('<p class=a>x</p>', { minifySVG: true }), '<p class=a>x</p>');
    assert.strictEqual(
      await minify('<svg><foreignObject><p class=a>x</p></foreignObject></svg>'),
      '<svg><foreignObject><p class=a>x</p></foreignObject></svg>'
    );
  });

  test('Preserves `viewBox`', async () => {
    // SVGO v4 preserves `viewBox` by default
    const result = await minify('<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('viewBox="0 0 100 100"'), '`viewBox` should be preserved');
  });

  test('Preserves `title` element', async () => {
    // SVGO v4 preserves `<title>` by default (accessibility)
    const result = await minify('<svg><title>My SVG</title><rect width="100" height="100"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('<title>My SVG</title>'), '`title` should be preserved');
  });

  test('Preserves text content', async () => {
    assert.strictEqual(
      await minify('<svg><text x="10" y="20">Hello World</text></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg><text x="10" y="20">Hello World</text></svg>'
    );
  });

  test('Works with other options', async () => {
    // SVG minification with whitespace collapse
    const result = await minify('<svg>\n  <circle cx="50" cy="50" r="40"/>\n</svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(!result.includes('\n'), 'Whitespace should be collapsed');
    assert.ok(result.includes('cx="50"'), '`circle` attributes should be preserved');

    // SVG with HTML comment removal
    const withComments = await minify('<svg><!-- comment --><circle cx="50" cy="50" r="40"/></svg>', { minifySVG: true, removeComments: true, collapseWhitespace: true });
    assert.ok(!withComments.includes('comment'), 'Comments should be removed');
  });

  test('Leaves SVG to HTML minification when `minifySVG` is disabled', async () => {
    // When `minifySVG` is false, no SVG-specific optimizations
    assert.strictEqual(
      await minify('<svg><rect width="100" height="100" fill="red"/></svg>', { minifySVG: false, collapseWhitespace: true }),
      '<svg><rect width="100" height="100" fill="red"/></svg>'
    );

    // Standard HTML minification still applies
    assert.strictEqual(
      await minify('<svg>  <rect width="100" height="100"/>  </svg>', { minifySVG: false, collapseWhitespace: true }),
      '<svg><rect width="100" height="100"/></svg>'
    );
  });

  test('Minifies a complex real-world SVG', async () => {
    const input = `<html><body>
    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 65.326  612  502.174" class="logo">
      <ellipse class="ground" cx="283.500" cy="487.500" rx="259.000" ry="80.000" fill="#000000" fill-opacity="1" transform="scale(1)"/>
      <polygon points="100.000,10.000 40.000,198.000 190.000,78.000 10.000,78.000 160.000,198.000" stroke-width="1" fill="rgb(0,255,0)" marker-start="none"/>
      <filter id="pictureFilter">
        <feGaussianBlur stdDeviation="15.00000" color-interpolation-filters="linearRGB"/>
      </filter>
    </svg>
  </body></html>`;

    const result = await minify(input, { minifySVG: true, collapseWhitespace: true });

    // SVGO optimizes coordinates
    assert.ok(result.includes('283.5'), 'Should reduce coordinate precision');
    assert.ok(!result.includes('283.500'), 'Should remove trailing zeros');

    // SVGO preserves `viewBox` and `class`
    assert.ok(result.includes('viewBox="0 65.326 612 502.174"'), '`viewBox` preserved');
    assert.ok(result.includes('class="logo"'), '`class` preserved');

    // Result should be significantly smaller
    assert.ok(result.length < input.length, 'Output should be smaller');
  });

  test('Applies custom SVGO options', async () => {
    // Plugins given replace the ones for inline SVG, so shapes become paths unless kept
    for (const [overrides, expected] of [
      [{}, '<svg><path fill="red" d="M0 0h100v100H0z"/></svg>'],
      [{ convertShapeToPath: false }, '<svg><rect width="100" height="100" fill="red"/></svg>']
    ]) {
      assert.strictEqual(
        await minify('<svg><rect width="100" height="100" fill="red"/></svg>', {
          minifySVG: { plugins: [{ name: 'preset-default', params: { overrides } }] },
          collapseWhitespace: true
        }),
        expected
      );
    }

    // Disable color conversion—preserve original color format
    assert.strictEqual(
      await minify('<svg><rect width="10" height="10" fill="rgb(255,0,0)"/></svg>', {
        minifySVG: { plugins: [{ name: 'preset-default', params: { overrides: { convertColors: false } } }] },
        collapseWhitespace: true
      }),
      '<svg><path fill="rgb(255,0,0)" d="M0 0h10v10H0z"/></svg>'
    );

    // Control numeric precision via `floatPrecision`
    assert.strictEqual(
      await minify('<svg><circle cx="10.123456" cy="20.654321" r="5.111111"/></svg>', {
        minifySVG: { floatPrecision: 1 },
        collapseWhitespace: true
      }),
      '<svg><circle cx="10.1" cy="20.7" r="5.1"/></svg>'
    );
  });

  test('Keeps the unoptimized SVG when SVGO fails under `continueOnMinifyError`', async () => {
    assert.strictEqual(
      await minify('<svg><text>a &amp; b</text><rect width="10" height="10"/></svg>', {
        minifySVG: { plugins: [failingSVGOPlugin] },
        collapseWhitespace: true,
        continueOnMinifyError: true
      }),
      '<svg><text>a &amp; b</text><rect width="10" height="10"/></svg>'
    );
  });

  test('Escapes a bare `&` in text so that SVGO optimizes the SVG', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    const rect = '<rect width="10.0" height="10"/>';
    const optimized = '<rect width="10" height="10"/>';
    for (const [text, expected] of [
      ['A & B', 'A &amp; B'],
      ['A && B', 'A &amp;&amp; B'],
      ['A &', 'A &amp;'],
      ['A &;', 'A &amp;;'],
      ['A &# B', 'A &amp;# B'],
      // Not a character reference, as HTML knows no such name
      ['A &foo; B', 'A &amp;foo; B']
    ]) {
      assert.strictEqual(await minify(`<svg><text>${text}</text>${rect}</svg>`, options), `<svg><text>${expected}</text>${optimized}</svg>`, text);
    }
  });

  test('Reads character references in SVG text as HTML does', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    const rect = '<rect width="10.0" height="10"/>';
    const optimized = '<rect width="10" height="10"/>';
    for (const [text, expected] of [
      // Legacy references need no semicolon in text
      ['&copy 2026', '© 2026'],
      ['&notit;', '¬it;'],
      ['&#169', '©'],
      // XML knows no such names
      ['&NotEqualTilde;', '≂̸'],
      // HTML reads these code points as Windows-1252 characters
      ['&#128;', '€'],
      ['&#0;', '�'],
      // XML’s own references stay as they are
      ['&amp; &lt; &gt;', '&amp; &lt; &gt;']
    ]) {
      assert.strictEqual(await minify(`<svg><text>${text}</text>${rect}</svg>`, options), `<svg><text>${expected}</text>${optimized}</svg>`, text);
    }
  });

  test('Reads character references in SVG attribute values as HTML does', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    const rect = '<rect width="10.0" height="10"/>';
    const optimized = '<rect width="10" height="10"/>';
    for (const [value, expected] of [
      ['?a=1&b=2', '?a=1&amp;b=2'],
      ['?a=1&&b', '?a=1&amp;&amp;b'],
      // Legacy references are not read in attribute values when `=` or an alphanumeric follows
      ['?a=1&copy=2', '?a=1&amp;copy=2'],
      ['&copyright', '&amp;copyright'],
      ['&copy 2026', '© 2026'],
      ['&#128;', '€'],
      ['a<b', 'a&lt;b']
    ]) {
      assert.strictEqual(await minify(`<svg><text data-x="${value}">c</text>${rect}</svg>`, options), `<svg><text data-x="${expected}">c</text>${optimized}</svg>`, value);
    }
  });

  test('Escapes a bare `&` in SVG `script` and `style` elements so that SVGO optimizes the SVG', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    assert.strictEqual(
      await minify('<svg><script>if (a && b) c()</script><rect width="10.0" height="10"/></svg>', options),
      '<svg><script>if (a &amp;&amp; b) c()</script><rect width="10" height="10"/></svg>'
    );
    // Within the SVG, HTML reads references here, too
    assert.strictEqual(
      await minify('<svg><script>if (a &amp;&amp; b) c()</script><rect width="10.0" height="10"/></svg>', options),
      '<svg><script>if (a &amp;&amp; b) c()</script><rect width="10" height="10"/></svg>'
    );
  });

  test('Minifies SVG `script` and `style` content as HTML reads it', async () => {
    // SVGO writes quotes in text as references
    assert.strictEqual(
      await minify('<svg><script>const x = &quot;a&quot;; if (a &amp;&amp; b) c(x)</script><rect width="10.0" height="10"/></svg>', { minifySVG: true, minifyJS: true }),
      '<svg><script>const x=&quot;a&quot;;a&amp;&amp;b&amp;&amp;c(x)</script><rect width="10" height="10"/></svg>'
    );

    assert.strictEqual(
      await minify('<svg><style>.a::after { content: &quot;x&quot; }</style><rect class="a" width="10.0" height="10"/></svg>', { minifySVG: true, minifyCSS: true }),
      '<svg><style>.a:after{content:&quot;x&quot;}</style><rect width="10" height="10" class="a"/></svg>'
    );
  });

  test('Reads CDATA sections in SVG `script` and `style` elements as HTML does', async () => {
    const rect = '<rect width="10.0" height="10"/>';
    const optimized = '<rect width="10" height="10"/>';
    const script = '<script><![CDATA[if (a < b && c) d("&amp;")]]></script>';
    // References stay as written within CDATA; SVGO writes quotes in text as references
    assert.strictEqual(
      await minify(`<svg>${script}${rect}</svg>`, { minifySVG: true }),
      `<svg><script>if (a &lt; b &amp;&amp; c) d(&quot;&amp;amp;&quot;)</script>${optimized}</svg>`
    );
    assert.strictEqual(
      await minify(`<svg>${script}${rect}</svg>`, { minifySVG: true, minifyJS: true }),
      `<svg><script>a&lt;b&amp;&amp;c&amp;&amp;d(&quot;&amp;amp;&quot;)</script>${optimized}</svg>`
    );
    // What surrounds a CDATA section reads references
    assert.strictEqual(
      await minify(`<svg><script>x(&quot;a&quot;);<![CDATA[y("&amp;")]]></script>${rect}</svg>`, { minifySVG: true, minifyJS: true }),
      `<svg><script>x(&quot;a&quot;),y(&quot;&amp;amp;&quot;)</script>${optimized}</svg>`
    );
    assert.strictEqual(
      await minify(`<svg><script>// <![CDATA[\nif (a < b) c()\n// ]]></script>${rect}</svg>`, { minifySVG: true, minifyJS: true }),
      `<svg><script>a&lt;b&amp;&amp;c()</script>${optimized}</svg>`
    );

    // SVGO writes minified CSS in a CDATA section again
    const style = '<style><![CDATA[.a > .b { font-family: "&amp;" }]]></style>';
    for (const options of [{ minifySVG: true }, { minifySVG: true, minifyCSS: true }]) {
      assert.strictEqual(
        await minify(`<svg>${style}<rect class="b" width="10.0" height="10"/></svg>`, options),
        '<svg><style><![CDATA[.a>.b{font-family:"&amp;"}]]></style><rect width="10" height="10" class="b"/></svg>',
        JSON.stringify(options)
      );
    }
  });

  test('Keeps CSS escapes from ending HTML `style` elements within SVG', async () => {
    // SVGO only writes a CDATA section, which means nothing in HTML, where the CSS holds a `>`
    const style = '<style>b>i{color:red}a{content:"\\3c /style\\3e \\3c img>"}</style>';
    for (const [start, end] of [
      ['<desc>', '</desc>'],
      ['<title>', '</title>'],
      ['<foreignObject>', '</foreignObject>'],
      ['<foreignObject><math><mi>', '</mi></math></foreignObject>']
    ]) {
      const result = await minify(`<svg>${start}${style}${end}</svg>`, { minifySVG: true });
      assert.ok(result.includes('</style>' + end), result);
      assert.ok(!result.includes('<img'), result);
    }
  });

  test('Keeps HTML `style` and `script` content within SVG as HTML reads it', async () => {
    const contexts = [
      ['<desc>', '</desc>'],
      ['<title>', '</title>'],
      ['<foreignObject>', '</foreignObject>'],
      ['<foreignObject><math><mi>', '</mi></math></foreignObject>']
    ];
    for (const [start, end] of contexts) {
      for (const content of [
        '<style>a{content:"x"}</style>',
        '<style>b > i{color: red}</style>',
        '<style>b>i{color:red}a{content:"\\3c /style\\3e "}</style>',
        '<style>a{content:"&amp;"}</style>',
        '<style media="print">a{color:red}</style><style media="print">b{color:red}</style>',
        '<script>f("a", b > c && d)</script>'
      ]) {
        const input = `<svg>${start}${content}${end}</svg>`;
        assert.strictEqual(await minify(input, { minifySVG: true }), input);
      }
      assert.strictEqual(
        await minify(`<svg>${start}<style>b > i { color: red }</style><script>f("a", b > c)</script>${end}</svg>`, { minifySVG: true, minifyCSS: true, minifyJS: true }),
        `<svg>${start}<style>b>i{color:red}</style><script>f("a",b>c)</script>${end}</svg>`
      );
    }
  });

  test('Keeps end tags of empty HTML elements within SVG', async () => {
    // HTML ignores the slash in `<textarea/>`, so that the element would hold what follows,
    // up to an end tag in an attribute value
    for (const tag of ['div', 'iframe', 'script', 'style', 'textarea', 'title', 'xmp']) {
      for (const [start, end] of [
        ['<foreignObject>', '</foreignObject>'],
        ['<foreignObject><section>', '</section></foreignObject>'],
        ['<foreignObject><math><mi>', '</mi></math></foreignObject>']
      ]) {
        const input = `<svg>${start}<${tag}></${tag}>${end}</svg><p title="</${tag}><img src=x onerror=alert(1)>">a</p>`;
        assert.strictEqual(await minify(input, { minifySVG: true }), input);
      }
    }
    for (const tag of ['desc', 'title']) {
      const input = `<svg><${tag}><script src="a.js"></script></${tag}></svg>`;
      assert.strictEqual(await minify(input, { minifySVG: true }), input);
    }
    // Not where the slash counts, or where there is no end tag
    assert.strictEqual(
      await minify('<svg><foreignObject><br><svg><rect class="a"></rect></svg></foreignObject><rect class="b"></rect></svg>', { minifySVG: true }),
      '<svg><foreignObject><br/><svg><rect class="a"/></svg></foreignObject><rect class="b"/></svg>'
    );
  });

  test('Merges HTML scripts within SVG as it does elsewhere', async () => {
    const options = { mergeScripts: true, minifySVG: true };
    for (const [start, end] of [['<foreignObject>', '</foreignObject>'], ['<desc>', '</desc>']]) {
      for (const scripts of [
        '<script>a() // A</script><script>b()</script>',
        '<script>a(1 && 2) // A</script><script>b()</script>',
        '<script>"use strict"; a()</script><script>b = 1</script>',
        '<script>"use strict"; a(1 && 2)</script><script>b = 1</script>',
        '<script>a();</script><script>b("c")</script>',
        '<script></script><script>b("c")</script>'
      ]) {
        assert.strictEqual(
          await minify(`<svg>${start}${scripts}${end}</svg>`, options),
          `<svg>${start}${await minify(scripts, options)}${end}</svg>`
        );
      }
    }
  });

  test('Keeps HTML style sheets within SVG apart from those of the SVG', async () => {
    // SVG `style` elements hold markup, so that the string would become an element there
    const input = '<svg><style>b{color:red}</style><desc><style>i{content:"<img src=x onerror=alert(1)>"}</style></desc></svg>';
    assert.strictEqual(await minify(input, { minifySVG: true }), input);
  });

  test('Keeps escaped `<` and `]]>` in SVG `style` content from reading as markup', async () => {
    // HTML-escaped and CSS-escaped alike
    for (const css of ['a::before{content:"]]&gt;&lt;img>"}', 'a::before{content:"\\5d\\5d\\3e \\3c img>"}']) {
      assert.strictEqual(
        await minify(`<svg><style>${css}</style></svg>`, { minifySVG: true, minifyCSS: true }),
        '<svg><style>a:before{content:&quot;]]&gt;&lt;img&gt;&quot;}</style></svg>',
        css
      );
      // Without SVGO, a decoded `<` is escaped as HTML would otherwise read it as markup
      assert.strictEqual(
        await minify(`<svg><style>${css}</style></svg>`, { minifyCSS: true }),
        '<svg><style>a:before{content:"]]>&lt;img>"}</style></svg>',
        css
      );
    }
  });

  test('Minifies SVG `script` and `style` content as HTML reads it', async () => {
    const options = { minifyJS: true, minifyCSS: true, continueOnMinifyError: false };
    assert.strictEqual(
      await minify('<svg><script>if (a &amp;&amp; b) c()</script></svg>', options),
      '<svg><script>a&&b&&c()</script></svg>'
    );
    // What the minifier writes is escaped again where it would read as markup or a reference
    assert.strictEqual(
      await minify('<svg><script>if (a &lt; b) c("&amp;amp;")</script></svg>', options),
      '<svg><script>a&lt;b&&c("&amp;amp;")</script></svg>'
    );
    // A `<` that starts no tag is a parse error, as in HTML content, and
    // recovered from, splits the text
    await assert.rejects(minify('<svg><script>if (a < b) c()</script></svg>', options), /Parse error/);
    assert.strictEqual(
      await minify('<svg><script>if (a < b) c()</script></svg>', { ...options, continueOnParseError: true }),
      '<svg><script>if (a < b) c()</script></svg>'
    );
    assert.strictEqual(
      await minify('<svg><style>a::after { content: "&amp;" }</style></svg>', options),
      '<svg><style>a:after{content:"&"}</style></svg>'
    );
    // CDATA sections hold text as written, an end tag included
    assert.strictEqual(
      await minify('<svg><script><![CDATA[if (a < b && c) d()]]></script></svg>', options),
      '<svg><script>a&lt;b&&c&&d()</script></svg>'
    );
    assert.strictEqual(
      await minify('<svg><script><![CDATA[x("</script>")]]></script><rect/></svg>', options),
      '<svg><script>x("&lt;\\/script>")</script><rect/></svg>'
    );
    // Whitespace is code
    assert.strictEqual(
      await minify('<svg><script>a()\n b()</script></svg>', { collapseWhitespace: true }),
      '<svg><script>a()\n b()</script></svg>'
    );

    // HTML elements, also within an integration point, keep reading raw text
    assert.strictEqual(
      await minify('<svg><foreignObject><script>if (a &amp;&amp; b) c()</script></foreignObject></svg>', { minifyJS: true }),
      '<svg><foreignObject><script>if (a &amp;&amp; b) c()</script></foreignObject></svg>'
    );
  });

  test('Processes SVG `script` content as HTML reads it', async () => {
    assert.strictEqual(
      await minify('<svg><script type="text/x-template">&lt;p title="a"&gt;&amp;lt;&lt;/p&gt;</script></svg>', { processScripts: ['text/x-template'], removeAttributeQuotes: true }),
      '<svg><script type=text/x-template>&lt;p title=a>&amp;lt;&lt;/p></script></svg>'
    );
    assert.strictEqual(
      await minify('<svg><script type="application/json">{ "a": "&amp;" }</script></svg>', { minifyJSON: true }),
      '<svg><script type="application/json">{"a":"&"}</script></svg>'
    );
  });

  test('Reads markup in SVG `script` and `style` elements as HTML does', async () => {
    // The tags are elements, so the text around them is no script of its own to minify
    const options = { minifyJS: true, decodeEntities: true, continueOnMinifyError: false };
    assert.strictEqual(
      await minify('<svg><script>a(&quot;<a>x</a>&quot;)</script></svg>', options),
      '<svg><script>a("<a>x</a>")</script></svg>'
    );
    // A script runs the text it holds, so a comment between is no part of it
    assert.strictEqual(
      await minify('<svg><script>a()<!-- x -->b()</script></svg>', { ...options, removeComments: true }),
      '<svg><script>a()b()</script></svg>'
    );
  });

  test('Leaves MathML `script` and `style` content unminified', async () => {
    // Neither runs nor applies in MathML, so their content is text like any other
    const options = { minifyJS: true, minifyCSS: true, continueOnMinifyError: false };
    assert.strictEqual(
      await minify('<math><script>if (a &amp;&amp; b) c()</script></math>', options),
      '<math><script>if (a &amp;&amp; b) c()</script></math>'
    );
    assert.strictEqual(
      await minify('<math><style>a::after { content: "&amp;" }</style></math>', options),
      '<math><style>a::after { content: "&amp;" }</style></math>'
    );
    assert.strictEqual(
      await minify('<math><script>if (a &amp;&amp; b) c()</script></math>', { decodeEntities: true }),
      '<math><script>if (a && b) c()</script></math>'
    );

    // Nor are they merged, as their text is shown
    assert.strictEqual(
      await minify('<math><script>a()</script><script>b()</script></math><script>c()</script><script>d()</script>', { mergeScripts: true }),
      '<math><script>a()</script><script>b()</script></math><script>c();d()</script>'
    );
    assert.strictEqual(
      await minify('<svg><script>a()</script><script>b()</script></svg>', { mergeScripts: true }),
      '<svg><script>a();b()</script></svg>'
    );
    // Style sheets are left apart: In MathML, they are text, and in SVG, SVGO merges them
    assert.strictEqual(
      await minify('<math><style>a{}</style><style>b{}</style></math><style>c{}</style><style>d{}</style>', { mergeStyles: true }),
      '<math><style>a{}</style><style>b{}</style></math><style>c{}d{}</style>'
    );
    assert.strictEqual(
      await minify('<svg><style>a{}</style><style>b{}</style></svg>', { mergeStyles: true }),
      '<svg><style>a{}</style><style>b{}</style></svg>'
    );
  });

  test('Reads CDATA sections in foreign content as text', async () => {
    assert.strictEqual(
      await minify('<svg><text><![CDATA[a<b]]></text></svg>', { removeComments: true }),
      '<svg><text><![CDATA[a<b]]></text></svg>'
    );
    assert.strictEqual(
      await minify('<svg><text><![CDATA[a[i]>b &amp;]]></text></svg>', { decodeEntities: true }),
      '<svg><text>a[i]>b &amp;amp;</text></svg>'
    );
    // The element it stands in decides, so an integration point holds one, but
    // not the HTML element within
    assert.strictEqual(
      await minify('<math><mtext><![CDATA[a]]><b><![CDATA[b]]></b></mtext></math>', { removeComments: true }),
      '<math><mtext><![CDATA[a]]><b></b></mtext></math>'
    );
    assert.strictEqual(
      await minify('<svg><text>x <![CDATA[a]]> y</text></svg>', { collapseWhitespace: true }),
      '<svg><text>x <![CDATA[a]]> y</text></svg>'
    );
    // An unclosed section runs to the end, and is closed before the end tags written after it
    assert.strictEqual(
      await minify('<svg><text>x<![CDATA[a<b', { includeAutoGeneratedTags: true }),
      '<svg><text>x<![CDATA[a<b]]></text></svg>'
    );
    // In HTML content, it is a comment
    assert.strictEqual(await minify('<p><![CDATA[a]]></p>', { removeComments: true }), '<p></p>');
  });

  test('Closes foreign content before an HTML element that breaks out of it', async () => {
    // What follows is HTML, so `script` and `style` hold raw text again
    assert.strictEqual(
      await minify('<svg><b><script>if (a<b) c()</script></b></svg>', { continueOnParseError: false }),
      '<svg></svg><b><script>if (a<b) c()</script></b>'
    );
    assert.strictEqual(
      await minify('<svg><p><script>if (a &amp;&amp; b) c()</script></p></svg>', { decodeEntities: true }),
      '<svg></svg><p><script>if (a &amp;&amp; b) c()</script></p>'
    );
    assert.strictEqual(
      await minify('<math><mrow><div><style>a::after { content: "&gt;" }</style></div></mrow></math>', { minifyCSS: true }),
      '<math><mrow></mrow></math><div><style>a:after{content:"&gt;"}</style></div>'
    );
    // The foreign elements end there, by end tags written so that SVGO can read the SVG
    assert.strictEqual(
      await minify('<svg><g><rect width="10.0" height="10"/><p>x</svg>', { minifySVG: true, continueOnMinifyError: false }),
      '<svg><g><rect width="10" height="10"/></g></svg><p>x'
    );
    assert.strictEqual(
      await minify('<svg><font color="red"><p>x</p></font></svg>'),
      '<svg></svg><font color="red"><p>x</p></font>'
    );
    // A slash on the start tag closes no HTML element
    assert.strictEqual(await minify('<svg><div/>x</svg>'), '<svg></svg><div>x');
    // So do `</p>` and `</br>`
    assert.strictEqual(await minify('<svg><g></p>x</svg>', { includeAutoGeneratedTags: true }), '<svg><g></g></svg><p></p>x');
    assert.strictEqual(await minify('<svg></br>x</svg>'), '<svg></svg><br>x');
    // Within an integration point, HTML stays HTML, and `font` without
    // these attributes stays foreign
    assert.strictEqual(
      await minify('<svg><foreignObject><p>x</p></foreignObject><font><g/></font></svg>'),
      '<svg><foreignObject><p>x</p></foreignObject><font><g/></font></svg>'
    );
    assert.strictEqual(await minify('<math><mi><b>x</b></mi></math>'), '<math><mi><b>x</b></mi></math>');
  });

  test('Minifies SVG `style` attributes as HTML reads them', async () => {
    const result = await minify('<svg><text style="font-family: &quot;Fira Sans&#34;">c</text><rect width="10.0" height="10"/></svg>', { minifySVG: true, minifyCSS: true, continueOnMinifyError: false });
    assert.ok(result.includes('Fira Sans'), result);
    assert.ok(result.includes('<rect width="10" height="10"/>'), result);
  });

  test('Decodes SVG event handler attributes once', async () => {
    // The script reads the string `&amp;`
    const result = await minify('<svg><rect onclick="x(\'&amp;amp;\')" width="10.0" height="10"/></svg>', { minifySVG: true, minifyJS: true });
    assert.ok(result.includes('&amp;amp;'), result);
    assert.ok(result.includes('width="10"'), result);
  });

  test('Keeps whitespace around an encoded `&nbsp;` in SVG text', async () => {
    assert.strictEqual(
      await minify('<svg><text>a &amp;nbsp; b</text><rect width="10.0" height="10"/></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg><text>a &amp;nbsp; b</text><rect width="10" height="10"/></svg>'
    );
  });

  test('Keeps HTML raw text in `foreignObject` as written while SVGO optimizes the SVG', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    for (const content of [
      '<script>if (a && b < c) d("&amp;")</script>',
      '<style>.a > .b::after { content: "&" }</style>',
      '<xmp>a & b &amp; c</xmp>'
    ]) {
      assert.strictEqual(
        await minify(`<svg><foreignObject width="100" height="100">${content}</foreignObject><rect width="10.0" height="10"/></svg>`, options),
        `<svg><foreignObject width="100" height="100">${content}</foreignObject><rect width="10" height="10"/></svg>`,
        content
      );
    }
    // An SVG left open is never handed to SVGO, and its raw text stays as written all the same
    assert.strictEqual(
      await minify('<svg><foreignObject><script>a && b</script>', options),
      '<svg><foreignObject><script>a && b</script></foreignObject>'
    );
  });

  test('Escapes a bare `&` in `foreignObject` text so that SVGO optimizes the SVG', async () => {
    const options = { minifySVG: true, collapseWhitespace: true };
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><p>A & B</p></foreignObject><rect width="10.0" height="10"/></svg>', options),
      '<svg><foreignObject width="100" height="100"><p>A &amp; B</p></foreignObject><rect width="10" height="10"/></svg>'
    );
    // HTML reads references in escapable raw text
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><textarea>A & B &amp; C</textarea></foreignObject><rect width="10.0" height="10"/></svg>', options),
      '<svg><foreignObject width="100" height="100"><textarea>A &amp; B &amp; C</textarea></foreignObject><rect width="10" height="10"/></svg>'
    );
  });

  test('Leaves a bare `&` in SVG as written without `minifySVG`', async () => {
    assert.strictEqual(
      await minify('<svg><text>A & B &copy</text><a href="?a&b"></a></svg>', { collapseWhitespace: true }),
      '<svg><text>A & B &copy</text><a href="?a&b"></a></svg>'
    );
  });

  test('Keeps the HTML around an SVG', async () => {
    // HTML elements before and after SVG
    const result = await minify('<p>Before</p><svg viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg><p>After</p>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.startsWith('<p>Before</p>'), 'HTML before SVG preserved');
    assert.ok(result.endsWith('<p>After</p>'), 'HTML after SVG preserved');
    assert.ok(result.includes('<svg'), 'SVG present in output');
  });

  test('Keeps multiple SVG elements', async () => {
    const result = await minify('<div><svg><circle cx="1" cy="1" r="1"/></svg><svg><rect width="2" height="2"/></svg></div>', { minifySVG: true, collapseWhitespace: true });
    // Both SVGs should be present
    const svgCount = (result.match(/<svg/g) || []).length;
    assert.strictEqual(svgCount, 2, 'Both SVG elements should be present');
  });

  test('Handles nested SVG elements', async () => {
    const result = await minify('<div><svg><svg viewBox="0 0 10 10"><rect width="10.0" height="10"/></svg></svg></div>', { minifySVG: true, collapseWhitespace: true });
    assert.strictEqual(result, '<div><svg><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg></svg></div>');
  });

  test('Minifies CSS in SVG', async () => {
    const input = '<svg><style> .icon { fill : blue } .button { color : red } </style><path class="icon" style="fill : red ; stroke-width : 2px" d="M0 0h10v10z"/></svg>';

    // Through `minifyCSS`, with or without SVGO
    assert.strictEqual(
      await minify(input, { minifyCSS: true }),
      '<svg><style>.icon{fill:#00f}.button{color:red}</style><path class="icon" style="fill:red;stroke-width:2px" d="M0 0h10v10z"/></svg>'
    );
    assert.strictEqual(
      await minify(input, { minifyCSS: true, minifySVG: true }),
      '<svg><style>.icon{fill:#00f}.button{color:red}</style><path d="M0 0h10v10z" class="icon" style="fill:red;stroke-width:2px"/></svg>'
    );

    // Through SVGO alone, which keeps rules the SVG itself does not use
    const result = await minify(input, { minifySVG: true });
    assert.ok(result.includes('.icon{fill:#00f}') && result.includes('.button{color:red}'), result);
    assert.ok(result.includes('style="fill:red;stroke-width:2px"'), result);
  });

  test('Self-closes an empty SVG', async () => {
    assert.strictEqual(
      await minify('<svg></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg/>'
    );
  });

  test('Preserves namespaced attributes and their namespace declarations', async () => {
    // `xlink:href` should be preserved
    const result = await minify('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#icon"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('xlink:href="#icon"'), '`xlink:href` should be preserved');
    assert.ok(result.includes('xmlns:xlink'), '`xlink` namespace declaration should be preserved');
  });

  test('Preserves `defs` and `use` references', async () => {
    const result = await minify('<svg><defs><circle id="c" cx="5" cy="5" r="5"/></defs><use href="#c"/></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('<defs>'), '`defs` should be preserved');
    assert.ok(result.includes('id="c"'), 'ID should be preserved');
    assert.ok(result.includes('<use href="#c"/>'), '`use` and its reference should be preserved');
  });

  test('Keeps IDs unique across the SVGs of a document', async () => {
    // Inline SVGs share the document’s IDs, so renaming each SVG’s IDs from `a` makes them collide
    const result = await minify(
      '<svg><defs><linearGradient id="red"><stop stop-color="red"/></linearGradient></defs><rect width="10" height="10" fill="url(#red)"/></svg>' +
      '<svg><defs><mask id="round"><circle cx="5" cy="5" r="5" fill="#fff"/></mask></defs><rect width="10" height="10" mask="url(#round)"/></svg>',
      { minifySVG: true }
    );
    assert.ok(result.includes('id="red"') && result.includes('url(#red)'), result);
    assert.ok(result.includes('id="round"') && result.includes('url(#round)'), result);
  });

  test('Keeps IDs referenced from outside the SVG', async () => {
    const cases = [
      ['<style>#mark{fill:red}</style><svg><path id="mark" d="M0 0h10v10z"/></svg>', 'id="mark"'],
      ['<svg><g id="section"><path d="M0 0h10v10z"/></g></svg><a href="#section">Jump</a>', 'id="section"'],
      ['<svg aria-labelledby="t"><title id="t">Logo</title><path d="M0 0h10v10z"/></svg>', 'id="t"'],
      ['<svg aria-describedby="d"><desc id="d">Sales chart</desc><path d="M0 0h10v10z"/></svg>', 'id="d"']
    ];
    for (const [input, id] of cases) {
      const result = await minify(input, { minifySVG: true });
      assert.ok(result.includes(id), result);
    }
  });

  test('Keeps the sprites and definitions in hidden SVGs that other SVGs use', async () => {
    const symbol = '<symbol id="s" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></symbol>';
    const cases = [
      `<svg style="display:none">${symbol}</svg><svg><use href="#s"/></svg>`,
      `<svg display="none">${symbol}</svg><svg><use href="#s"/></svg>`,
      `<svg width="0" height="0">${symbol}</svg><svg><use href="#s"/></svg>`,
      // Unused within its own SVG, a definition in `defs` is still one other SVGs use
      `<svg><defs>${symbol}</defs></svg><svg><use href="#s"/></svg>`,
      '<svg width="0" height="0"><filter id="s"><feGaussianBlur stdDeviation="2"/></filter></svg><img style="filter:url(#s)" src="a.png" alt="">'
    ];
    for (const input of cases) {
      const result = await minify(input, { minifySVG: true });
      assert.ok(result.includes('id="s"'), result);
    }
  });

  test('Keeps `role` attributes', async () => {
    const result = await minify('<svg role="img" aria-label="Logo"><path d="M0 0h10v10z"/></svg>', { minifySVG: true });
    assert.ok(result.includes('role="img"'), result);
  });

  test('Keeps `style` rules in an SVG for the rest of the page', async () => {
    // A `style` element inside an SVG applies to the whole document
    const result = await minify('<svg><style>.button{color:red}.icon{fill:blue}</style><path class="icon" d="M0 0h10v10z"/></svg><svg><path class="icon" d="M0 0h10v10z"/></svg><button class="button">OK</button>', { minifySVG: true });
    assert.ok(result.includes('.button{'), result);
    assert.ok(result.includes('.icon{'), result);
    assert.strictEqual(result.match(/class="icon"/g)?.length, 2, result);
  });

  test('Keeps `style` elements in an SVG apart', async () => {
    // Merged, the import would be dropped, and the CSS apply to all media or pass a CSP
    const rule = '<style>.a{fill:red}</style>';
    for (const styles of [
      rule + '<style>@import url(x.css);</style>',
      '<style media="print">.a{fill:red}</style>',
      rule + '<style media="print">.b{top:0}</style>',
      '<style nonce="q">.b{top:0}</style>' + rule
    ]) {
      for (const options of [{}, { minifyCSS: true }]) {
        const result = await minify(`<svg>${styles}<path d="M0 0h5v5z"/></svg>`, { minifySVG: true, ...options });
        assert.deepStrictEqual(result.match(/<style[^>]*>/g), styles.match(/<style[^>]*>/g), result);
        assert.strictEqual(result.includes('@import'), styles.includes('@import'), result);
      }
    }
    assert.strictEqual(
      await minify('<svg><style>.a{fill:red</style><style>.b{top:0}</style></svg>', { minifySVG: true }),
      '<svg><style>.a{fill:red}</style><style>.b{top:0}</style></svg>'
    );
  });

  test('Keeps the plugins safe for inline SVG with SVGO options without `plugins`', async () => {
    const result = await minify('<svg><defs><linearGradient id="red"><stop stop-color="red"/></linearGradient></defs><path fill="url(#red)" d="M0.123 0.123h10v10z"/></svg>', { minifySVG: { floatPrecision: 1 } });
    assert.ok(result.includes('id="red"'), result);
    assert.ok(result.includes('M.1'), '`floatPrecision` should apply');
  });

  test('Matches the overrides for inline SVG in the README', () => {
    // Users copy these, as `plugins` of their own replace HM’s
    const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const listed = readme.match(/\/\/ Inline SVG\r?\n([\s\S]*?)\/\/ Custom\r?\n/)?.[1];
    assert.ok(listed, 'The README should list the overrides');
    assert.deepStrictEqual(new Function(`return {${listed}}`)(), svgoPluginsInline[0].params.overrides);
  });

  test('Passes SVGO `plugins` as given', async () => {
    // Setting `plugins` opts back into SVGO’s full defaults
    const result = await minify('<svg><defs><linearGradient id="red"><stop stop-color="red"/></linearGradient></defs><path fill="url(#red)" d="M0 0h10v10z"/></svg>', { minifySVG: { plugins: ['preset-default'] } });
    assert.ok(result.includes('id="a"'), result);
  });

  test('Writes names the way HTML reads them wherever SVGO reads them', async () => {
    // HTML reads names in any case and gives SVG’s mixed-case ones their case (`viewbox` is
    // `viewBox`); XML reads names as written, where SVGO would drop `viewbox` as unknown
    const options = { minifySVG: true, continueOnMinifyError: false };
    const result = await minify('<svg viewbox="0 0 10 10" preserveaspectratio="none"><defs><lineargradient id="g" gradientunits="userSpaceOnUse"><stop stop-color="red"/></lineargradient><filter id="f"><fegaussianblur stddeviation="2"/></filter></defs><rect width="10" height="10" fill="url(#g)" filter="url(#f)"/></svg>', options);
    for (const expected of ['viewBox="0 0 10 10"', 'preserveAspectRatio="none"', '<linearGradient id="g" gradientUnits="userSpaceOnUse">', '</linearGradient>', '<feGaussianBlur stdDeviation="2"/>']) {
      assert.ok(result.includes(expected), `Expected ${expected}: ${result}`);
    }

    assert.strictEqual(
      await minify('<SVG VIEWBOX="0 0 10 10"><RECT WIDTH="10" HEIGHT="10"/></SVG>', options),
      '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
    );

    // Nested HTML and MathML are part of the block SVGO reads
    const nested = await minify('<svg><foreignObject><DIV CLASS="a"><math><mi definitionurl="x">a</mi></math></DIV></foreignObject></svg>', options);
    assert.ok(nested.includes('<div class="a">') && nested.includes('</div>'), nested);
    assert.ok(nested.includes('definitionURL="x"'), nested);

    // Where SVGO doesn’t read, names stay as written
    assert.strictEqual(await minify('<svg viewbox="0 0 10 10"></svg>'), '<svg viewbox="0 0 10 10"></svg>');
  });

  test('Attributes differing only in case are one attribute wherever SVGO reads them', async () => {
    // As in HTML, the first one wins—written as is, SVGO would drop the first as
    // unknown and keep the second
    assert.strictEqual(
      await minify('<svg viewbox="0 0 1 1" viewBox="0 0 2 2"></svg>', { minifySVG: true, continueOnMinifyError: false }),
      '<svg viewBox="0 0 1 1"/>'
    );
  });

  test('Matches the end tag of an `svg` or `math` element to its start tag', async () => {
    assert.strictEqual(await minify('<SVG><RECT/></SVG>'), '<SVG><RECT/></SVG>');
    assert.strictEqual(await minify('<MATH><MI>x</MI></MATH>'), '<MATH><MI>x</MI></MATH>');
  });

  test('Preserves `foreignObject` and its HTML content', async () => {
    // `foreignObject` with HTML content should be preserved
    const result = await minify('<svg><foreignObject width="100" height="100"><p>Hello</p></foreignObject></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(result.includes('foreignObject'), '`foreignObject` should be preserved');
    assert.ok(result.includes('Hello'), 'HTML content inside `foreignObject` should be preserved');

    // `foreignObject` with HTML entities
    const withEntities = await minify('<svg><foreignObject width="100" height="100"><p>A &amp; B</p></foreignObject></svg>', { minifySVG: true, collapseWhitespace: true });
    assert.ok(withEntities.includes('A &amp; B'), 'Entities inside `foreignObject` should be preserved');
  });

  test('Respects `caseSensitive` for HTML inside `foreignObject` and `annotation-xml`', async () => {
    // With `caseSensitive`, the HTML context’s name function is preserved across
    // the namespace transition, so mixed-case names inside `foreignObject` keep their case
    assert.strictEqual(
      await minify('<svg><foreignObject><myElement mixedCaseAttribute="value">Text</myElement></foreignObject></svg>', { caseSensitive: true }),
      '<svg><foreignObject><myElement mixedCaseAttribute="value">Text</myElement></foreignObject></svg>'
    );

    // Same for HTML inside MathML `annotation-xml`
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><myElement>Text</myElement></annotation-xml></math>', { caseSensitive: true }),
      '<math><annotation-xml encoding="text/html"><myElement>Text</myElement></annotation-xml></math>'
    );

    // Nested namespace transitions inherit the preserved name function
    assert.strictEqual(
      await minify('<svg><foreignObject><div><svg viewBox="0 0 1 1"><foreignObject><myElement>Text</myElement></foreignObject></svg></div></foreignObject></svg>', { caseSensitive: true }),
      '<svg><foreignObject><div><svg viewBox="0 0 1 1"><foreignObject><myElement>Text</myElement></foreignObject></svg></div></foreignObject></svg>'
    );

    // Without `caseSensitive`, HTML inside `foreignObject` is lower-cased
    assert.strictEqual(
      await minify('<svg><foreignObject><myElement mixedCaseAttribute="value">Text</myElement></foreignObject></svg>', {}),
      '<svg><foreignObject><myelement mixedcaseattribute="value">Text</myelement></foreignObject></svg>'
    );
  });

  test('Optimizes HTML inside `foreignObject` with `minifySVG`', async () => {
    // Whitespace collapse inside `foreignObject`
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100">   <div>   Hello   World   </div>   </foreignObject></svg>', { minifySVG: true, collapseWhitespace: true }),
      '<svg><foreignObject width="100" height="100"><div>Hello World</div></foreignObject></svg>'
    );

    // Comment removal inside `foreignObject`
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><!-- comment --><p>Text</p></foreignObject></svg>', { minifySVG: true, removeComments: true, collapseWhitespace: true }),
      '<svg><foreignObject width="100" height="100"><p>Text</p></foreignObject></svg>'
    );

    // Empty attribute removal inside `foreignObject`
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><div class="">Text</div></foreignObject></svg>', { minifySVG: true, removeEmptyAttributes: true, collapseWhitespace: true }),
      '<svg><foreignObject width="100" height="100"><div>Text</div></foreignObject></svg>'
    );

    // Empty element removal inside `foreignObject`
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><div></div><p>Text</p></foreignObject></svg>', { minifySVG: true, removeEmptyElements: true, collapseWhitespace: true }),
      '<svg><foreignObject width="100" height="100"><p>Text</p></foreignObject></svg>'
    );

    // Redundant attribute removal inside `foreignObject` (the `input` closes itself for SVGO)
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><form method="get"><input type="text"></form></foreignObject></svg>', { minifySVG: true, removeRedundantAttributes: true, collapseWhitespace: true }),
      '<svg><foreignObject width="100" height="100"><form><input/></form></foreignObject></svg>'
    );
  });

  test('Keeps optional end tags in `foreignObject` where SVGO reads them', async () => {
    // An omitted `</p>` would leave the block invalid XML, which costs the whole graphic its
    // optimization, so the end tags stay wherever SVGO reads them
    assert.strictEqual(
      await minify('<svg><rect width="10.0" height="10"/><foreignObject width="100" height="100"><p>Text</p><p>More</p></foreignObject></svg>', {
        minifySVG: true,
        removeOptionalTags: true,
        collapseWhitespace: true
      }),
      '<svg><rect width="10" height="10"/><foreignObject width="100" height="100"><p>Text</p><p>More</p></foreignObject></svg>'
    );

    // Outside the SVG the option applies as it always does
    assert.strictEqual(
      await minify('<ul><li>a</li></ul><svg><rect width="10.0" height="10"/></svg><p>b</p>', { minifySVG: true, removeOptionalTags: true }),
      '<ul><li>a</ul><svg><rect width="10" height="10"/></svg><p>b'
    );

    // Without `minifySVG` nothing reads the block as XML, and the option applies throughout
    assert.strictEqual(
      await minify('<svg><foreignObject width="100" height="100"><p>Text</p><p>More</p></foreignObject></svg>', {
        removeOptionalTags: true,
        collapseWhitespace: true
      }),
      '<svg><foreignObject width="100" height="100"><p>Text<p>More</p></foreignObject></svg>'
    );
  });

  test('Disables HTML-only options inside SVG for XML compatibility', async () => {
    // `decodeEntities` keeps `&` encoded inside SVG (bare `&` is invalid XML)
    assert.strictEqual(
      await minify('<svg><text>A &amp; B</text></svg>', { minifySVG: true, decodeEntities: true, collapseWhitespace: true }),
      '<svg><text>A &amp; B</text></svg>'
    );

    // `removeAttributeQuotes` must not strip quotes inside SVG (XML requires quotes)
    const noQuotes = await minify('<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>', { minifySVG: true, removeAttributeQuotes: true, collapseWhitespace: true });
    assert.ok(noQuotes.includes('viewBox="0 0 100 100"'), 'SVG attribute quotes preserved');

    // `removeTagWhitespace` must not remove space between SVG attributes
    const tagWhitespace = await minify('<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>', { minifySVG: true, removeTagWhitespace: true, collapseWhitespace: true });
    assert.ok(!tagWhitespace.includes('width="100"height'), 'Whitespace between SVG attributes preserved');
  });

  test('Applies `removeAttributeQuotes` inside SVG when `minifySVG` is disabled', async () => {
    // When `minifySVG` is false, SVG is parsed by the HTML parser—not an XML parser—
    // so unquoted attributes are valid and `removeAttributeQuotes` should work normally
    const result = await minify('<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="red"/></svg>', { minifySVG: false, removeAttributeQuotes: true, collapseWhitespace: true });
    assert.ok(result.includes('width=100'), 'Simple numeric SVG attribute quotes removed when `minifySVG` is off');
    assert.ok(result.includes('fill=red'), 'Simple string SVG attribute quotes removed when `minifySVG` is off');
  });

  test('Applies `removeAttributeQuotes` inside MathML', async () => {
    // MathML is never processed by SVGO, so `removeAttributeQuotes` is never restricted
    // inside MathML regardless of the `minifySVG` setting
    const result = await minify('<math display="block"><mi mathvariant="normal" id="x">x</mi></math>', { removeAttributeQuotes: true, collapseWhitespace: true });
    assert.ok(result.includes('display=block'), 'Simple string MathML attribute quotes removed');
    assert.ok(result.includes('mathvariant=normal'), 'MathML `mathvariant` attribute quotes removed');
    assert.ok(result.includes('id=x'), 'MathML `id` attribute quotes removed');
  });

  test('Applies `decodeEntities` inside SVG when `minifySVG` is disabled', async () => {
    // When `minifySVG` is false, SVGO is not invoked, so bare `&` is not a problem
    const result = await minify('<svg><text>A &amp; B</text></svg>', { minifySVG: false, decodeEntities: true, collapseWhitespace: true });
    assert.ok(result.includes('A & B'), 'Entities decoded inside SVG when `minifySVG` is off');
  });

  test('Applies `decodeEntities` inside MathML', async () => {
    // MathML is never processed by SVGO, so `decodeEntities` is never restricted inside MathML
    const result = await minify('<math><mi>A &amp; B</mi></math>', { decodeEntities: true, collapseWhitespace: true });
    assert.ok(result.includes('A & B'), 'Entities decoded inside MathML');
  });

  test('Keeps HTML-only options disabled inside `foreignObject` for XML validity', async () => {
    // The entire SVG block must be valid XML for SVGO—including `foreignObject` content

    // `decodeEntities` stays disabled inside `foreignObject`
    const encoded = await minify('<svg><foreignObject width="100" height="100"><p>A &amp; B</p></foreignObject></svg>', { minifySVG: true, decodeEntities: true, collapseWhitespace: true });
    assert.ok(encoded.includes('&amp;'), 'Entities stay encoded inside `foreignObject`');

    // `removeAttributeQuotes` stays disabled inside `foreignObject`
    const quoted = await minify('<svg><foreignObject width="100" height="100"><div class="test">Text</div></foreignObject></svg>', { minifySVG: true, removeAttributeQuotes: true, collapseWhitespace: true });
    assert.ok(quoted.includes('class="test"'), 'Attribute quotes preserved inside `foreignObject`');

    // But HTML options outside SVG still work
    const mixed = await minify('<div id="test"><svg><rect width="10" height="10" fill="red"/></svg><p class="x">A &amp; B</p></div>', {
      minifySVG: true,
      removeAttributeQuotes: true,
      decodeEntities: true,
      collapseWhitespace: true
    });
    assert.ok(mixed.includes('id=test'), 'Quotes removed in HTML before SVG');
    assert.ok(mixed.includes('class=x'), 'Quotes removed in HTML after SVG');
    assert.ok(mixed.includes('A & B'), 'Entities decoded in HTML after SVG');
  });

  test('Optimizes SVG inside `template`', async () => {
    const result = await minify('<template><svg><rect width="10.0" height="10" fill="red"/></svg></template>', { minifySVG: true, collapseWhitespace: true });
    // SVGO turns the `rect` into a `path`
    assert.strictEqual(result, '<template><svg><rect width="10" height="10" fill="red"/></svg></template>');
  });

  test('Throws on an SVGO error with `continueOnMinifyError: false`', async () => {
    await assert.rejects(
      () => minify('<svg><text>a &amp; b</text><rect width="10" height="10"/></svg>', {
        minifySVG: { plugins: [failingSVGOPlugin] },
        collapseWhitespace: true,
        continueOnMinifyError: false
      }),
      /SVGO plugin failure/
    );

    // Valid SVG should not throw even with `continueOnMinifyError: false`
    const result = await minify('<svg><rect width="10.0" height="10" fill="red"/></svg>', {
      minifySVG: true,
      collapseWhitespace: true,
      continueOnMinifyError: false
    });
    assert.strictEqual(result, '<svg><rect width="10" height="10" fill="red"/></svg>');
  });

  test('Produces consistent results with the cache', async () => {
    const opts = { minifySVG: true, collapseWhitespace: true };
    const input = '<svg><circle cx="10" cy="10" r="5"/></svg>';
    const r1 = await minify(input, opts);
    const r2 = await minify(input, opts);
    assert.strictEqual(r1, r2, 'Cached result should match first result');
  });

  test('Minifies the same with a custom SVG cache size', async () => {
    const input = '<svg><circle cx="10" cy="10" r="5" fill="red"/></svg>';
    const result = await minify(input, { minifySVG: true, cacheSVG: 100 });
    assert.strictEqual(result, await minify(input, { minifySVG: true }), 'SVG should minify the same with a custom cache size');
  });

  test('Does not share a cache entry between SVGO options differing only in a plugin function', async () => {
    const input = '<svg viewBox="0 0 1 1"><title>T</title><rect width="1" height="1"/></svg>';
    // Same plugin name and source; only the closed-over element name differs
    const removing = (/** @type {string} */ name) => ({
      name: 'removeElementCustom',
      fn: () => ({
        element: {
          enter: (/** @type {any} */ node, /** @type {any} */ parent) => {
            if (node.name === name) parent.children = parent.children.filter((/** @type {any} */ child) => child !== node);
          }
        }
      })
    });

    const resultTitle = await minify(input, { minifySVG: { plugins: [removing('title')] } });
    const resultRect = await minify(input, { minifySVG: { plugins: [removing('rect')] } });

    assert.ok(!resultTitle.includes('<title>') && resultTitle.includes('<rect'), resultTitle);
    assert.ok(resultRect.includes('<title>') && !resultRect.includes('<rect'), resultRect);
  });

  test('Does not confuse large SVG inputs with identical first/last 50 chars in the cache', async () => {
    const first50 = '<svg xmlns="http://www.w3.org/2000/svg" width="10"'; // exactly 50 chars
    const last50 = '<!-- ' + 'z'.repeat(35) + ' --></svg>'; // exactly 50 chars
    const filler = '<!-- ' + 'f'.repeat(1970) + ' -->'; // stripped by SVGO
    assert.strictEqual(first50.length, 50, '`first50` must be exactly 50 chars');
    assert.strictEqual(last50.length, 50, '`last50` must be exactly 50 chars');

    // Both middles are 34 chars—inputs are the same total length
    const svg1 = first50 + ' height="10"><rect fill="#f00"/>' + filler + last50;
    const svg2 = first50 + ' height="10"><rect fill="#0f0"/>' + filler + last50;

    assert.ok(svg1.length > 2048, 'Input must exceed the 2048-char threshold');
    assert.strictEqual(svg1.length, svg2.length, 'Inputs must be the same length to guarantee fingerprint collision');
    assert.strictEqual(svg1.slice(0, 50), svg2.slice(0, 50), 'First 50 chars must be identical');
    assert.strictEqual(svg1.slice(-50), svg2.slice(-50), 'Last 50 chars must be identical');

    const result1 = await minify(svg1, { minifySVG: true });
    const result2 = await minify(svg2, { minifySVG: true });

    assert.notStrictEqual(result1, result2, 'Different large SVG inputs must not share a cache entry');
    assert.ok(result1.includes('#f00') || result1.includes('red'), 'First result should contain the correct fill');
    assert.ok(result2.includes('#0f0') || result2.includes('lime'), 'Second result should contain the correct fill');
  });

  test('Does not remove SVG and MathML elements with `removeEmptyElements`', async () => {
    // SVG elements define their content via attributes (like `d`, `cx`, `r`)
    // They should not be removed as "empty" even without text content

    // Path with `d` attribute should be preserved
    assert.strictEqual(
      await minify('<svg><path d="M10 10 L90 90"></path></svg>', { removeEmptyElements: true }),
      '<svg><path d="M10 10 L90 90"></path></svg>'
    );

    // Circle with dimension attributes should be preserved
    assert.strictEqual(
      await minify('<svg><circle cx="50" cy="50" r="40"></circle></svg>', { removeEmptyElements: true }),
      '<svg><circle cx="50" cy="50" r="40"></circle></svg>'
    );

    // Empty SVG container elements should also be preserved
    assert.strictEqual(
      await minify('<svg><g></g></svg>', { removeEmptyElements: true }),
      '<svg><g></g></svg>'
    );

    // SVG with nested elements should all be preserved
    assert.strictEqual(
      await minify('<svg viewBox="0 0 100 100"><g><path d="M0 0h100v100H0z"></path></g></svg>', { removeEmptyElements: true }),
      '<svg viewBox="0 0 100 100"><g><path d="M0 0h100v100H0z"></path></g></svg>'
    );

    // MathML elements should also be preserved
    assert.strictEqual(
      await minify('<math><mi></mi></math>', { removeEmptyElements: true }),
      '<math><mi></mi></math>'
    );

    // Regular HTML empty elements should still be removed
    assert.strictEqual(
      await minify('<p>Hello <span></span>world</p>', { removeEmptyElements: true }),
      '<p>Hello world</p>'
    );

    // Empty `div` should still be removed
    assert.strictEqual(
      await minify('<div></div><p>Content</p>', { removeEmptyElements: true }),
      '<p>Content</p>'
    );

    // `foreignObject` contains HTML content—empty HTML elements inside should be removed
    assert.strictEqual(
      await minify('<svg><foreignObject><div></div></foreignObject></svg>', { removeEmptyElements: true }),
      '<svg><foreignObject></foreignObject></svg>'
    );

    // `foreignObject` with mixed content—empty span removed, text preserved
    assert.strictEqual(
      await minify('<svg><foreignObject><p>Text <span></span>here</p></foreignObject></svg>', { removeEmptyElements: true }),
      '<svg><foreignObject><p>Text here</p></foreignObject></svg>'
    );

    // `foreignObject` with whitespace collapsing
    assert.strictEqual(
      await minify('<svg><foreignObject>   <div>   Hello   World   </div>   </foreignObject></svg>', { removeEmptyElements: true, collapseWhitespace: true }),
      '<svg><foreignObject><div>Hello World</div></foreignObject></svg>'
    );

    // SVG elements after `foreignObject` should still be preserved (context restored)
    assert.strictEqual(
      await minify('<svg><foreignObject><div></div></foreignObject><path d="M0 0"></path></svg>', { removeEmptyElements: true }),
      '<svg><foreignObject></foreignObject><path d="M0 0"></path></svg>'
    );

    // Deeply nested: SVG in HTML in `foreignObject` with whitespace—inner SVG elements preserved
    assert.strictEqual(
      await minify(`<svg>
  <foreignObject>
    <div>
      <svg>
        <path d="M0 0"></path>
      </svg>
    </div>
  </foreignObject>
</svg>`, { removeEmptyElements: true, collapseWhitespace: true }),
      '<svg><foreignObject><div><svg><path d="M0 0"></path></svg></div></foreignObject></svg>'
    );

    // MathML inside `foreignObject` with whitespace—empty `div` removed, MathML preserved
    assert.strictEqual(
      await minify(`<svg>
  <foreignObject>
    <div>   </div>
    <math>
      <mi>x</mi>
    </math>
  </foreignObject>
</svg>`, { removeEmptyElements: true, collapseWhitespace: true }),
      '<svg><foreignObject><math><mi>x</mi></math></foreignObject></svg>'
    );

    // Triple nested with content and whitespace
    assert.strictEqual(
      await minify(`<svg>
  <foreignObject>
    <p>   Outer   text   </p>
    <svg>
      <foreignObject>
        <span>   Inner   text   </span>
        <div>   </div>
      </foreignObject>
    </svg>
  </foreignObject>
</svg>`, { removeEmptyElements: true, collapseWhitespace: true }),
      '<svg><foreignObject><p>Outer text</p><svg><foreignObject><span>Inner text</span></foreignObject></svg></foreignObject></svg>'
    );
  });

  test('Treats HTML in MathML `annotation-xml` as HTML', async () => {
    // `annotation-xml` with `encoding="text/html"` contains HTML—empty elements should be removed
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><div></div></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml encoding="text/html"></annotation-xml></math>'
    );

    // `annotation-xml` with `encoding="application/xhtml+xml"` also contains HTML
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="application/xhtml+xml"><span></span></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml encoding="application/xhtml+xml"></annotation-xml></math>'
    );

    // `annotation-xml` with other encoding (e.g., MathML)—content should be preserved as foreign
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="application/mathml+xml"><mi></mi></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml encoding="application/mathml+xml"><mi></mi></annotation-xml></math>'
    );

    // A repeated attribute is dropped after the first, so the first `encoding` decides
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/plain" encoding="text/html"><FOO>x</FOO></annotation-xml></math>', {}),
      '<math><annotation-xml encoding="text/plain"><FOO>x</FOO></annotation-xml></math>'
    );

    // `annotation-xml` without encoding attribute—content preserved as foreign
    assert.strictEqual(
      await minify('<math><annotation-xml><mi></mi></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml><mi></mi></annotation-xml></math>'
    );

    // `annotation-xml` with HTML content and whitespace collapsing
    assert.strictEqual(
      await minify(`<math>
  <annotation-xml encoding="text/html">
    <p>   Hello   <span></span>   World   </p>
  </annotation-xml>
</math>`, { removeEmptyElements: true, collapseWhitespace: true }),
      '<math><annotation-xml encoding="text/html"><p>Hello World</p></annotation-xml></math>'
    );

    // SVG inside `annotation-xml` HTML content—inner SVG preserved
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><div><svg><path d="M0 0"></path></svg></div></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml encoding="text/html"><div><svg><path d="M0 0"></path></svg></div></annotation-xml></math>'
    );

    // Mixed: Empty HTML removed, SVG preserved
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><div></div><svg><rect x="0" y="0"></rect></svg></annotation-xml></math>', { removeEmptyElements: true }),
      '<math><annotation-xml encoding="text/html"><svg><rect x="0" y="0"></rect></svg></annotation-xml></math>'
    );
  });

  test('Reads `textarea` and `title` as ordinary elements in SVG and MathML', async () => {
    // `textarea` and `title` hold text rather than markup, but that is an HTML rule: In SVG
    // and MathML they are ordinary elements, until an integration point leads back into HTML
    // https://html.spec.whatwg.org/multipage/parsing.html#html-integration-point
    //
    // A comment is removed where it is markup and kept where it is text; `a` stays in foreign
    // content where `div` or `p` would close it
    const options = { removeComments: true };
    let input;

    // Ordinary elements here, so a comment inside them is one
    assert.strictEqual(await minify('<svg><title><a><!-- c -->a</a></title></svg>', options), '<svg><title><a>a</a></title></svg>');
    assert.strictEqual(await minify('<svg><desc><a><!-- c -->a</a></desc></svg>', options), '<svg><desc><a>a</a></desc></svg>');
    assert.strictEqual(await minify('<math><title><a><!-- c -->a</a></title></math>', options), '<math><title><a>a</a></title></math>');

    // An element that is no integration point keeps its content foreign
    assert.strictEqual(await minify('<svg><g><textarea><a><!-- c -->a</a></textarea></g></svg>', options), '<svg><g><textarea><a>a</a></textarea></g></svg>');

    // What an integration point holds is HTML again, so raw text inside one is raw text—note
    // that the element itself does not decide this: `<svg><title>` is SVG, its content is not
    for (const [open, close] of [
      ['<svg><foreignObject>', '</foreignObject></svg>'],
      ['<svg><desc>', '</desc></svg>'],
      ['<svg><title>', '</title></svg>'],
      ['<math><mtext>', '</mtext></math>'],
      ['<math><mi>', '</mi></math>']
    ]) {
      input = `${open}<textarea><a><!-- c -->a</a></textarea>${close}`;
      assert.strictEqual(await minify(input, options), input, open);
    }

    // `annotation-xml` is one only where its `encoding` says it holds HTML
    for (const encoding of ['text/html', 'application/xhtml+xml', 'TEXT/HTML']) {
      input = `<math><annotation-xml encoding="${encoding}"><title><a><!-- c -->a</a></title></annotation-xml></math>`;
      assert.strictEqual(await minify(input, options), input, encoding);
    }

    // A name counts only in the namespace it belongs to, so neither set reaches into the other
    for (const [open, close] of [
      ['<math><title>', '</title></math>'],
      ['<math><desc>', '</desc></math>'],
      ['<math><foreignObject>', '</foreignObject></math>'],
      ['<svg><mtext>', '</mtext></svg>'],
      ['<svg><mi>', '</mi></svg>'],
      ['<svg><annotation-xml encoding="text/html">', '</annotation-xml></svg>']
    ]) {
      assert.strictEqual(
        await minify(`${open}<textarea><a><!-- c -->a</a></textarea>${close}`, options),
        `${open}<textarea><a>a</a></textarea>${close}`,
        open
      );
    }

    // Leaving an integration point enters the namespace around it again
    input = '<svg><foreignObject><math><title><textarea><a><!-- c -->a</a></textarea></title></math></foreignObject></svg>';
    assert.strictEqual(await minify(input, options), '<svg><foreignObject><math><title><textarea><a>a</a></textarea></title></math></foreignObject></svg>');
    input = '<svg><foreignObject><svg><title><a><!-- c -->a</a></title></svg></foreignObject></svg>';
    assert.strictEqual(await minify(input, options), '<svg><foreignObject><svg><title><a>a</a></title></svg></foreignObject></svg>');

    // With any other encoding, and with none, its content stays MathML, where `title` holds markup
    assert.strictEqual(
      await minify('<math><annotation-xml><title><a><!-- c -->a</a></title></annotation-xml></math>', options),
      '<math><annotation-xml><title><a>a</a></title></annotation-xml></math>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/plain"><title><a><!-- c -->a</a></title></annotation-xml></math>', options),
      '<math><annotation-xml encoding="text/plain"><title><a>a</a></title></annotation-xml></math>'
    );
  });

  test('Reads `iframe`, `xmp`, `script`, and `style` as ordinary elements in SVG and MathML', async () => {
    // They hold text as HTML elements, and are ordinary elements anywhere else (a comment
    // probes which: It is removed where it is markup and kept where it is text)
    const options = { removeComments: true };
    let input;

    for (const tag of ['iframe', 'xmp', 'script', 'style']) {
      // Foreign content here, so a comment inside them is one
      assert.strictEqual(await minify(`<svg><${tag}><a><!-- c -->a</a></${tag}></svg>`, options), `<svg><${tag}><a>a</a></${tag}></svg>`, tag);
      assert.strictEqual(await minify(`<math><${tag}><a><!-- c -->a</a></${tag}></math>`, options), `<math><${tag}><a>a</a></${tag}></math>`, tag);

      // What an integration point holds is HTML again, so the same element holds text there
      input = `<svg><foreignObject><${tag}><a><!-- c -->a</a></${tag}></foreignObject></svg>`;
      assert.strictEqual(await minify(input, options), input, tag);
    }
  });

  test('Reads raw text by namespace, not by name, with `decodeEntities`', async () => {
    // As an HTML element, `title` and `textarea` hold text that ends at their own end tag,
    // so only that one `<` needs escaping. In foreign content the same element holds markup,
    // and leaving the rest unescaped would turn text into elements
    const options = { decodeEntities: true };
    for (const tag of ['title', 'textarea']) {
      assert.strictEqual(await minify(`<svg><${tag}>&lt;b&gt;</${tag}></svg>`, options), `<svg><${tag}>&lt;b></${tag}></svg>`, tag);
      assert.strictEqual(await minify(`<math><${tag}>&lt;b&gt;</${tag}></math>`, options), `<math><${tag}>&lt;b></${tag}></math>`, tag);

      // What an integration point holds is HTML again, where the element holds text once more
      assert.strictEqual(
        await minify(`<svg><foreignObject><${tag}>&lt;b&gt;</${tag}></foreignObject></svg>`, options),
        `<svg><foreignObject><${tag}><b></${tag}></foreignObject></svg>`,
        tag
      );
    }

    // Raw text keeps its character references, and `iframe` holds raw text as an HTML element
    // alone—in foreign content it is an element like any other, whose text resolves them
    assert.strictEqual(await minify('<iframe>a&amp;b</iframe>', options), '<iframe>a&amp;b</iframe>');
    assert.strictEqual(await minify('<svg><iframe>a&amp;b</iframe></svg>', options), '<svg><iframe>a&b</iframe></svg>');


    // `annotation-xml` holds HTML only where its `encoding` says so, and a repeated attribute
    // is dropped after the first—so the first one decides it, whatever stands behind it
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/html"><title>&lt;b&gt;</title></annotation-xml></math>', options),
      '<math><annotation-xml encoding="text/html"><title><b></title></annotation-xml></math>'
    );
    assert.strictEqual(
      await minify('<math><annotation-xml encoding="text/plain" encoding="text/html"><title>&lt;b&gt;</title></annotation-xml></math>', options),
      '<math><annotation-xml encoding="text/plain"><title>&lt;b></title></annotation-xml></math>'
    );

    // So do `script` and `style`: Raw text as HTML elements, text that
    // resolves them in foreign content
    assert.strictEqual(await minify('<script>a&amp;b</script>', options), '<script>a&amp;b</script>');
    assert.strictEqual(await minify('<style>a&amp;b</style>', options), '<style>a&amp;b</style>');
    assert.strictEqual(await minify('<svg><script>a&amp;b</script></svg>', options), '<svg><script>a&b</script></svg>');
    assert.strictEqual(await minify('<svg><style>a&amp;b</style></svg>', options), '<svg><style>a&b</style></svg>');
    assert.strictEqual(await minify('<math><script>a&amp;lt;&lt;b</script></math>', options), '<math><script>a&amp;lt;&lt;b</script></math>');
  });

  test('Stays cheap reading the namespace an element sits in', async () => {
    // Reading it off the stack costs as much as the stack is deep, for every element whose
    // content is text—which a deep document turns quadratic
    await assertLinearGrowth(count => minify('<div>'.repeat(count * 10) + '<textarea>a</textarea>'.repeat(count)), 2000, 'Reading the namespace');
  });

  test('Keeps stray `svg` and `math` end tags in partial markup', async () => {
    for (const tag of ['svg', 'math']) {
      const input = `</${tag}><${tag}><rect/></${tag}><img/>`;
      assert.strictEqual(await minify(input, { partialMarkup: true }), input.replace('<img/>', '<img>'));
      assert.strictEqual(await minify(input, { partialMarkup: true, collapseWhitespace: true, keepClosingSlash: true }), input);
    }
  });

  // @@ Drop the skip once the Node floor reaches 24
  test('Costs a page little more for a single inline SVG', { skip: Number(process.versions.node.split('.')[0]) < 24 && 'Node 22’s V8 slows pages after foreign content regardless' }, () => {
    // Slowing the rest of the page down shows only in a process that hasn’t minified foreign
    // content before, so each attempt runs in a new one, timing the page without SVG first
    const urlMinifier = new URL('../src/htmlminifier.js', import.meta.url).href;
    const script = `
      import { minify } from ${JSON.stringify(urlMinifier)};
      const item = i => '<li class="item item-' + (i % 7) + '" id="i' + i + '"><a href="/topic/' + i + '" title="Topic ' + i + '">Topic <b>' + i + '</b></a> <span data-n="' + i + '">text  ' + i + '</span></li>\\n';
      const body = '<ul>' + Array.from({ length: 1500 }, (_, i) => item(i)).join('') + '</ul>';
      const page = svg => '<!DOCTYPE html><html lang="en"><head><title>T</title></head><body>' + svg + body + '</body></html>';
      const best = async html => {
        let min = Infinity;
        for (let i = 0; i < 15; i++) {
          const started = performance.now();
          await minify(html, { preset: 'comprehensive' });
          min = Math.min(min, performance.now() - started);
        }
        return min;
      };
      const plain = await best(page(''));
      const svg = await best(page('<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>'));
      console.log(JSON.stringify({ plain, svg }));
    `;
    let plain = 0;
    let svg = Infinity;
    for (let attempt = 0; attempt < 3 && svg > plain * 1.08; attempt++) {
      const { stdout, stderr, status, error } = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        encoding: 'utf8',
        timeout: 60000
      });
      assert.strictEqual(status, 0, `Probe process failed: ${error?.message ?? stderr}`);
      ({ plain, svg } = JSON.parse(stdout));
    }
    // Noise stays within 5%, the slowdown this catches is about 15%
    assert.ok(svg <= plain * 1.08, `The page took ${svg.toFixed(1)} ms with an SVG, ${plain.toFixed(1)} ms without`);
  });

  test('Applies `minifySVG` from a preset, and lets `minifySVG: false` override it', async () => {
    // The option is applied (SVGO shortens the color), and `minifySVG: false` overrides the
    // preset, leaving the SVG unchanged
    const input = '<svg><rect width="100" height="100" fill="#ff0000"/></svg>';
    const withSVGMin = await minify(input, { preset: 'comprehensive' });
    const withSVGOff = await minify(input, { preset: 'comprehensive', minifySVG: false });
    assert.ok(!withSVGMin.includes('#ff0000'), 'SVGO should shorten the color when `minifySVG` is enabled');
    assert.ok(withSVGOff.includes('#ff0000'), 'The color should be preserved when `minifySVG` is overridden to false');
  });

  test('Minifies oversized SVG input (>1 MB) normally but never caches it', async () => {
    const bigComment = '<!-- ' + 'x'.repeat(1024 * 1024) + ' -->';
    const input = `<svg><circle cx="10" cy="10" r="5"/>${bigComment}</svg>`;

    const before = getCacheStats().svg;
    const result1 = await minify(input, { minifySVG: true });
    const result2 = await minify(input, { minifySVG: true });
    const after = getCacheStats().svg;

    assert.strictEqual(result1, result2, 'Result should be identical whether or not it was cached');
    assert.ok(result1.includes('<circle'), 'SVG should still be minified');
    assert.strictEqual(after.gets, before.gets, 'Oversized input should never reach `cache.get()`');
    assert.strictEqual(after.size, before.size, 'Oversized input should never be stored in the cache');
  });

  test('Keeps valid attributes that SVGO doesn’t know', async () => {
    const sources = [
      '<svg><a download="f" href="/x" hreflang="en" ping="/p" referrerpolicy="no-referrer" rel="noreferrer" target="_blank" type="text/html"><text>x</text></a></svg>',
      '<svg><a xlink:href="/x" rel="noreferrer"><text>x</text></a></svg>',
      '<svg><circle id="a" r="9" pathLength="36"/><animate attributeName="r" dur="1s" href="#a" to="5"/></svg>',
      '<svg><g lang="de" onkeydown="f()" role="img"><text>x</text></g></svg>',
      '<svg><script crossorigin="anonymous" href="a.js" nonce="n"/></svg>'
    ];

    for (const source of sources) {
      assert.strictEqual(await minify(source, { minifySVG: true }), source);
      assert.strictEqual(await minify(source, { minifySVG: { floatPrecision: 2 } }), source);
    }
  });

  describe('`canMinifySVG`', () => {
    const input = '<svg><rect width="100" height="100" fill="#ff0000"/></svg><svg><circle cx="50" cy="50" r="40" fill="blue"/></svg>';

    test('Skips SVGO for that `svg` element on a `false` return', async () => {
      assert.strictEqual(await minify(input, { minifySVG: true, canMinifySVG: () => false }), input);
      assert.strictEqual(
        await minify(input, { minifySVG: true, canMinifySVG: text => text.includes('rect') }),
        '<svg><rect width="100" height="100" fill="red"/></svg><svg><circle cx="50" cy="50" r="40" fill="blue"/></svg>'
      );
    });

    test('Passes each `svg` element to the hook as the HTML pass wrote it', async () => {
      const received = [];
      const source = '<svg>\n  <!-- keep -->\n  <rect width="100"  height="100" />\n</svg>';
      const result = await minify(source, {
        minifySVG: true,
        collapseWhitespace: true,
        removeComments: true,
        canMinifySVG: text => {
          received.push(text);
          return false;
        }
      });
      assert.deepStrictEqual(received, ['<svg><rect width="100" height="100"/></svg>']);
      assert.strictEqual(result, received[0]);
    });

    test('Passes nested `svg` elements to the hook only within the outermost one', async () => {
      const received = [];
      const source = '<svg><svg><rect width="100" height="100"/></svg></svg>';
      const result = await minify(source, {
        minifySVG: true,
        canMinifySVG: text => {
          received.push(text);
          return false;
        }
      });
      assert.deepStrictEqual(received, [source]);
      assert.strictEqual(result, source);
    });

    test('Keeps an `svg` element exactly as written with `htmlmin:ignore`', async () => {
      const source = '<!-- htmlmin:ignore --><svg>\n  <!-- keep -->\n  <rect width="100"  height="100" />\n</svg><!-- htmlmin:ignore -->';
      const result = await minify(source, { minifySVG: true, collapseWhitespace: true, removeComments: true });
      assert.strictEqual(result, '<svg>\n  <!-- keep -->\n  <rect width="100"  height="100" />\n</svg>');
    });

    test('Keeps whitespace in `style` attributes that the CSS depends on', async () => {
      // With a space for the line break, the string closes, and the next declaration applies
      for (const style of ["color:'\n';opacity:0", "color:'&#10;';opacity:0", '\\6f  pacity:0']) {
        const source = `<svg><g style="${style}"><path d="M0 0h1"/></g></svg>`;
        assert.strictEqual(await minify(source, { minifySVG: true }), source.replaceAll('\n', '&#10;'));
      }
      // Functions of your own get these, too
      assert.strictEqual(await minify('<svg><g style="\\6f  pacity:0"></g></svg>', { minifySVG: () => '<svg/>' }), '<svg/>');
      assert.strictEqual(
        await minify('<svg><g style="font-family:&quot;A B&quot;;\n  opacity:0"><path d="M 0 0 L 1 0"/><path d="M0 1h1"/></g></svg>', { minifySVG: true }),
        '<svg><g style="font-family:&quot;A B&quot;;opacity:0"><path d="M0 0h1"/><path d="M0 1h1"/></g></svg>'
      );
    });

    test('Skips SVGO for an `svg` element holding `htmlmin:ignore` markup', async () => {
      const ignore = '<!-- htmlmin:ignore -->';
      const logs = [];
      const options = { minifySVG: true, collapseWhitespace: true, log: message => logs.push(String(message)) };

      // In content, in text, and in attribute values, which SVGO would all drop
      assert.strictEqual(await minify(`<svg><g   id="a"></g>${ignore}<g   id="b"></g>${ignore}</svg>`, options), '<svg><g id="a"></g><g   id="b"></g></svg>');
      assert.strictEqual(await minify(`<svg><text>a ${ignore} x ${ignore} b</text></svg>`, options), '<svg><text>a x b</text></svg>');
      assert.strictEqual(await minify(`<svg><rect title="${ignore}x  y${ignore}"/></svg>`, options), '<svg><rect title="x  y"/></svg>');
      // HTML text with whitespace at an end passes SVGO as a placeholder, which still collapses
      assert.strictEqual(
        await minify(`<svg><foreignObject><p>a ${ignore} x ${ignore} b</p></foreignObject></svg>`, options),
        '<svg><foreignObject><p>a x b</p></foreignObject></svg>'
      );
      assert.ok(logs.some(message => message.includes('htmlmin:ignore')));

      // Other `svg` elements are still optimized, as is one an ignored block holds entirely
      assert.strictEqual(
        await minify(`<svg><g id="a"></g>${ignore}<g id="b"></g>${ignore}</svg><svg><g id="c"></g></svg>${ignore}<svg><g></g></svg>${ignore}`, options),
        '<svg><g id="a"></g><g id="b"></g></svg><svg/><svg><g></g></svg>'
      );

      // A function of one’s own is skipped, too, also for raw text in HTML content
      assert.strictEqual(await minify(`<svg>${ignore}<g></g>${ignore}</svg>`, { minifySVG: () => '<svg/>' }), '<svg><g></g></svg>');
      assert.strictEqual(
        await minify(`<svg><foreignObject><script>${ignore}keep()${ignore}</script></foreignObject></svg>`, { minifySVG: () => '<svg/>' }),
        '<svg><foreignObject><script>keep()</script></foreignObject></svg>'
      );
    });

    test('Leaves CSS within an `svg` element as written only through `canMinifySVG`', async () => {
      const source = '<svg><style>.a { fill: red; }</style><rect class="a" width="10" height="10"/></svg>';
      const options = { minifySVG: true, minifyCSS: true, canMinifyCSS: () => false };
      assert.ok((await minify(source, options)).includes('<style>.a{fill:red}</style>'), 'SVGO should still minify the CSS');
      assert.strictEqual(await minify(source, { ...options, canMinifySVG: () => false }), source);
    });

    test('Does not call the hook when `minifySVG` is a function', async () => {
      let calls = 0;
      const logs = [];
      const result = await minify(input, {
        minifySVG: text => text.replace(/fill="[^"]*"/g, ''),
        canMinifySVG: () => {
          calls++;
          return false;
        },
        log: message => logs.push(String(message))
      });
      assert.ok(!result.includes('fill='), 'The function should still apply');
      assert.strictEqual(calls, 0);
      assert.ok(logs.some(message => message.includes('canMinifySVG') && message.includes('function of your own')));
    });

    test('Reports setting the hook without `minifySVG`', async () => {
      const logs = [];
      await minify(input, {
        canMinifySVG: () => true,
        log: message => logs.push(String(message))
      });
      assert.ok(logs.some(message => message.includes('canMinifySVG') && message.includes('minifySVG')));
    });

    test('Skips SVGO for an `svg` element holding a `style` or `script` type SVGO would change', async () => {
      const logs = [];
      const options = { minifySVG: true, log: message => logs.push(String(message)) };

      // Trimmed, these would make the style sheets apply and the scripts run
      for (const markup of [
        '<svg><style type=" text/css ">a { color: red }</style><style>b { color: red }</style><g id="a"></g></svg>',
        '<svg><style type=" ">a { color: red }</style><g id="a"></g></svg>',
        '<svg><style type="text/plain">a { color: red }</style><g id="a"></g></svg>',
        '<svg><script type=" ">a( 1 )</script><g id="a"></g></svg>',
        '<svg><svg><script type=" module ">a( 1 )</script></svg><g id="a"></g></svg>'
      ]) {
        logs.length = 0;
        assert.strictEqual(await minify(markup, options), markup);
        assert.ok(logs.some(message => message.includes('Skipping SVGO')));
      }

      // SVGO reads character references, and takes out other whitespace than browsers do
      for (const [markup, output] of [
        ['<svg><script type="\u00A0">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><script type="\u00A0module">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><script type="mod\n\nule">a( 1 )</script><g id="a"></g></svg>', '<svg><script type="mod&#10;&#10;ule">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><script type="&#32;">a( 1 )</script><g id="a"></g></svg>', '<svg><script type=" ">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><script type="&#x20;module">a( 1 )</script><g id="a"></g></svg>', '<svg><script type=" module">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><script type="&nbsp;">a( 1 )</script><g id="a"></g></svg>', '<svg><script type="\u00A0">a( 1 )</script><g id="a"></g></svg>'],
        ['<svg><style type="&#32;">a { color: red }</style><g id="a"></g></svg>', '<svg><style type=" ">a { color: red }</style><g id="a"></g></svg>']
      ]) {
        for (const decodeEntities of [false, true]) {
          logs.length = 0;
          assert.strictEqual(await minify(markup, { ...options, decodeEntities }), output ?? markup);
          assert.ok(logs.some(message => message.includes('Skipping SVGO')));
        }
      }

      // Other `svg` elements are still optimized, as are those with types SVGO leaves alone
      logs.length = 0;
      assert.strictEqual(
        await minify('<svg><style type=" ">a{}</style></svg><svg><g id="a"></g></svg>', options),
        '<svg><style type=" ">a{}</style></svg><svg/>'
      );
      assert.strictEqual(
        await minify('<svg><style type="TEXT/CSS">a { color: red }</style><script type="text/javascript">a( 1 )</script><g id="a"></g></svg>', options),
        '<svg><style type="TEXT/CSS">a{color:red}</style><script type="text/javascript">a( 1 )</script></svg>'
      );
      assert.strictEqual(logs.filter(message => message.includes('Skipping SVGO')).length, 1);

      // A function of one’s own decides for itself
      assert.strictEqual(await minify('<svg><script type=" ">a( 1 )</script></svg>', { minifySVG: () => '<svg/>' }), '<svg/>');
    });

    test('Skips SVGO when the hook throws, or rejects without `continueOnMinifyError`', async () => {
      const canMinifySVG = () => { throw new Error('Hook failure'); };
      const logs = [];
      const result = await minify(input, {
        minifySVG: true,
        canMinifySVG,
        log: message => logs.push(String(message))
      });
      assert.strictEqual(result, input);
      assert.ok(logs.some(message => message.includes('Hook failure')));

      await assert.rejects(minify(input, { minifySVG: true, continueOnMinifyError: false, canMinifySVG }), /Hook failure/);
    });

    test('Treats a hook that returns a promise as an error, whether it resolves or rejects', async () => {
      for (const canMinifySVG of [async () => false, () => Promise.reject(new Error('Hook failure'))]) {
        const logs = [];
        const result = await minify(input, {
          minifySVG: true,
          canMinifySVG,
          log: message => logs.push(String(message))
        });
        assert.strictEqual(result, input, 'The SVG should be left unminified');
        assert.ok(logs.some(message => message.includes('`canMinifySVG` must return a boolean')));
        await assert.rejects(minify(input, { minifySVG: true, continueOnMinifyError: false, canMinifySVG }), TypeError);
      }
    });
  });

  test('Lowercases only ASCII letters in names with `minifySVG`', async () => {
    const path = '<path d="M0 0"/></svg>';
    for (const minifySVG of [true, (/** @type {string} */ svg) => svg]) {
      for (const input of [
        `<svg on\u212Aeydown="alert(1)">${path}`,
        `<svg data-\u00C9="a" data-\u00E9="b">${path}`
      ]) {
        assert.strictEqual(await minify(input, { minifySVG }), input);
      }
      assert.strictEqual(await minify(`<svg VIEWBOX="0 0 1 1">${path}`, { minifySVG }), `<svg viewBox="0 0 1 1">${path}`);
    }
  });

  test('Reads content in the namespace browsers read it in', async () => {
    const image = '<img src=x onerror=alert(1)>';
    const style = `<style>${image}</style>`;
    const quoted = `<style><a title="</style></x y='"><i title='>">${image}'></i>`;
    // Where browsers drop a tag or read it as another one, everything from there on stays
    for (const input of [
      `<svg><foreignObject><p>a</foreignObject>${style}</svg>`,
      `<math><mi><b>a</mi>${style}</math>`,
      `<body><svg></body>${quoted}`,
      `<svg><desc><td>${quoted}`,
      `<svg><desc><image><svg>${quoted}`,
      `<math><annotation-xml encoding="text&#47;html">${style}</annotation-xml></math>`
    ]) {
      assert.strictEqual(await minify(input), input);
    }
    // Elsewhere, the `</style>` in the value ends nothing, so that what follows is a value, too
    for (const input of [
      `<svg><annotation-xml encoding="text/html"><title/>${quoted}`,
      `<svg><math><annotation-xml encoding="text/html"><title/>${quoted}`,
      `<math><foreignObject><mi/>${quoted}`,
      `<math><mi><mglyph>${quoted}`,
      `<table><tr><td><svg><tr>${quoted}`,
      `<svg><input><title></input>${quoted}`
    ]) {
      const output = await minify(input);
      assert.ok(output.includes(`<a title="</style></x y='"></a>`) && output.endsWith(`<i title='>">${image}'></i>`), output);
    }
  });

  test('Compares attribute names regardless of case', async () => {
    const input = '<svg><a onfocus="" ONFOCUS=alert(1) tabindex=0>x</a></svg>';
    assert.strictEqual(await minify(input), '<svg><a onfocus="" tabindex=0>x</a></svg>');
    assert.strictEqual(await minify(input, { removeEmptyAttributes: true }), '<svg><a tabindex=0>x</a></svg>');
    assert.strictEqual(await minify('<p onfocus="" ONFOCUS=alert(1)>x</p>', { caseSensitive: true, removeEmptyAttributes: true }), '<p>x</p>');
  });

  test('Minifies well-formed HTML in SVG and MathML', async () => {
    const options = { collapseWhitespace: true };
    assert.strictEqual(await minify('<svg><foreignObject> <table> <tr> <td> a </td> </tr> </table> </foreignObject></svg> <p> b </p>', options),
      '<svg><foreignObject><table><tr><td>a</td></tr></table></foreignObject></svg><p>b</p>'
    );
    assert.strictEqual(await minify('<p> <svg><path d="M0 0"></p> <p> b </p>', options), '<p><svg><path d="M0 0"></path></svg></p><p>b</p>');
  });

  test('Closes only elements in SVG and MathML with a slash, not HTML ones that share their names', async () => {
    const options = { selfCloseForeignElements: true };
    assert.strictEqual(await minify('<svg><foreignObject></foreignObject><g></g></svg>', options), '<svg><foreignObject/><g/></svg>');
    for (const [input, output] of [
      ['<svg><foreignObject><foreignObject></foreignObject><p>x</p></foreignObject></svg>', '<svg><foreignObject><foreignobject></foreignobject><p>x</p></foreignObject></svg>'],
      ['<math><annotation-xml encoding="text/html"><annotation-xml></annotation-xml><p>x</p></annotation-xml></math>']
    ]) {
      assert.strictEqual(await minify(/** @type {string} */ (input), options), output ?? input);
    }
  });

  test('Omits no end tag of an element a slash closes', async () => {
    const options = { removeOptionalTags: true, selfCloseForeignElements: true };
    assert.strictEqual(await minify('<div>a<svg><g><option></option></g></svg></div>', options), '<div>a<svg><g><option/></g></svg></div>');
  });

  test('Writes custom fragments between attributes without a value with `minifySVG`', async () => {
    for (const input of [
      '<svg <%= a %>><path d="M0 0"/></svg>',
      '<svg class="a" <?= $a ?> id="b"><path d="M0 0"/></svg>',
      '<svg class=a<%= b %>><path <%= c %>/></svg>'
    ]) {
      assert.strictEqual(await minify(input, { minifySVG: true }), input);
    }
    assert.strictEqual(await minify('<svg data-v-1 <%= a %>></svg>', { minifySVG: true }), '<svg data-v-1="" <%= a %>></svg>');
  });
});