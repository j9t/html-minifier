/**
 * Reading CSS as browsers and Lightning CSS do, to keep single rules as written
 * while the style sheet around them is minified, and to refuse CSS that
 * Lightning CSS can’t handle safely
 */

import { unescapeIdentifier } from './unused-css.js';
import { uniqueId } from './utils.js';

/** @typedef {{start: number, end: number}} Rule */

// Whitespace, comments, and CDO/CDC; strings; names; and any other character, one by one
const RE_TOKEN = /([ \t\n\r\f]+|\/\*[\s\S]*?(?:\*\/|$)|<!--|-->)|"(?:[^"\\\n\r\f]|\\(?:\r\n|[\s\S]))*"?|'(?:[^'\\\n\r\f]|\\(?:\r\n|[\s\S]))*'?|[@#]?(?:[-\w\x80-\uFFFF]|\\(?:[\da-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\n\r\f\da-fA-F]))+|[\s\S]/y;
const RE_URL_UNQUOTED = /\((?![ \t\n\r\f]*["'])(?:[^)\\]|\\[\s\S])*\)?/y;
const RE_LINE_BREAK = /\r\n|[\n\r\f]/g;
// At-rules that hold rules, which can be kept one by one
const RE_AT_RULE_GROUP = /^@(?:container|layer|media|supports)$/i;
// Lightning CSS moves layers across other rules, and imports may name layers
const RE_AT_RULE_ORDERED = /^@(?:import|layer)$/i;
/** @type {Record<string, string>} */
const closersByOpener = Object.assign(Object.create(null), { '(': ')', '[': ']', '{': '}' });
// Lightning CSS exhausts the stack at a few hundred levels where that is small (1 MB)
const MAX_NESTING = 100;
// Lightning CSS reads what’s in these functions several times, on each level
const MAX_NESTING_REREAD = 8;
const functionsReread = new Set(['abs', 'acos', 'asin', 'atan', 'atan2', 'calc', 'clamp', 'cos', 'exp', 'hypot', 'light-dark', 'log', 'max', 'min', 'mod', 'pow', 'rem', 'round', 'sign', 'sin', 'sqrt', 'tan']);

/**
 * Throw where CSS is nested so deeply that Lightning CSS could crash the process
 * or take exponential time
 * @param {string} css
 */
function assertNestingCSS(css) {
  // As in CSS, null characters are part of names
  const text = css.replaceAll('\0', '\uFFFD');
  /** @type {string[]} */
  const closers = [];
  /** @type {number[]} */
  const levelsReread = []; // Levels of `closers` that such functions opened
  let isReread = false;
  let end = 0;
  while (end < text.length) {
    const start = end;
    // Unlike `exec()`, this creates nothing for each token
    RE_TOKEN.lastIndex = start;
    RE_TOKEN.test(text);
    end = RE_TOKEN.lastIndex;
    if (end - start > 1 && text[end] !== '(') continue;

    const token = text.slice(start, end);
    const closer = closersByOpener[token];
    if (closer) {
      closers.push(closer);
      if (isReread) levelsReread.push(closers.length);
      if (closers.length > MAX_NESTING || levelsReread.length > MAX_NESTING_REREAD) {
        throw new Error('CSS is nested too deeply to be minified safely');
      }
    } else if (closers.length && token === closers[closers.length - 1]) {
      if (levelsReread[levelsReread.length - 1] === closers.length) levelsReread.pop();
      closers.pop();
    }

    isReread = false;
    if (text[end] === '(' && token.length > 1) {
      const name = unescapeIdentifier(token).toLowerCase();
      isReread = functionsReread.has(name);
      if (name === 'url') {
        RE_URL_UNQUOTED.lastIndex = end;
        if (RE_URL_UNQUOTED.test(text)) end = RE_URL_UNQUOTED.lastIndex;
      }
    }
  }
}

/**
 * Whether CSS can be put before a brace (as in a rule around it) and still reads the same,
 * that is, whether the first brace after it is that one
 * @param {string} css
 */
function endsBeforeBrace(css) {
  const text = css + '}';
  let end = 0;
  while (end < text.length) {
    const start = end;
    RE_TOKEN.lastIndex = start;
    RE_TOKEN.test(text);
    end = RE_TOKEN.lastIndex;
    if (end - start === 1 && (text[start] === '{' || text[start] === '}')) return start === css.length;
    if (text[end] === '(' && end - start > 2 && unescapeIdentifier(text.slice(start, end)).toLowerCase() === 'url') {
      RE_URL_UNQUOTED.lastIndex = end;
      if (RE_URL_UNQUOTED.test(text)) end = RE_URL_UNQUOTED.lastIndex;
    }
  }
  return false;
}

/**
 * Find the rules that hold the given positions, the innermost ones within at-rules that group rules
 * @param {string} css
 * @param {number[]} positions - In ascending order
 * @returns {Rule[] | null} Null where a position is in no rule, in one without an end of its own, or in one whose order matters
 */
function findRules(css, positions) {
  /** @type {Rule[]} */
  const rules = [];
  /** @type {string[]} */
  const closers = [];
  let next = 0;
  let groups = 0;
  let start = -1;
  let nameAtRule = '';
  let isOrdered = false;
  let end = 0;
  while (end < css.length && next < positions.length) {
    const index = end;
    RE_TOKEN.lastIndex = index;
    const match = RE_TOKEN.exec(css);
    if (!match) return null;
    const token = match[0];
    end = RE_TOKEN.lastIndex;
    if (match[1] !== undefined) continue;

    const position = positions[next] ?? Infinity;
    if (start === -1) {
      if (position < index) return null;
      if (token === '}' && groups) {
        groups--;
        continue;
      }
      start = index;
      nameAtRule = token.length > 1 && token[0] === '@' ? unescapeIdentifier(token) : '';
      isOrdered = false;
    }
    if (token[0] === '@') isOrdered ||= RE_AT_RULE_ORDERED.test(unescapeIdentifier(token));

    // Unquoted URLs may hold any character but `)`
    if (css[end] === '(' && unescapeIdentifier(token).toLowerCase() === 'url') {
      RE_URL_UNQUOTED.lastIndex = end;
      if (RE_URL_UNQUOTED.test(css)) end = RE_URL_UNQUOTED.lastIndex;
      continue;
    }

    let isEnd = false;
    if (closers.length && token === closers[closers.length - 1]) {
      closers.pop();
      isEnd = !closers.length && token === '}';
    } else if (token === '{' && !closers.length && position > index && RE_AT_RULE_GROUP.test(nameAtRule)) {
      groups++;
      start = -1;
    } else if (closersByOpener[token]) {
      closers.push(closersByOpener[token]);
    } else if (!closers.length && token === ';') {
      isEnd = nameAtRule !== '';
    } else if (!closers.length && token === '}' && groups) {
      if (position <= index) return null;
      groups--;
      start = -1;
    }

    if (isEnd) {
      if (position < end) {
        if (isOrdered) return null;
        rules.push({ start, end });
      }
      while ((positions[next] ?? Infinity) < end) next++;
      start = -1;
    }
  }

  return next === positions.length ? rules : null;
}

/**
 * Replace the rules Lightning CSS reports with unknown at-rules, which it leaves in place
 * @param {string} css
 * @param {Array<{line: number, column: number} | undefined>} locations - One-based
 * @returns {{css: string, name: string, restore: (output: string) => string | null} | null} The
 *  style sheet to minify, what the names of the at-rules start with, and a function that puts the
 *  rules back (null where they aren’t all in place); null where the rules can’t be kept alone
 */
function setRulesAside(css, locations) {
  const lines = [0];
  for (const match of css.matchAll(RE_LINE_BREAK)) lines.push(match.index + match[0].length);
  const positions = locations.map(location => location ? (lines[location.line - 1] ?? NaN) + location.column - 1 : NaN);
  if (positions.some(Number.isNaN)) return null;

  const rules = findRules(css, positions.sort((a, b) => a - b));
  if (!rules) return null;
  const texts = rules.map(({ start, end }) => css.slice(start, end));

  const name = uniqueId(css);
  let rest = '';
  let last = 0;
  rules.forEach(({ start, end }, i) => {
    rest += `${css.slice(last, start)}@${name}-${i};`;
    last = end;
  });

  return {
    css: rest + css.slice(last),
    name,
    restore: output => {
      let count = 0;
      let isOrdered = true;
      const restored = output.replace(new RegExp(`@${name}-(\\d+);`, 'g'), (_match, i) => {
        isOrdered &&= Number(i) === count++;
        return texts[i] ?? '';
      });
      return isOrdered && count === texts.length ? restored : null;
    }
  };
}

export { assertNestingCSS, endsBeforeBrace, setRulesAside };