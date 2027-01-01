/**
 * The output while it’s being written, and what goes by position in it
 */

import { RE_ESCAPE_LT, RE_START_TAG, RE_TAG_OPEN } from './constants.js';

/**
 * @typedef {Object} MergeRecord
 *  A `script` or `style` element for `mergeScripts` or `mergeStyles`, by where its parts sit
 *  in the output buffer.
 *
 * @prop {'script' | 'style'} kind
 * @prop {number} start - Index of the start tag’s first entry
 * @prop {number} content - Index of the first content entry
 * @prop {number} end - Index of the end tag
 * @prop {string | null} key - What its attributes make of it (`null` to keep it apart)
 * @prop {string} tail - For style sheets, the last CSS of its run that isn’t blank, once parsed
 * @prop {boolean} deferred - For style sheets, whether its CSS is left to be minified with its run’s
 * @prop {boolean} hasIDs - Whether it has an `id` that `mergeRemovingIDs` removes where it’s merged
 * @prop {{written: string[], withoutIDs: string[]} | null} startTag - Where it has IDs, its start
 *  tag’s entries as written and without them
 */

/**
 * A run of entries that walks back through the output step over: where the last such walk began
 * and the entry it stopped at, so a later walk that gets there can skip them; the longest such run,
 * and in `latest`, the last one that wasn’t
 * @typedef {{top: number, bottom: number, skips: (entry: string) => boolean, latest?: Run}} Run
 */

/**
 * @param {MergeRecord} record
 * @param {number} index - Of the entry removed
 */
function shiftMergeRecord(record, index) {
  if (record.start === index || record.content === index || record.end === index) {
    record.key = null;
  }
  if (record.start > index) record.start--;
  if (record.content > index) record.content--;
  if (record.end > index) record.end--;
}

/**
 * Output entries (tags, text, comments), which may still change while later ones are written.
 * Read `entries` directly, but only change them through the methods, as these keep the
 * positions below true.
 */
class OutputBuffer {
  /**
   * @param {object} options
   * @param {boolean} options.recordsTags - Whether to record which entries are tags
   * @param {boolean} options.recordsMerges - Whether to record elements that may be merged
   * @param {boolean} options.escapesOpenLt - Whether text may hold a `<` that removals could make a tag
   * @param {(entry: string) => boolean} options.holdsIgnored - Whether a comment stands for `htmlmin:ignore` content
   */
  constructor({ recordsTags, recordsMerges, escapesOpenLt, holdsIgnored }) {
    /** @type {string[]} */
    this.entries = [];
    // Whether each entry is a tag—the only place lines may break
    /** @type {boolean[] | null} */
    this.tags = recordsTags ? [] : null;

    // Whether a node was removed since the last output
    this.removed = false;
    // Whether the last element is a removed block (or one removed after an element
    // that doesn’t render), which text after it reads past
    this.followsRemovedBlock = false;

    // Where the last trim walk began that came to text it couldn’t trim, past end tags alone:
    // A later walk that gets there finds the same, until an entry up to there changes
    this.trimSettledIndex = -1;
    // Likewise, but where the walk came to whitespace that inline end tags and the like keep
    this.trimKeptIndex = -1;
    // Likewise for whether something precedes elements that don’t render
    this.transparentRunIndex = -1;

    // Empty entries, empty ones or comments, and all but start tags
    /** @type {Run} */
    this.runEmpty = { top: -1, bottom: -1, skips: entry => !entry };
    /** @type {Run} */
    this.runQuiet = {
      top: -1,
      bottom: -1,
      // Comments as `<!…`, not `htmlmin:ignore` content, which renders
      skips: entry => !entry || (entry.charCodeAt(0) === 60 /* < */ && entry.charCodeAt(1) === 33 /* ! */ && !holdsIgnored(entry))
    };
    /** @type {Run} */
    this.runStartless = { top: -1, bottom: -1, skips: entry => !RE_START_TAG.test(entry) };
    this.runs = [this.runEmpty, this.runQuiet, this.runStartless].flatMap((/** @type {Run} */ run) => {
      run.latest = { top: -1, bottom: -1, skips: run.skips };
      return [run, run.latest];
    });

    // Under `collapseWhitespace`, the text whose trailing whitespace sits before or between
    // elements that don’t render, kept until what follows them shows whether it separates anything
    this.transparentGapIndex = -1;
    // Text ending in a line break before an end tag inside `pre`, which goes if only end tags
    // follow up to `</pre>`
    this.preLineEndIndex = -1;
    // Where the last element whose whitespace may not be trimmed ended; what lies up to there stays
    // as written, also where `canTrimWhitespace` decides by attributes the trim walk lacks
    this.noTrimEndIndex = -1;
    // The same for the last element whose whitespace may not be collapsed
    this.noCollapseEndIndex = -1;
    // The last entry, if it’s text that loses its trailing whitespace to the tag after it,
    // for that whitespace to come back should the element go
    this.textTrimmedEndIndex = -1;

    // The first text entry that may hold a `<` kept as text without a `>` after it
    this.escapesOpenLt = escapesOpenLt;
    this.openLtIndex = -1;
    this.openLtChecked = false;

    // Entries changed while a start tag trims, with what they were, while recording
    /** @type {Array<[number, string]> | null} */
    this.trimsRecorded = null;

    // The elements that may be merged, in output order, and the one being parsed
    /** @type {MergeRecord[] | null} */
    this.mergeRecords = recordsMerges ? [] : null;
    /** @type {MergeRecord | null} */
    this.mergeRecord = null;
  }

