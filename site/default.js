import Alpine from 'alpinejs';
import HTMLMinifier, { countTokens, getPreset } from '../src/htmlminifier.js';
import { defaultOptions } from './lib/option-defaults.js';
import { example } from './lib/example.js';
import { changedOptionIds, matchesFilter, optionFilterText } from './lib/filter.js';
import { getOptions } from './lib/options.js';
import { annotateInvisibles } from './lib/invisibles.js';
import { describeResult, describeTokens, formatNumber, prefersTokens, rememberTokens } from './lib/stats.js';
import { decodeState, encodeState } from './lib/state.js';
import pkg from '../package.json' with { type: 'json' };

const optionFilterTexts = new Map(defaultOptions.map(option => [option.id, optionFilterText(option)]));

const sillyClone = (o) => JSON.parse(JSON.stringify(o));

// URL state management
const MAX_URL_LENGTH = 2000; // Conservative limit for URL hash

const loadStateFromUrl = () => {
  const hash = window.location.hash.slice(1);
  if (!hash) return null;

  return decodeState(hash);
};

// Where a selection in a marked view starts and ends in its text, which is the text it marks
const selectionIn = (view) => {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !view.contains(selection.anchorNode) || !view.contains(selection.focusNode)) return null;

  const offsetOf = (node, offset) => {
    const range = document.createRange();
    range.selectNodeContents(view);
    range.setEnd(node, offset);
    return range.toString().length;
  };

  const anchor = offsetOf(selection.anchorNode, selection.anchorOffset);
  const focus = offsetOf(selection.focusNode, selection.focusOffset);
  return [Math.min(anchor, focus), Math.max(anchor, focus), anchor > focus ? 'backward' : 'forward'];
};

const updateUrlWithState = (input, options, showInvisibles) => {
  const encoded = encodeState({ input, options, defaultOptions, showInvisibles });
  const url = `${window.location.origin}${window.location.pathname}#${encoded}`;

  return {
    url,
    length: url.length,
    success: url.length <= MAX_URL_LENGTH
  };
};

