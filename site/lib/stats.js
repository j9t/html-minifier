// The result’s status line: sizes in bytes, as they are served, and token savings once counted

/** @typedef {{input: number, output: number}} Tokens */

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
  const saved = original - minified;
  const percentage = (original ? 100 * saved / original : 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `${formatCount(saved, unit)} (${percentage}%)`;
};

/**
 * @param {string} input
 * @param {string} output
 * @param {Tokens} [tokens]
 */
export const describeSavings = (input, output, tokens) => {
  const sizeInput = encoder.encode(input).length;
  const sizeOutput = encoder.encode(output).length;
  const sizes = `Original size: ${formatCount(sizeInput, 'byte')}, minified size: ${formatCount(sizeOutput, 'byte')}, savings: ${describeChange(sizeInput, sizeOutput, 'byte')}`;
  return `${sizes} and ${tokens ? describeChange(tokens.input, tokens.output, 'token') : '? tokens'}`;
};

/** @param {Tokens} tokens */
export const describeTokens = (tokens) => `${formatNumber(tokens.input)} → ${formatCount(tokens.output, 'token')}`;