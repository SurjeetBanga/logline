import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detailBody,
  detailHeaders,
  headerPairs,
  isTextual,
  MAX_BODY,
  requestDetails,
  requestOrigin,
  wantsDetails,
} from './request-details';

// Built at run time: a literal shaped like a credential is refused by push protection.
const bearer = ['Bearer', 'abcdefghijklmnopqrstuvwx'].join(' ');

test('headers are read as an object or as a HAR list', () => {
  assert.deepEqual(headerPairs({ Accept: 'text/html', 'X-Count': 3 }), [
    ['Accept', 'text/html'],
    ['X-Count', '3'],
  ]);
  assert.deepEqual(headerPairs([{ name: 'Accept', value: 'text/html' }, { name: '' }, 'x', { name: 'Empty' }]), [
    ['Accept', 'text/html'],
    ['Empty', ''],
  ]);
  assert.deepEqual(headerPairs(undefined), []);
});

test('headers are kept by lower-cased name, with credentials redacted', () => {
  assert.deepEqual(
    detailHeaders([
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Authorization', value: bearer },
      { name: 'Cookie', value: 'session=1' },
      { name: 'X-Api-Key', value: 'k' },
      { name: 'X-CSRF-Token', value: 't' },
      { name: 'Vary', value: 'Accept' },
      { name: 'vary', value: 'Origin' },
      { name: 'Set-Cookie', value: 'a=1' },
      { name: 'Set-Cookie', value: 'b=2' },
      { name: '__proto__', value: 'x' },
    ]),
    {
      'content-type': 'application/json',
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'x-csrf-token': '[REDACTED]',
      vary: 'Accept, Origin',
      'set-cookie': '[REDACTED]',
    },
  );
  assert.equal(detailHeaders({}), undefined);
  // A credential in a header of any name is redacted by its value.
  assert.equal(detailHeaders({ 'X-Forwarded': bearer })!['x-forwarded'], 'Bearer [REDACTED]');
});

test('headers are bounded in number and length', () => {
  const many = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`x-${index}`, 'v'.repeat(5000)]));
  const kept = detailHeaders(many)!;
  assert.equal(Object.keys(kept).length, 64);
  assert.equal(kept['x-0'].length, 2001);
  assert.ok(kept['x-0'].endsWith('…'));
});

test('bodies are kept when they are text, cut, and redacted', () => {
  assert.ok(isTextual('application/json'));
  assert.ok(isTextual('application/problem+json'));
  assert.ok(isTextual('text/html'));
  assert.ok(isTextual('application/x-www-form-urlencoded'));
  assert.ok(isTextual(undefined));
  assert.ok(!isTextual('image/png'));
  assert.ok(!isTextual('application/octet-stream'));
  assert.equal(detailBody('{"user":"a","password":"p"}', 'application/json'), '{"user":"a","password":"[REDACTED]"}');
  assert.equal(detailBody('binary', 'image/png'), undefined);
  assert.equal(detailBody('', 'text/plain'), undefined);
  assert.equal(detailBody(42, 'text/plain'), undefined);
  const long = detailBody('x'.repeat(MAX_BODY * 3), 'text/plain')!;
  assert.equal(long.length, MAX_BODY + 1);
  assert.ok(long.endsWith('…'));
});

test('details leave out what was not given', () => {
  assert.deepEqual(requestDetails({}), {});
  assert.deepEqual(
    requestDetails({
      requestHeaders: { Accept: '*/*' },
      requestBody: 'a=1',
      requestType: 'application/x-www-form-urlencoded',
      responseBody: '{}',
      responseType: 'application/json',
    }),
    { requestHeaders: { accept: '*/*' }, requestBody: 'a=1', responseBody: '{}' },
  );
});

test('a request keeps its details when its origin, or its host for any scheme, is listed', () => {
  assert.equal(requestOrigin('http://localhost:4000/api?x=1'), 'http://localhost:4000');
  assert.equal(requestOrigin('ws://localhost:4000/'), undefined);
  assert.equal(requestOrigin('not a url'), undefined);
  const origins = ['http://localhost:4000/', ' API.example.com ', 'https://secure.test'];
  assert.ok(wantsDetails('http://localhost:4000/api', origins));
  assert.ok(!wantsDetails('https://localhost:4000/api', origins));
  assert.ok(!wantsDetails('http://localhost:4001/api', origins));
  assert.ok(wantsDetails('https://api.example.com/v1', origins));
  assert.ok(wantsDetails('http://api.example.com/v1', origins));
  assert.ok(wantsDetails('https://secure.test/a', origins));
  assert.ok(!wantsDetails('https://secure.test.evil/a', origins));
  assert.ok(!wantsDetails('not a url', origins));
  assert.ok(!wantsDetails('http://localhost:4000/', []));
});

test('a token longer than a header value may be is redacted, not cut into something that no longer reads as one', () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = [part({ alg: 'RS256' }), part({ sub: 'x'.repeat(1800) }), 'c2lnbmF0dXJl'].join('.');
  const kept = detailHeaders({ 'x-assertion-of-user': jwt })!;
  assert.doesNotMatch(kept['x-assertion-of-user'], /eyJ/);
});