// Valid HTML rules out `:attr` and `@event`, so those live in `x-bind` objects, under full
// names because Alpine maps its shorthands to the default prefix before `prefix()` runs
const minifierData = () => ({
  options: sillyClone(defaultOptions),
  optionFilter: '',
  // Counts the options a preset or selection changed while the filter hid them
  presetNote: '',
  input: '',
  output: '',
  showInvisibles: false,
  editingInput: false,
  _pointerOnInputView: false,
  copied: '',
  tokenDetails: false,
  // The vocabulary loads only once token counts are asked for, now or in an earlier visit,
  // then with the next result: '', 'loading', 'ready', or 'failed'
  tokensState: prefersTokens() ? 'loading' : '',
  // The input of the result shown, which editing the input leaves in place
  _resultInput: '',
  // What clearing removed, until undone or until there is new input
  _clearedState: null,
  stats: {
    result: '',
    text: '',
    tokens: ''
  },
  share: '',
  _shareTimeout: null,
  _copiedTimeout: null,
  _optionsTimeout: null,
  // Set by the first run, so that changing options only updates a result someone asked for
  _minified: false,
  // Advanced by each run and by clearing, which voids its result, so that a run
  // or clipboard write that finishes late changes nothing
  _run: 0,

  bindClear: {
    'data-x-on:click'() {
      this.clear();
    }
  },

  bindCopy: {
    'data-x-on:click'() {
      this.copyOutput();
    }
  },

  bindUndoClear: {
    'data-x-on:click'() {
      this.undoClear();
    }
  },

  bindExample: {
    'data-x-on:click'() {
      this.loadExample();
    }
  },

  bindInput: {
    'data-x-on:blur'() {
      this.showInputView();
    },
    'data-x-on:focus'() {
      this.editingInput = true;
    }
  },

  bindInputView: {
    'data-x-on:blur'() {
      this._pointerOnInputView = false;
    },
    'data-x-on:click'(event) {
      this.editInput(event);
    },
    'data-x-on:focus'() {
      if (!this._pointerOnInputView) this.editInput();
    },
    'data-x-on:pointerdown'() {
      this._pointerOnInputView = true;
    }
  },

  bindMinify: {
    'data-x-on:click'() {
      this.minify();
    }
  },

  // Some browsers clear a search field (on Escape or with its clear button)
  // without an `input` event, which the model would miss
  bindOptionFilter: {
    'data-x-on:keydown.escape'() {
      this.optionFilter = '';
    },
    'data-x-on:search'(event) {
      this.optionFilter = event.target.value;
    }
  },

  bindOptionInput: {
    'data-x-bind:disabled'() {
      return this.option.disabled === true;
    },
    'data-x-bind:id'() {
      return this.option.id;
    },
    'data-x-bind:type'() {
      return this.option.type;
    }
  },

  bindOptionLabel: {
    'data-x-bind:class'() {
      return this.option.unsafe ? 'unsafe' : '';
    },
    'data-x-bind:for'() {
      return this.option.id;
    }
  },

  bindOutputView: {
    'data-x-on:copy'(event) {
      this.copyFromView(event, this.output);
    }
  },

  // Each link names its preset (or selection) in `data-preset`
  bindPreset: {
    'data-x-on:click.prevent'(event) {
      const { preset } = event.currentTarget.dataset;
      const before = this.options;
      if (preset === 'all' || preset === 'none') this.selectAllOptions(preset === 'all');
      else if (preset === 'reset') this.resetOptions();
      else this.applyPreset(preset);
      const hidden = changedOptionIds(before, this.options)
        .filter(id => !matchesFilter(optionFilterTexts.get(id), this.optionFilter)).length;
      this.presetNote = hidden ? `Also changed ${hidden} hidden option${hidden === 1 ? '' : 's'}` : '';
    }
  },

  bindShare: {
    'data-x-on:click'() {
      this.shareUrl();
    }
  },

  // The result and its token savings toggle through `hidden`, as `x-show` applies a frame after
  // text changes, which would show (and announce) parts out of step
  bindStats: {
    'data-x-bind:class'() {
      return this.stats.result;
    },
    'data-x-bind:hidden'() {
      return Boolean(this.share || !this.stats.text);
    }
  },

  bindTokenSavings: {
    'data-x-bind:hidden'() {
      return Boolean(this.share || this.stats.result !== 'success');
    }
  },

  bindTokenExplanation: {
    'data-x-bind:hidden'() {
      return !this.stats.tokens || !this.tokenDetails;
    }
  },

  bindCountTokens: {
    'data-x-bind:hidden'() {
      return Boolean(this.stats.tokens);
    },
    'data-x-text'() {
      return { loading: 'calculating…', failed: 'retry' }[this.tokensState] ?? 'calculate';
    },
    // As with `bindTokenDetails`, a modified click opens the README; focus then moves on to the
    // link that replaces this one
    async 'data-x-on:click'(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (this.tokensState === 'loading') return;
      const link = event.currentTarget;
      await this.addTokenCounts(this._run, this._resultInput, this.output);
      this.$nextTick(() => {
        if (this.stats.tokens && [link, document.body].includes(document.activeElement)) this.$refs.tokenDetails.focus();
      });
    }
  },

  bindTokenDetails: {
    'data-x-bind:hidden'() {
      return !this.stats.tokens;
    },
    'data-x-bind:aria-expanded'() {
      return String(this.tokenDetails);
    },
    // A plain click toggles in place; a modified one opens the README as a link would
    'data-x-on:click'(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      this.tokenDetails = !this.tokenDetails;
    }
  },

  // Input and output with every invisible character marked, for the “Show invisibles” view
  get annotatedInput() {
    return annotateInvisibles(this.input);
  },

  get annotatedOutput() {
    return annotateInvisibles(this.output);
  },

  // The marked input stands in for the textarea except while it is edited or empty
  get inputMarked() {
    return this.showInvisibles && !this.editingInput && this.input !== '';
  },

  // Empty without a filter, so that only a filtered list is announced
  get optionFilterStatus() {
    if (!this.optionFilter.trim()) return '';
    const count = this.options.filter(option => this.showsOption(option)).length;
    return count ? `${count} of ${this.options.length} options` : 'No options match';
  },

  showsOption(option) {
    return matchesFilter(optionFilterTexts.get(option.id), this.optionFilter);
  },

  // Swap the marked input for the textarea, keeping size, scroll position, and a clicked caret
  editInput(event) {
    const { input: textarea, inputView: view } = this.$refs;
    const selection = event?.type === 'click' ? selectionIn(view) : null;
    const { scrollTop } = view;

    textarea.style.height = view.style.height;
    this.editingInput = true;

    this.$nextTick(() => {
      textarea.focus();
      if (selection) textarea.setSelectionRange(...selection);
      textarea.scrollTop = scrollTop;
    });
  },

  showInputView() {
    const { input: textarea, inputView: view } = this.$refs;
    const { scrollTop } = textarea;

    view.style.height = textarea.style.height;
    this.editingInput = false;

    this.$nextTick(() => {
      view.scrollTop = scrollTop;
    });
  },

  init() {
    // Load state from URL on page load
    const state = loadStateFromUrl();
    if (state) {
      this.input = state.i || '';

      // Apply saved options
      if (state.o) {
        this.options = this.options.map((option) => {
          if (option.id in state.o) {
            return {
              ...option,
              checked: option.type === 'checkbox' ? state.o[option.id] : option.checked,
              value: option.type !== 'checkbox' ? state.o[option.id] : option.value
            };
          }
          return option;
        });
      }

      this.showInvisibles = Boolean(state.s);

      if (this.input) {
        this.minify();
      }
    }

    this.$watch('options', () => this.scheduleMinify());
    this.$watch('input', (input) => { if (input) this._clearedState = null; });
    this.$watch('optionFilter', () => { this.presetNote = ''; });
  },

  // Debounced, as text options change with each keystroke
  scheduleMinify() {
    clearTimeout(this._optionsTimeout);
    this._optionsTimeout = null;
    // A cleared result is redone with the new options if clearing is undone
    if (!this.input && this._clearedState?._minified && this._clearedState.input) this._clearedState.pending = true;
    if (!this.input || !this._minified) return;
    this._optionsTimeout = setTimeout(() => this.minify(), 300);
  },

  async minify() {
    clearTimeout(this._optionsTimeout);
    this._optionsTimeout = null;
    this._minified = true;
    this.stats = {
      result: '',
      text: '',
      tokens: ''
    };
    this.share = '';

    const options = getOptions(this.options);
    const run = ++this._run;

    try {
      const { input } = this;
      const data = await HTMLMinifier.minify(input, options);
      if (run !== this._run) return;
      // Counted before the result shows, so that a screen reader announces it once
      const tokens = this.tokensState === 'ready' ? await this.countTokens(input, data) : undefined;
      if (run !== this._run) return;

      this.output = data;
      this._resultInput = input;
      this.stats.result = 'success';
      this.showStats(input, data, tokens);
      if (this.tokensState === 'loading') this.addTokenCounts(run, input, data);
    } catch (err) {
      if (run !== this._run) return;
      this.output = '';
      this.stats.result = 'failure';

      let errorText = err + '';

      // Check if error is a parse error and input contains template syntax
      if (errorText.includes('Parse error')) {
        const templatePatterns = [
          { regex: /\{%[\s\S]*?%\}/, name: 'Jinja/Django/Wagtail', pattern: '\\{%[\\s\\S]{0,1000}?%\\}' },
          { regex: /\{\{[\s\S]*?\}\}/, name: 'Handlebars/Vue/Angular/Mustache', pattern: '\\{\\{[\\s\\S]{0,1000}?\\}\\}' },
          { regex: /<\?php[\s\S]*?\?>/, name: 'PHP', pattern: '<\\?php[\\s\\S]{0,5000}?\\?>' },
          { regex: /<%[\s\S]*?%>/, name: 'JSP/ASP', pattern: '<%[\\s\\S]{0,1000}?%>' }
        ];

        const detectedTemplates = templatePatterns.filter(t => t.regex.test(this.input));

        if (detectedTemplates.length > 0) {
          const suggestions = detectedTemplates.map(t => t.pattern).join(' ');
          errorText += `\n\n💡 Tip: Detected ${detectedTemplates.map(t => t.name).join('/')} template syntax. Add this to the “Ignore custom fragments” field:\n${suggestions}`;
        }
      }

      this.stats.text = errorText;
      console.error(err);
    }
  },

  showStats(input, output, tokens) {
    this.stats.text = describeResult(input, output, tokens);
    this.stats.tokens = tokens ? describeTokens(tokens) : '';
  },

  // Without counts where the vocabulary fails to load, as offline
  async countTokens(input, output) {
    try {
      const [tokensInput, tokensOutput] = await Promise.all([countTokens(input), countTokens(output)]);
      return { input: tokensInput, output: tokensOutput };
    } catch (err) {
      console.error(err);
    }
  },

  // Adds token savings to a result shown, loading the vocabulary if needed
  async addTokenCounts(run, input, output) {
    this.tokensState = 'loading';
    const tokens = await this.countTokens(input, output);
    this.tokensState = tokens ? 'ready' : 'failed';
    if (tokens) rememberTokens();
    if (tokens && run === this._run) this.showStats(input, output, tokens);
  },

  async shareUrl() {
    // Clear any existing timeout to prevent race conditions
    if (this._shareTimeout) {
      clearTimeout(this._shareTimeout);
      this._shareTimeout = null;
    }

    this.share = '';

    const run = this._run;
    const result = updateUrlWithState(this.input, this.options, this.showInvisibles);

    if (result.success) {
      // Update URL in browser
      window.history.pushState(null, '', result.url);

      // Copy to clipboard
      if (!navigator.clipboard || !navigator.clipboard.writeText) {
        this.share = `✓ URL updated (${formatNumber(result.length)} characters)—clipboard not supported, copy from address bar`;
      } else {
        try {
          await navigator.clipboard.writeText(result.url);
          if (run !== this._run) return;
          this.share = `✓ URL copied to clipboard (${formatNumber(result.length)} characters)`;
        } catch {
          if (run !== this._run) return;
          this.share = `✓ URL updated (${formatNumber(result.length)} characters)—copy from address bar`;
        }
      }

      // Clear message after 5 seconds
      this._shareTimeout = setTimeout(() => {
        this.share = '';
        this._shareTimeout = null;
      }, 5000);
    } else {
      // Try without input (options only)
      const optionsOnly = updateUrlWithState('', this.options, this.showInvisibles);

      if (optionsOnly.success) {
        window.history.pushState(null, '', optionsOnly.url);

        // Copy to clipboard
        if (!navigator.clipboard || !navigator.clipboard.writeText) {
          this.share = `⚠ Code too large for URL (${formatNumber(result.length)} chars), sharing options only—clipboard not supported, copy from address bar`;
        } else {
          try {
            await navigator.clipboard.writeText(optionsOnly.url);
            if (run !== this._run) return;
            this.share = `⚠ Code too large for URL (${formatNumber(result.length)} chars), sharing options only—URL copied to clipboard`;
          } catch {
            if (run !== this._run) return;
            this.share = `⚠ Code too large for URL (${formatNumber(result.length)} chars), sharing options only—copy from address bar`;
          }
        }
      } else {
        this.share = `✗ Content too large to share via URL (${formatNumber(optionsOnly.length)} characters, max ${formatNumber(MAX_URL_LENGTH)})`;
      }

      // Clear message after 8 seconds
      this._shareTimeout = setTimeout(() => {
        this.share = '';
        this._shareTimeout = null;
      }, 8000);
    }
  },

  // Copy a selection in a marked view as the text it marks, which browsers would alter
  copyFromView(event, text) {
    const selection = selectionIn(event.currentTarget);
    if (!selection) return;

    event.preventDefault();
    event.clipboardData.setData('text/plain', text.slice(selection[0], selection[1]));
  },

  // Copy the minified markup itself, which the “Show invisibles” view marks up to show
  async copyOutput() {
    if (!this.output) return;

    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      this.flashCopied('⚠ Clipboard not supported, copy from the output pane');
      return;
    }

    const run = this._run;
    try {
      await navigator.clipboard.writeText(this.output);
      if (run !== this._run) return;
      this.flashCopied('✓ Minified markup copied to clipboard');
    } catch {
      if (run !== this._run) return;
      this.flashCopied('⚠ Could not copy, copy from the output pane');
    }
  },

  // Show a message beside the Copy button, and take it back after a while
  flashCopied(message, ms = 5000) {
    if (this._copiedTimeout) {
      clearTimeout(this._copiedTimeout);
    }

    this.copied = message;
    this._copiedTimeout = setTimeout(() => {
      this.copied = '';
      this._copiedTimeout = null;
    }, ms);
  },

  selectAllOptions(yes = true) {
    this.options = this.options.map((option) => {
      if (option.type !== 'checkbox' || option.disabled) {
        return option;
      }

      return {
        ...option,
        checked: Boolean(yes)
      };
    });
  },

  applyPreset(presetName) {
    const preset = getPreset(presetName);
    if (!preset) {
      console.error(`Unknown preset: ${presetName}`);
      return;
    }

    // Apply preset to options
    this.options = this.options.map((option) => {
      if (option.type === 'checkbox' && option.id in preset) {
        return {
          ...option,
          checked: option.disabled ? false : preset[option.id]
        };
      } else if (option.type !== 'checkbox' && option.id in preset) {
        return {
          ...option,
          value: preset[option.id]
        };
      }
      // For options not in preset, uncheck checkboxes and reset other inputs
      if (option.type === 'checkbox') {
        return {
          ...option,
          checked: false
        };
      } else {
        const defaultOption = defaultOptions.find(d => d.id === option.id);
        return {
          ...option,
          value: defaultOption?.value || ''
        };
      }
    });

    this.share = '';
    if (this._shareTimeout) {
      clearTimeout(this._shareTimeout);
      this._shareTimeout = null;
    }
  },

  // Fill in the example and minify it, focusing the input in place of the button, which hides
  loadExample() {
    // Keeps the textarea, which can take focus, in place of the marked view
    this.editingInput = true;
    this.input = example;
    this.minify();
    this.$nextTick(() => this.$refs.input.focus());
  },

  // Empty input and output, and the URL that would bring them back, but keep the options
  clear() {
    this._run++;
    clearTimeout(this._shareTimeout);
    clearTimeout(this._copiedTimeout);
    clearTimeout(this._optionsTimeout);
    this._clearedState = {
      _minified: this._minified,
      hash: window.location.hash,
      input: this.input,
      output: this.output,
      // A run under way, or one waiting on changed options
      pending: Boolean(this._optionsTimeout) || (this._minified && !this.stats.result),
      stats: { ...this.stats },
      tokenDetails: this.tokenDetails,
      _resultInput: this._resultInput
    };
    Object.assign(this, { _minified: false, _optionsTimeout: null, copied: '', editingInput: false, input: '', output: '', share: '', stats: { result: '', text: '', tokens: '' }, tokenDetails: false, _resultInput: '' });
    if (window.location.hash) window.history.pushState(null, '', window.location.pathname);
    this.$nextTick(() => this.$refs.input.focus());
  },

  // Bring back what clearing removed, focusing the input in place of the button, which hides
  undoClear() {
    const { hash, pending, ...state } = this._clearedState;
    this._run++;
    this.editingInput = true;
    Object.assign(this, state, { _clearedState: null });
    if (pending && this.input) this.minify();
    if (hash !== window.location.hash) window.history.pushState(null, '', hash || window.location.pathname);
    this.$nextTick(() => this.$refs.input.focus());
  },

  resetOptions() {
    // Reset each option to its default value (similar to `applyPreset`)
    this.options = this.options.map((option) => {
      const defaultOption = defaultOptions.find(d => d.id === option.id);
      if (!defaultOption) return option;

      if (option.type === 'checkbox') {
        return {
          ...option,
          checked: Boolean(defaultOption.checked)
        };
      } else {
        return {
          ...option,
          value: defaultOption.value || ''
        };
      }
    });

    this.share = '';
    // Clear any pending share message timeout
    if (this._shareTimeout) {
      clearTimeout(this._shareTimeout);
      this._shareTimeout = null;
    }
    // Clear URL hash
    window.history.pushState(null, '', window.location.pathname);
  }
});

Alpine.prefix('data-x-');
Alpine.data('minifier', minifierData);
Alpine.start();

document.getElementById('minifier-version').innerText = `v${pkg.version}`;