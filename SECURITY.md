# Security Policy

## Supported Versions

Only the latest and therefore current version of HTML Minifier is supported. It’s advised to update older versions to the latest version.

## Reporting a Vulnerability

To report a vulnerability, please use [GitHub’s private security advisories](https://github.com/j9t/html-minifier/security/advisories/new) or email security@meiert.com directly. Do not report vulnerabilities via public issues.

Please include the version and options used, what processes the output (if anything but a browser—e.g., a template engine), a minimal input that shows the problem, and what an attacker needs to control. AI-assisted reports are welcome if you reproduced the problem with the latest version.

## What Counts as a Vulnerability

HTML Minifier may process pages with untrusted content. These are vulnerabilities:

* Markup that’s harmless before minification, but harmful after it (e.g., by running scripts)
* Escaped template syntax that minification turns into template code, where [“Untrusted Content”](README.md#untrusted-content) says that it stays escaped (as when `ignoreCustomFragments` covers it)
* Input that takes disproportionately long to process, or crashes the process
* Input that makes HTML Minifier run code, or access files it wasn’t told to

These are not:

* Markup that’s harmful before minification already, as HTML Minifier is no sanitizer
* Escaped template syntax that minification turns into template code in any other case, as HTML Minifier can’t know what processes its output
* Problems that require control over the options, which are trusted
* Parse errors, unless they can be exploited

If in doubt, report it privately.

## Disclosure

Confirmed vulnerabilities are fixed in a new release, and then published as a security advisory that credits the reporter, unless they prefer otherwise. Please keep details private until then.