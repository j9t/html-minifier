import { describe, test } from 'node:test';
import assert from 'node:assert';
import { OutputBuffer } from '../src/lib/output.js';
import { createRandom } from './equivalence/generate.js';

const createOutput = () => new OutputBuffer({
  recordsTags: true,
  recordsMerges: true,
  escapesOpenLt: true,
  holdsIgnored: entry => entry.includes('ignored')
});

describe('Output buffer', () => {
  test('Skips the same entries as a walk without memory, whatever changes in between', () => {
    const random = createRandom(1);
    const pick = (/** @type {number} */ count) => Math.floor(random() * count);
    const entries = ['', '', '', '<!-- a -->', '<!--ignored-->', '<p>', '</p>', 'text'];
    const output = createOutput();
    for (let step = 0; step < 20000; step++) {
      const { length } = output.entries;
      const action = pick(10);
      const entry = entries[pick(entries.length)] ?? '';
      if (action < 5 || length < 2) output.push(entry, entry.startsWith('<'));
      else if (action < 7) output.set(pick(length), entry);
      else if (action < 9) output.remove(pick(length));
      else output.truncate(length - pick(3));

      const run = [output.runEmpty, output.runQuiet, output.runStartless][pick(3)] ?? output.runEmpty;
      const start = pick(output.entries.length);
      let index = start;
      while (index > 0 && run.skips(output.entries[index] ?? '')) index--;
      assert.strictEqual(output.skipRun(run, start), index);
      assert.strictEqual(output.tags?.length, output.entries.length);
    }
  });

  test('Moves positions with the entries they are for', () => {
    const output = createOutput();
    for (const entry of ['<p>', '', '<style>', 'a{}', '</style>', 'b']) output.push(entry, entry.startsWith('<'));
    const record = { kind: /** @type {const} */ ('style'), start: 2, content: 3, end: 4, key: '', tail: '', deferred: false, hasIDs: false, startTag: null };
    output.mergeRecords?.push(record);
    output.preLineEndIndex = 5;
    output.remove(1);
    assert.deepStrictEqual([record.start, record.content, record.end, record.key], [1, 2, 3, '']);
    assert.strictEqual(output.preLineEndIndex, 4);
    output.truncate(3);
    assert.deepStrictEqual(output.mergeRecords, []);
    assert.strictEqual(output.preLineEndIndex, -1);
  });
});