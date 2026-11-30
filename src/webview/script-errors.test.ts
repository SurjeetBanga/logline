import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeFailure } from './script-errors';

const SCRIPT = 'https://file+.vscode-resource.vscode-cdn.net/Users/jane/.vscode/extensions/logline/media/viewer.js';

/** An error thrown at the given place, with a stack as Chromium writes it. */
function thrown(type: new (message: string) => Error, frames: string[]): Error {
  const error = new type('card declined for jane@example.com');
  error.stack = [`${error.name}: ${error.message}`, ...frames.map((frame) => `    at ${frame}`)].join('\n');
  return error;
}

test('a failure in the panel is reported by its type and where in viewer.js it was thrown, never its text', () => {
  const error = thrown(TypeError, [`Ve (${SCRIPT}?id=7:2:4518)`, `${SCRIPT}:1:90`]);
  const failure = describeFailure({ type: 'error', message: error.message, error, filename: SCRIPT, lineno: 2 });
  assert.deepEqual(failure, { kind: 'TypeError', rejected: false, line: 2, column: 4518 });
  assert.doesNotMatch(JSON.stringify(failure), /jane|declined|vscode-resource/);
});

test('a rejected promise is reported as one, at the nearest frame of the panel', () => {
  const error = thrown(RangeError, ['JSON.parse (<anonymous>)', `async Qe (${SCRIPT}:3:77)`]);
  assert.deepEqual(describeFailure({ type: 'unhandledrejection', reason: error }), {
    kind: 'RangeError',
    rejected: true,
    line: 3,
    column: 77,
  });
  // A rejection with a value that is not an error has no type or place.
  assert.deepEqual(describeFailure({ type: 'unhandledrejection', reason: 'jane@example.com' }), {
    kind: 'other',
    rejected: true,
  });
});

test('a failure in another script in the frame is reported without a place in viewer.js', () => {
  const error = thrown(ReferenceError, ['https://example.com/injected.js:1:5']);
  assert.deepEqual(
    describeFailure({ type: 'error', error, filename: 'https://example.com/injected.js', lineno: 1, colno: 5 }),
    { kind: 'ReferenceError', rejected: false },
  );
  // A script from another origin is hidden as "Script error." with no error and no place.
  assert.deepEqual(describeFailure({ type: 'error', message: 'Script error.', error: null, filename: '' }), {
    kind: 'other',
    rejected: false,
  });
});

test('without a stack, the error event’s own location in viewer.js is used, and only numbers in range', () => {
  assert.deepEqual(describeFailure({ type: 'error', error: null, filename: `${SCRIPT}?id=7`, lineno: 5, colno: 9 }), {
    kind: 'other',
    rejected: false,
    line: 5,
    column: 9,
  });
  assert.deepEqual(describeFailure({ type: 'error', error: null, filename: SCRIPT, lineno: -1, colno: 1e12 }), {
    kind: 'other',
    rejected: false,
  });
});

test('built-in types are named, and any other error is “other”', () => {
  const kind = (error: unknown) => describeFailure({ type: 'error', error })?.kind;
  assert.equal(kind(new SyntaxError('x')), 'SyntaxError');
  assert.equal(kind(new Error('x')), 'Error');
  assert.equal(kind(new DOMException('x', 'InvalidStateError')), 'DOMException');
  class PaymentError extends Error {
    override name = 'PaymentError for jane';
  }
  assert.equal(kind(new PaymentError('x')), 'other');
  assert.equal(kind({ name: 'TypeError' }), 'other');
});

test('a ResizeObserver loop notice is not a failure', () => {
  for (const message of [
    'ResizeObserver loop completed with undelivered notifications.',
    'ResizeObserver loop limit exceeded',
  ])
    assert.equal(describeFailure({ type: 'error', message, error: null }), undefined);
  // An error that only mentions it is still one.
  const error = new Error('ResizeObserver loop limit exceeded');
  assert.ok(describeFailure({ type: 'error', message: error.message, error }));
});
