import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shownSplunkAddress, splunkAddress, splunkInCompose } from './splunk';

test('an address is the API’s: on its own port, without the page it was copied from', () => {
  for (const [typed, url] of [
    ['', ''],
    ['acme.splunkcloud.com', 'https://acme.splunkcloud.com:8089'],
    [' https://acme.splunkcloud.com/en-US/app/search/search?q=x ', 'https://acme.splunkcloud.com:8089'],
    ['http://localhost', 'http://localhost:8089'],
    ['localhost:18089', 'https://localhost:18089'],
    ['https://proxy.acme.dev:443/splunk/', 'https://proxy.acme.dev:443/splunk'],
    ['https://me:pw@splunk.acme.dev', 'https://me:pw@splunk.acme.dev'],
    ['two words', 'two words'],
  ])
    assert.equal(splunkAddress(typed), url, typed);
  // A URL saved without its port is on 443, which the form has to say, or it would add 8089.
  assert.equal(shownSplunkAddress('https://proxy.acme.dev/splunk'), 'https://proxy.acme.dev:443/splunk');
  assert.equal(shownSplunkAddress('https://a.dev:8089'), 'https://a.dev:8089');
  assert.equal(shownSplunkAddress('x'), 'x');
});

test('a Compose file says which Splunk its containers log to', () => {
  const file = (options: string) =>
    `services:\n  web:\n    logging:\n      driver: "splunk"\n      options:\n${options}`;
  assert.deepEqual(
    splunkInCompose(
      file('        splunk-url: "https://http-inputs-acme.splunkcloud.com:443"\n        splunk-index: web\n'),
    ),
    { url: 'https://acme.splunkcloud.com:8089', indexes: 'web' },
  );
  assert.deepEqual(splunkInCompose(file('        splunk-url: ${SPLUNK_URL}\n        splunk-index: ${INDEX}\n')), {
    url: '',
    indexes: '',
  });
  assert.equal(splunkInCompose('services:\n  web:\n    logging:\n      driver: json-file\n'), undefined);
  assert.equal(splunkInCompose('# driver: splunk'), undefined);
});
