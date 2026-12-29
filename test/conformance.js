#!/usr/bin/env node

// Checks that valid HTML stays valid, by option, with the W3C validator, which `npx` downloads
// unless it’s installed, so run by hand (`npm run test:conformance`)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getPreset, getPresetNames, minify } from '../src/htmlminifier.js';
import { OPTIONS_CODE, OPTIONS_STRUCTURAL } from './equivalence/runner.js';

// Valid as they are, each with something that an option could remove or shorten too much
const BODIES = {
  'description list, empty `dd`': '<dl><dt>a</dt><dd></dd></dl>',
  'description list, empty `dt`': '<dl><dt></dt><dd>a</dd></dl>',
  'description list, grouped': '<dl><div><dt>a</dt><dd></dd></div><div><dt>b</dt><dd>c</dd></div></dl>',
  'details, empty `summary`': '<details><summary></summary><p>a</p></details>',
  'details, heading in `summary`': '<details open><summary><h2>a</h2></summary>b</details>',
  'select, placeholder': '<p><select required aria-label="a"><option value="" label="b"></option><option value="c" selected="selected">c</option></select></p>',
  'select, groups': '<p><select aria-label="a"><optgroup label="b"><option>c</option></optgroup><optgroup label="d"></optgroup></select></p>',
  'datalist': '<p><input type="text" list="a" name="b" value="" aria-label="c"><datalist id="a"><option value="d"></option></datalist></p>',
  'ruby, empty `rt`': '<p><ruby>a<rt></rt></ruby></p>',
  'ruby, empty `rp`': '<p><ruby>a<rp>(</rp><rt>b</rt><rp></rp></ruby></p>',
  'table, empty cells': '<table><caption></caption><colgroup><col><col></colgroup><thead><tr><th scope="col"></th><th scope="col">a</th></tr></thead><tbody><tr><td></td><td>b</td></tr></tbody><tfoot><tr><td colspan="2">c</td></tr></tfoot></table>',
  'table, empty row group': '<table><tbody></tbody><tbody><tr><td rowspan="1">a</td></tr></tbody></table>',
  'meter and progress': '<p><meter value=".6"></meter> <progress></progress> <output></output></p>',
  'lists': '<ul><li></li><li>a</li></ul>\n<ol start="1" reversed="reversed"><li>b</li></ol>\n<menu><li>c</li></menu>',
  'heading group': '<hgroup><h2>a</h2><p></p></hgroup>',
  'form': '<form action="/a" method="get"><fieldset><legend></legend><p><label for="a">a</label> <input id="a" type="text" name="a" value="" placeholder=""></p><p><textarea name="b" aria-label="b"></textarea></p><p><input type="checkbox" name="c" value="on" checked="checked" aria-label="c"> <input type="image" src="d.png" alt="d"> <button type="submit">e</button></p></fieldset></form>',
  'images': '<figure><picture><source srcset="a.webp" type="image/webp"><img src="a.png" alt="" loading="eager"></picture><figcaption></figcaption></figure>\n<p><img src="b.png" alt="b" usemap="#c"></p><map name="c"><area shape="rect" coords="0,0,1,1" href="/d" alt="d"></map>',
  'embedded content': '<video controls><source src="a.mp4" type="video/mp4"><track src="a.vtt" kind="subtitles" srclang="en" label="b"></video>\n<audio src="a.mp3" controls></audio>\n<iframe src="a.html" title="b"></iframe>\n<iframe srcdoc="&lt;!DOCTYPE html>&lt;title>a&lt;/title>&lt;p>b &amp;amp;copy; c&lt;/p>" title="c"></iframe>\n<object data="a.svg" type="image/svg+xml"></object>',
  'SVG and MathML': '<p><svg viewBox="0 0 1 1" role="img" aria-label="a"><title>b</title><g></g><path d="M0 0h1v1z"/></svg> <math><mi>x</mi><mo>=</mo><mn>1</mn></math></p>',
  'references': '<p title="&amp;copy; &quot;a&quot;">&amp;copy; &amp;copy &amp;#169; b &amp; c &lt;d&gt; &nbsp;e <a href="?a=1&amp;copy=2&amp;lt;">f</a></p>',
  'phrasing content': '<blockquote cite="/a?b=1&amp;c"><p>a</p></blockquote>\n<p><time datetime="2026-01-01"></time> <data value="1">b</data> <bdo dir="rtl">c</bdo> <span class="e d" title="">f</span></p>\n<pre>\n\ng</pre>',
  'sections': '<header><nav aria-label="a"><a href="/">a</a></nav></header>\n<main><article><h2>b</h2><section><h3>c</h3></section></article></main>\n<aside><p>d</p></aside>\n<footer><address>e</address></footer>',
  'scripts': '<script>f("a\\u0004b")</script><script>g("c")</script>\n<script type="module">let a = 1;</script>\n<script type="application/json">{ "a": "\\u0080" }</script>\n<noscript><p>d</p></noscript>\n<template><p>e</p></template>',
  'styles': `<p style="color: red; quotes: '\\80 ' 'b';" class="b a">a</p><p style="">b</p>\n<dialog></dialog>`
};

