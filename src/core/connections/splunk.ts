// What a Splunk connection reads: the address its API answers on, and the
// indexes a search covers.

/** The port Splunk's REST API answers on, beside the one of its web pages. */
export const SPLUNK_PORT = 8089;
export const MAX_SPLUNK_INDEXES = 20;

/** Whether text names an index, such as `web`, or several, such as `web*`. */
export function isSplunkIndex(value: string): boolean {
  return /^[A-Za-z0-9_*][\w*-]{0,79}$/.test(value);
}

/** The indexes typed one a line, or between commas or spaces. */
export function splunkIndexes(typed: string): string[] {
  return [...new Set(typed.split(/[\s,]+/).filter(Boolean))];
}

/**
 * The API's URL from what was typed, which may be a host alone or the address of a page in Splunk's web app:
 * on port 8089 unless one was typed.
 */
export function splunkAddress(typed: string): string {
  const text = typed.trim();
  if (!text) return '';
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    return text;
  }
  // `/en-US/app/search` is a page; any other path is a proxy's.
  const path = /^\/[a-z]{2}-[A-Z]{2}(?:\/|$)/.test(url.pathname) ? '' : url.pathname.replace(/\/+$/, '');
  const authority = /^[^/]+:\/\/([^/?#]*)/.exec(full)?.[1] ?? '';
  const typedPort = /:(\d+)$/.exec(authority)?.[1];
  // A user or password in it is left for the check that refuses one.
  if (url.username || url.password) return full;
  return `${url.protocol}//${url.hostname}:${typedPort ?? SPLUNK_PORT}${path}`;
}

/** An API's URL as the form shows it: with its port, which a saved https URL on 443 leaves out. */
export function shownSplunkAddress(url: string): string {
  try {
    const { protocol, port, hostname, pathname } = new URL(url);
    return port ? url : `${protocol}//${hostname}:${protocol === 'http:' ? 80 : 443}${pathname.replace(/\/+$/, '')}`;
  } catch {
    return url;
  }
}

/** What a Compose file says of the Splunk its containers log to. */
export function splunkInCompose(text: string): { url: string; indexes: string } | undefined {
  const option = (name: string) =>
    new RegExp(String.raw`^\s*(?:-\s*)?["']?${name}["']?\s*[:=]\s*["']?([^"'\s#]+)`, 'm').exec(text)?.[1] ?? '';
  if (!/^\s*driver:\s*["']?splunk["']?\s*(?:#.*)?$/m.test(text) && !option('splunk-url')) return undefined;
  let url = '';
  try {
    // Containers send logs to a collector, on a port, and in Splunk Cloud a host, of its own.
    const collector = new URL(option('splunk-url'));
    // A variable, such as ${SPLUNK_URL}, says nothing here.
    if (/^[\w.-]+$/.test(collector.hostname))
      url = `https://${collector.hostname.replace(/^http-inputs[-.](?=.+\.splunkcloud\.com$)/, '')}:${SPLUNK_PORT}`;
  } catch {
    // Left to fill in.
  }
  const index = option('splunk-index');
  return { url, indexes: isSplunkIndex(index) ? index : '' };
}