  /**
   * @param {string} entry
   * @param {boolean} isTag
   */
  push(entry, isTag) {
    this.textTrimmedEndIndex = -1;
    if (entry && this.escapesOpenLt) {
      if (this.removed) this.escapeOpenLt(entry);
      if (!isTag) {
        this.openLtChecked = false;
        // `indexOf` settles most text, and is much faster than `lastIndexOf`
        if (this.openLtIndex === -1 && entry.indexOf('<') !== -1 && entry.lastIndexOf('<') > entry.lastIndexOf('>')) this.openLtIndex = this.entries.length;
      }
    }
    this.entries.push(entry);
    this.tags?.push(isTag);
    if (entry) {
      this.removed = false;
      this.followsRemovedBlock = false;
    }
  }

  /**
   * @param {number} index
   * @param {string} entry
   */
  set(index, entry) {
    const entryPrev = this.entries[index];
    this.trimsRecorded?.push([index, entryPrev ?? '']);
    if (entryPrev === entry) return;
    this.entries[index] = entry;
    this.unsettle(index);
    for (const run of this.runs) {
      if (index <= run.top && (index === run.bottom ? run.skips(entry) : index > run.bottom && !run.skips(entry))) run.top = -1;
    }
  }

  // Entries after `index` move down by one, so a settled walk from there on is no longer one
  /** @param {number} index */
  remove(index) {
    this.entries.splice(index, 1);
    this.tags?.splice(index, 1);
    if (index < this.openLtIndex) this.openLtIndex--;
    else this.escapeOpenLt('');
    this.unsettle(index);
    if (index <= this.preLineEndIndex) this.preLineEndIndex = index === this.preLineEndIndex ? -1 : this.preLineEndIndex - 1;
    // Past an empty entry removed from the run, the run is one shorter
    for (const run of this.runs) {
      if (index <= run.top) run.top = index > run.bottom ? run.top - 1 : -1;
    }
    if (this.mergeRecords) {
      // Recorded in output order, so those before `index` stay as they are
      for (let i = this.mergeRecords.length - 1; i >= 0; i--) {
        const record = /** @type {MergeRecord} */ (this.mergeRecords[i]);
        if (record.end < index) break;
        shiftMergeRecord(record, index);
      }
      if (this.mergeRecord) shiftMergeRecord(this.mergeRecord, index);
    }
  }

  /** @param {number} length */
  truncate(length) {
    this.entries.length = Math.max(0, length);
    const { length: count } = this.entries;
    if (this.tags) this.tags.length = count;
    this.unsettle(length);
    for (const run of this.runs) {
      if (length <= run.top) run.top = length > run.bottom + 1 ? length - 1 : -1;
    }
    if (length <= this.openLtIndex) this.openLtIndex = -1;
    if (this.transparentGapIndex >= count) this.transparentGapIndex = -1;
    if (this.preLineEndIndex >= count) this.preLineEndIndex = -1;
    if (this.noTrimEndIndex >= count) this.noTrimEndIndex = -1;
    if (this.noCollapseEndIndex >= count) this.noCollapseEndIndex = -1;
    const { mergeRecords, mergeRecord } = this;
    if (mergeRecords) {
      while (mergeRecords.length && /** @type {MergeRecord} */ (mergeRecords[mergeRecords.length - 1]).end >= count) {
        mergeRecords.pop();
      }
      if (mergeRecord && mergeRecord.start >= count) this.mergeRecord = null;
      else if (mergeRecord && mergeRecord.content >= count) mergeRecord.content = -1;
    }
    this.removed = true;
  }

