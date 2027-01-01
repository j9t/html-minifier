// How often each token may be read on average: Lists that differ in many ways can nest sorters
// to where it takes quadratic time, and beyond this, what is left of them stays as is;
// real pages need up to 16
const READS_PER_TOKEN = 50;

class Sorter {
  /** @param {{left: number}} budget */
  constructor(budget) {
    // Shared with nested sorters
    this.budget = budget;
    // Tokens that all lists hold, most frequent first, which so come first
    /** @type {Set<string>} */
    this.shared = new Set();
    // Rank per other token, in the order the keys were added—looked up per token, so a
    // token list sorts in one pass instead of one scan per known key
    /** @type {Map<string, number>} */
    this.rank = new Map();
    /** @type {Map<string, Sorter | (() => Sorter)>} */
    this.sorterMap = new Map();
  }

  /** @param {string} token */
  child(token) {
    let child = this.sorterMap.get(token);
    // Nested sorters are built on first use, as most are never reached
    if (typeof child === 'function') {
      child = child();
      this.sorterMap.set(token, child);
    }
    return child;
  }

  /**
   * @param {string[]} tokens
   * @returns {string[]}
   */
  sort(tokens) {
    /** @type {string[]} */
    const sorted = [];
    let rest = tokens;
    // Not recursive, as sorters can nest deeply
    /** @type {Sorter | undefined} */
    let sorter = this;
    while (sorter && rest.length && this.budget.left > 0) {
      this.budget.left -= rest.length;
      const { shared, rank } = sorter;
      if (shared.size) {
        /** @type {Map<string, number>} */
        const counts = new Map();
        for (const token of rest) {
          if (shared.has(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
        }
        // Up to the first one missing, which leaves what follows as is
        const taken = new Set();
        for (const token of shared) {
          const count = counts.get(token);
          if (!count) break;
          for (let i = 0; i < count; i++) sorted.push(token);
          taken.add(token);
        }
        rest = rest.filter(token => !taken.has(token));
        if (taken.size < shared.size) break;
      }

      // The present token with the lowest rank comes first—the same choice scanning
      // the keys in order would make
      /** @type {string | undefined} */
      let best;
      let bestRank = Infinity;
      for (const token of rest) {
        const tokenRank = rank.get(token);
        if (tokenRank !== undefined && tokenRank < bestRank) {
          bestRank = tokenRank;
          best = token;
        }
      }
      if (best === undefined) break;

      /** @type {string[]} */
      const others = [];
      for (const token of rest) {
        (token === best ? sorted : others).push(token);
      }
      rest = others;
      sorter = sorter.child(best);
    }
    return sorted.concat(rest);
  }
}

const compareLocale = new Intl.Collator().compare;

class TokenChain {
  constructor() {
    // Identical token lists are kept once, with how often they occurred
    /** @type {Map<string, {tokens: string[], weight: number}>} */
    this.lists = new Map();
    /** @type {Map<string, {lists: Array<{tokens: string[], weight: number}>, count: number, processed: number}>} */
    this.map = new Map();
  }

  /**
   * @param {string[]} tokens
   * @param {number} [weight]
   */
  add(tokens, weight = 1) {
    if (!tokens.length) return;
    // Tokens hold no whitespace, so a space-joined key is unique
    const key = tokens.join(' ');
    const known = this.lists.get(key);
    const list = known ?? { tokens, weight: 0 };
    list.weight += weight;
    if (!known) this.lists.set(key, list);
    for (const token of tokens) {
      let entry = this.map.get(token);
      if (!entry) {
        entry = { lists: [], count: 0, processed: 0 };
        this.map.set(token, entry);
      }
      // Once, even if the list repeats the token
      if (!known && entry.lists[entry.lists.length - 1] !== list) entry.lists.push(list);
      entry.count += weight;
    }
  }

  /**
   * @param {Map<string, number>} [localeRanks]
   * @param {{left: number}} [budget]
   */
  createSorter(localeRanks, budget) {
    if (!budget) {
      budget = { left: 0 };
      for (const { count } of this.map.values()) budget.left += count * READS_PER_TOKEN;
    }
    const sorter = new Sorter(budget);

    // Rank all tokens in locale order once, so nested chains break ties on numbers;
    // tokens the collator deems equal share a rank and keep the stable sort’s order
    if (!localeRanks) {
      localeRanks = new Map();
      const tokens = Array.from(this.map.keys()).sort(compareLocale);
      let rank = 0;
      for (let i = 0; i < tokens.length; i++) {
        const token = /** @type {string} */ (tokens[i]);
        if (i && compareLocale(/** @type {string} */ (tokens[i - 1]), token) !== 0) {
          rank++;
        }
        localeRanks.set(token, rank);
      }
    }
    const ranks = localeRanks;

    // Sort tokens by usage frequency (descending), then alphabetically
    const entries = Array.from(this.map.entries()).sort((a, b) => {
      const countDiff = b[1].count - a[1].count;
      if (countDiff !== 0) return countDiff;
      return /** @type {number} */ (ranks.get(a[0])) - /** @type {number} */ (ranks.get(b[0]));
    });

    // Nesting a sorter for each of these would take quadratic time
    let sharedCount = 0;
    while (entries[sharedCount]?.[1].lists.length === this.lists.size) {
      sorter.shared.add(/** @type {[string, unknown]} */ (entries[sharedCount++])[0]);
    }

    for (const [token, data] of entries.slice(sharedCount)) {
      if (budget.left <= 0) break;
      if (data.processed < data.count) {
        const lists = data.lists;
        for (const { tokens, weight } of lists) {
          budget.left -= tokens.length;
          for (const t of tokens) {
            if (t !== token) {
              const tData = this.map.get(t);
              if (tData) {
                tData.processed += weight;
              }
            }
          }
        }

        sorter.rank.set(token, sorter.rank.size);
        sorter.sorterMap.set(token, () => {
          const chain = new TokenChain();
          for (const { tokens, weight } of lists) {
            budget.left -= tokens.length;
            const filtered = tokens.filter(t => t !== token && !sorter.shared.has(t));
            if (filtered.length > 0) {
              chain.add(filtered, weight);
            }
          }
          return chain.createSorter(ranks, budget);
        });
      }
    }

    return sorter;
  }
}

export default TokenChain;