const documentOf = (/** @type {string} */ body) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <title>a</title>
    <meta name="viewport" content="width=device-width">
    <link rel="stylesheet" href="a.css" media="all" type="text/css">
    <style>.a { color: red; }</style>
  </head>
  <body>
    <!-- a -->
    <h1>a</h1>
    ${body}
  </body>
</html>
`;

// Without `removeTagWhitespace`, which results in invalid HTML by design
const optionsSingle = Object.fromEntries(Object.entries({ ...OPTIONS_STRUCTURAL, ...OPTIONS_CODE, minifySVG: true }).filter(([name]) => name !== 'removeTagWhitespace'));
/** @type {Record<string, Record<string, unknown>>} */
const OPTION_SETS = {
  default: {},
  ...Object.fromEntries(Object.entries(optionsSingle).map(([name, value]) => [name, { [name]: value }])),
  ...Object.fromEntries(getPresetNames().map(name => [`preset ${name}`, getPreset(name) ?? {}])),
  all: optionsSingle
};
const SOURCE = 'source';

const dirOutput = fs.mkdtempSync(path.join(os.tmpdir(), 'html-minifier-conformance-'));
try {
  // What several option sets result in needs checking only once
  /** @type {Map<string, {nameBody: string, sets: string[]}>} */
  const outputs = new Map();
  for (const [nameBody, body] of Object.entries(BODIES)) {
    const html = documentOf(body);
    outputs.set(html, { nameBody, sets: [SOURCE] });
    for (const [nameSet, options] of Object.entries(OPTION_SETS)) {
      const output = await minify(html, /** @type {any} */ ({ ...options, log() {} }));
      const entry = outputs.get(output);
      if (entry) entry.sets.push(nameSet);
      else outputs.set(output, { nameBody, sets: [nameSet] });
    }
  }
  const entries = [...outputs.values()];
  [...outputs.keys()].forEach((output, index) => fs.writeFileSync(path.join(dirOutput, `${index}.html`), output));

  // Not `vnu`, which is another, outdated package; Windows runs `npx` only through a shell,
  // which the directory’s path as an argument would need quoting for
  const { error, status, stdout, stderr } = spawnSync('npx', ['--yes', 'vnu-jar', '--errors-only', '--exit-zero-always', '--format', 'json', '--stdout', '.'], { cwd: dirOutput, encoding: 'utf8', maxBuffer: Infinity, shell: process.platform === 'win32' });
  if (error || status !== 0) throw error ?? new Error(`Validator failed: ${stderr || stdout}`);

  /** @type {Map<string, {sets: string[], extract: string}>} */
  const errors = new Map();
  for (const { extract, message, type, url } of JSON.parse(stdout).messages) {
    if (type === 'info') continue;
    const entry = entries[parseInt(path.basename(fileURLToPath(url)), 10)];
    if (!entry) throw new Error(`Unexpected validator result for ${url}: ${message}`);
    const key = `${entry.nameBody}: ${message}`;
    const { sets } = errors.get(key) ?? { sets: [] };
    errors.set(key, { sets: [...new Set([...sets, ...entry.sets])], extract });
  }

  console.log(`Checked ${entries.length} documents, ${errors.size} errors`);
  for (const [key, { sets, extract }] of errors) {
    console.log(`\n${key}\n  options: ${sets.includes(SOURCE) ? 'none (the source is invalid)' : sets.join(', ')}\n  output:  ${JSON.stringify(extract)}`);
  }
  if (errors.size) process.exitCode = 1;
} catch (err) {
  console.error(/** @type {Error} */ (err).message);
  process.exitCode = 1;
} finally {
  fs.rmSync(dirOutput, { recursive: true, force: true });
}