  /**
   * Put one entry in place of those from `start` to `end` (exclusive), once all is written, as
   * only walks are kept true
   * @param {number} start
   * @param {number} end
   * @param {string} entry
   */
  replaceRange(start, end, entry) {
    this.entries.splice(start, end - start, entry);
    this.tags?.splice(start, end - start, false);
    this.unsettle(start);
    for (const run of this.runs) {
      run.top = -1;
    }
  }

  // Forget the walks that went past `index`
  /** @param {number} index */
  unsettle(index) {
    if (index <= this.trimSettledIndex) this.trimSettledIndex = -1;
    if (index <= this.trimKeptIndex) this.trimKeptIndex = -1;
    if (index <= this.transparentRunIndex) this.transparentRunIndex = -1;
  }

  // The nearest entry from `index` down that `run` doesn’t skip (or 0), past what a walk went past
  // before, so that walking back over removed nodes and comments doesn’t grow quadratic
  /**
   * @param {Run} run
   * @param {number} index
   */
  skipRun(run, index) {
    const { entries } = this;
    const latest = /** @type {Run} */ (run.latest);
    const indexStart = index;
    while (index > 0 && run.skips(entries[index] ?? '')) {
      const known = index <= run.top && index > run.bottom ? run : index <= latest.top && index > latest.bottom ? latest : null;
      if (known) {
        index = known.bottom;
        break;
      }
      index--;
    }
    // A shorter run doesn’t replace a longer one, which entries removed above it may expose again
    if (index < indexStart && indexStart > run.top) {
      const target = indexStart - index >= run.top - run.bottom ? run : latest;
      target.top = indexStart;
      target.bottom = index;
    }
    return index;
  }

  // The nearest entries before and from `index` that aren’t empty, as removed nodes leave them
  /**
   * @param {number} index
   * @returns {[number, number]}
   */
  findNeighbors(index) {
    const { entries } = this;
    let before = index - 1;
    while (before >= 0 && entries[before] === '') {
      before--;
    }
    let after = index;
    while (after < entries.length && entries[after] === '') {
      after++;
    }
    return [before, after];
  }

  // The end of the text written last, back to the markup before it
  /** @param {number} length */
  getTextBefore(length) {
    let text = '';
    for (let i = this.entries.length - 1; i >= 0 && text.length < length; i--) {
      i = this.skipRun(this.runEmpty, i);
      const entry = this.entries[i] ?? '';
      if (this.tags?.[i] || (entry.charCodeAt(0) === 60 /* < */ && entry.charCodeAt(entry.length - 1) === 62 /* > */)) break;
      text = entry + text;
    }
    return text.slice(-length);
  }

  // Where a node was removed after a `<` kept as text, `next` moves up to it and would make it a
  // tag (`<<!---->img>`), or become part of one, so such a `<` is written as a reference
  // (browsers read what was removed as the end of the tag, and `next` as text)
  /** @param {string} next */
  escapeOpenLt(next) {
    if (this.openLtIndex === -1) return;
    // A tag or comment may be removed yet, so for text after it, the `<` still counts; for
    // another one right after it, there is nothing new to check
    const isMarkup = next.length > 1 && next.charCodeAt(0) === 60 /* < */;
    if (isMarkup && this.openLtChecked) return;
    const { entries, openLtIndex } = this;
    let index = entries.length - 1;
    let text = '';
    for (; index >= openLtIndex; index--) {
      const entry = entries[index] ?? '';
      const end = entry.lastIndexOf('>') + 1;
      text = entry.slice(end) + text;
      if (end) break;
    }
    if (RE_TAG_OPEN.test(text + next.charAt(0))) {
      for (let i = Math.max(index, openLtIndex); i < entries.length; i++) {
        const entry = entries[i] ?? '';
        const end = entry.lastIndexOf('>') + 1;
        if (entry.indexOf('<', end) !== -1) this.set(i, entry.slice(0, end) + entry.slice(end).replace(RE_ESCAPE_LT, '&lt;'));
      }
    } else if (isMarkup) {
      this.openLtChecked = true;
      return;
    }
    this.openLtIndex = -1;
  }
}

export { OutputBuffer };