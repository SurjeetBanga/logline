import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { fuzz } from '../test/fuzz';
import { decodeRequest, MalformedRequest, type OtlpSignal } from './otlp-decoder';

const signals: OtlpSignal[] = ['logs', 'traces', 'metrics'];

/** Whether the body decodes, or is refused with MalformedRequest and no other error. */
function decodesOrIsMalformed(signal: OtlpSignal, json: boolean, body: Uint8Array): void {
  try {
    decodeRequest(signal, json, body);
  } catch (error) {
    assert.ok(error instanceof MalformedRequest, `${signal} ${json ? 'json' : 'proto'}: unexpected ${String(error)}`);
  }
}

test('OTLP decoder: random bytes decode or are refused as MalformedRequest', async () => {
  await fc.assert(
    fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
      for (const signal of signals) {
        decodesOrIsMalformed(signal, false, bytes);
        decodesOrIsMalformed(signal, true, bytes);
      }
    }),
    fuzz(500),
  );
});

test('OTLP decoder: random JSON values decode or are refused as MalformedRequest', async () => {
  await fc.assert(
    fc.property(fc.json(), fc.jsonValue(), (text, value) => {
      for (const signal of signals) {
        decodesOrIsMalformed(signal, true, Buffer.from(text));
        decodesOrIsMalformed(
          signal,
          true,
          Buffer.from(JSON.stringify({ resourceLogs: value, resourceSpans: value, resourceMetrics: value })),
        );
        decodesOrIsMalformed(
          signal,
          true,
          Buffer.from(JSON.stringify({ resourceLogs: [value], resourceSpans: [value], resourceMetrics: [value] })),
        );
      }
    }),
    fuzz(500),
  );
});
