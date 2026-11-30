// The result’s status line: sizes in bytes, as they are served, and the change in tokens, too,
// once counted; signed alike in amount and percentage, minus for what shrank, as in the CLI.
// Whether tokens are counted is kept across visits, as their vocabulary costs a download
// only the first time.

/** @typedef {{input: number, output: number}} Tokens */

const KEY_TOKENS = 'html-minifier:tokens';

const encoder = new TextEncoder();

/** @param {number} num */
export const formatNumber = (num) => num.toLocaleString('en-US');

/**
 * @param {number} num
 * @param {string} unit - Singular
 */
const formatCount = (num, unit) => `${formatNumber(num)} ${unit}${Math.abs(num) === 1 ? '' : 's'}`;

/**
 * @param {number} original
 * @param {number} minified
 * @param {string} unit - Singular
 */
const describeChange = (original, minified, unit) => {
  const change = minified - original;
  // One decimal at most, without trailing zeros, nor a sign for what rounds to 0
  const percentage = formatNumber(Math.round(original ? 1000 * change / original : 0) / 10 || 0);
  const sign = (/** @type {string} */ value) => (change > 0 && value !== '0' ? '+' : '') + value;
  return `${sign(formatCount(change, unit))} (${sign(percentage)}%)`;
};

/**
 * @param {string} input
 * @param {string} output
 * @param {Tokens} [tokens]
 */
export const describeResult = (input, output, tokens) => {
  const sizeInput = encoder.encode(input).length;
  const sizeOutput = encoder.encode(output).length;
  const sizes = `Original size: ${formatCount(sizeInput, 'byte')} · Minified size: ${formatCount(sizeOutput, 'byte')} · Change: ${describeChange(sizeInput, sizeOutput, 'byte')}`;
  return `${sizes} and ${tokens ? describeChange(tokens.input, tokens.output, 'LLM token') : '? LLM tokens'}`;
};

/** @param {Tokens} tokens */
export const describeTokens = (tokens) => `${formatNumber(tokens.input)} → ${formatCount(tokens.output, 'token')}`;

// Getting the storage throws, too, where site data is blocked
const getLocalStorage = () => globalThis.localStorage;

export const prefersTokens = (getStorage = getLocalStorage) => {
  try {
    return getStorage()?.getItem(KEY_TOKENS) === '1';
  } catch {
    return false;
  }
};

export const rememberTokens = (getStorage = getLocalStorage) => {
  try {
    getStorage()?.setItem(KEY_TOKENS, '1');
  } catch {
    // Counts are then asked for anew with each visit
  }
};