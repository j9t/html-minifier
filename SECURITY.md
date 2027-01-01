# Security Policy

## Supported Versions

Only the latest and therefore current version of HTML Minifier is supported. It’s advised to update older versions to the latest version.

## Reporting a Vulnerability

To report a vulnerability, please [file a private security advisory](https://github.com/j9t/html-minifier/security/advisories/new) or email security@meiert.com. Do not report vulnerabilities via public issues.

Please include the version and options used, what processes the output (if anything but a browser—e.g., a template engine), a minimal input that shows the problem, and what an attacker needs to control. AI-assisted reports are welcome if you reproduced the problem with the latest version.

Before you report a problem, please check the [published advisories](https://github.com/j9t/html-minifier/security/advisories) and the [changelog](CHANGELOG.md) for it. Report problems with different causes separately, and variants with the same cause together. A failing test (or a proposed fix) helps to handle a report faster.

## What Counts as a Vulnerability

HTML Minifier may process pages with untrusted content, as long as that content was escaped or sanitized (with a maintained HTML sanitizer in its default configuration) before it got into the page. These are vulnerabilities:

* Escaped or sanitized content that’s harmless before minification, but harmful after it (e.g., by running scripts)
* Input that makes HTML Minifier run code, or access files it wasn’t told to
* Escaped template syntax that minification turns into template code, where [“Untrusted Content”](README.md#untrusted-content) says that it stays escaped (as when `ignoreCustomFragments` covers it)
* Input that affects the output of other documents (e.g., through caches), regardless of whether it was sanitized
* Input that takes disproportionately long to process (several seconds for 100 KB or less), or crashes the process, regardless of whether it was sanitized

These are not:

* Markup that’s harmful before minification already, as HTML Minifier is no sanitizer
* Escaped template syntax that minification turns into template code in any other case, as HTML Minifier can’t know what processes its output
* Problems that require control over the options, which are trusted
* Parse errors, unless they can be exploited
* Problems in dependencies that HTML Minifier can’t reasonably prevent—please report these to the respective project (once they’re fixed there, HTML Minifier will require the fixed version)

If in doubt, report it privately. What turns out to be a bug is fixed as one, in a regular release and without an advisory.

## Disclosure

Confirmed vulnerabilities are fixed in a new release, and then published as a security advisory that credits the reporter, unless they prefer otherwise. Please keep details private until then, or for 90 days after your report if there’s no response.

Reports with the same cause are usually published as one advisory, crediting everyone who reported it before the respective fix. CVE IDs are only requested for serious vulnerabilities (e.g., those that affect sanitized content with default options or a preset). There is no bug bounty.