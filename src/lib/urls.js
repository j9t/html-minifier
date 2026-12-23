/**
 * URL minification using Node’s WHATWG URL API
 *
 * Produces the shortest URL that works on any page of the site:
 * - Same origin: root-relative (`/path`)
 * - Cross-origin, same scheme: scheme-relative (`//host/path`)
 * - Relative to the page: as written
 * - Otherwise: normalized absolute URL
 */

const REJECTED_SCHEMES = new Set(['data:', 'javascript:', 'mailto:']);

const DIRECTORY_INDEXES = ['index.html', 'index.htm'];

// Paths that name a host without their own in front: those that start with `//`,
// or may once character references are decoded and custom fragments rendered
const RE_PATH_NEEDS_HOST = /^\/(?:\/|&|u([0-9a-f]{32})\d+u\1)/;

// HTTP(S) URLs without `//`, which browsers take as relative on pages of the same scheme;
// the parser ignores tabs and line breaks anywhere as well as leading control characters,
// and reads backslashes as slashes
const RE_SCHEME_WITHOUT_HOST = /^[^a-z/\\]*https?:(?![/\\]{2})/i;

// @@ Use `URL.parse` directly once Chrome and Firefox <126 and Safari <18 don’t matter anymore
/**
 * @param {string} url
 * @param {URL} [base]
 * @returns {URL | null} Null when the URL can’t be parsed
 */
function parseURL(url, base) {
  if (URL.parse) return URL.parse(url, base);
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

/**
 * Remove directory index from the end of a pathname.
 * @param {string} pathname
 * @returns {string}
 */
function removeDirectoryIndex(pathname) {
  for (const index of DIRECTORY_INDEXES) {
    if (pathname.endsWith('/' + index)) {
      return pathname.slice(0, pathname.length - index.length);
    }
  }
  return pathname;
}

/**
 * Create a URL minifier function for the given site context.
 * @param {string} site - The site’s URL (its origin is what URLs are shortened against)
 * @returns {(url: string) => string} Minifier function
 */
export function createUrlMinifier(site) {
  let baseUrl;
  try {
    baseUrl = site ? new URL(site) : null;
    if (baseUrl) {
      // URLs resolved against the site would inherit its login
      baseUrl.username = '';
      baseUrl.password = '';
    }
  } catch {
    baseUrl = null;
  }

  return function relate(url) {
    if (!url || !url.trim()) return url;

    // Preserve fragment-only and query-only URLs as shortest form
    const trimmed = url.trim();
    if (trimmed[0] === '#' || trimmed[0] === '?') return url;

    let targetUrl = parseURL(url);
    if (!targetUrl) {
      // Without the page’s URL, only what starts with a slash can be resolved
      if (baseUrl && trimmed[0] === '/') {
        targetUrl = parseURL(url, baseUrl);
      }
      if (!targetUrl) return url;
    }

    if (REJECTED_SCHEMES.has(targetUrl.protocol)) return url;

    if (RE_SCHEME_WITHOUT_HOST.test(trimmed.replace(/[\t\n\r]/g, ''))) return url;

    // Character references in the login or host may name another host once decoded
    if ((targetUrl.username + targetUrl.password + targetUrl.host).includes('&')) return url;

    // Setting a pathname parses it again, even an unchanged one
    const pathname = removeDirectoryIndex(targetUrl.pathname);
    if (pathname !== targetUrl.pathname) targetUrl.pathname = pathname;

    const suffix = targetUrl.search + targetUrl.hash;

    if (!baseUrl) {
      return targetUrl.href;
    }

    // Preserve userinfo—non-absolute URLs would drop username/password
    if (targetUrl.username || targetUrl.password) {
      return targetUrl.href;
    }

    const sameOrigin =
      targetUrl.protocol === baseUrl.protocol &&
      targetUrl.hostname === baseUrl.hostname &&
      targetUrl.port === baseUrl.port;

    if (sameOrigin) {
      if (!RE_PATH_NEEDS_HOST.test(targetUrl.pathname)) {
        return targetUrl.pathname + suffix;
      }
      // Already without a scheme, so there is nothing to shorten
      if (trimmed[0] === '/') return url;
    }

    return targetUrl.protocol === baseUrl.protocol
      ? '//' + targetUrl.host + targetUrl.pathname + suffix
      : targetUrl.href;
  };
}