import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import test from 'node:test';
import { fuzz } from '../../test/fuzz';
import { decodeLogsRequest, decodeMetricsRequest, decodeTraceRequest, ProtoError } from './otlp-proto';

const decoders = [decodeLogsRequest, decodeMetricsRequest, decodeTraceRequest];

function varint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return bytes;
}

/** Protobuf-shaped bytes: fields with the low field numbers OTLP uses, nested a few levels, so decoding goes deep. */
const message: fc.Arbitrary<number[]> = fc.letrec<{ message: number[]; field: number[] }>((tie) => ({
  message: fc.array(tie('field'), { maxLength: 4 }).map((fields) => fields.flat()),
  field: fc.oneof(
    { depthSize: 'small', maxDepth: 4 },
    fc
      .tuple(fc.integer({ min: 1, max: 16 }), fc.nat(2 ** 40))
      .map(([field, value]) => [...varint(field << 3), ...varint(value)]),
    fc
      .tuple(fc.integer({ min: 1, max: 16 }), fc.uint8Array({ minLength: 8, maxLength: 8 }))
      .map(([field, bytes]) => [...varint((field << 3) | 1), ...bytes]),
    fc
      .tuple(fc.integer({ min: 1, max: 16 }), fc.uint8Array({ minLength: 4, maxLength: 4 }))
      .map(([field, bytes]) => [...varint((field << 3) | 5), ...bytes]),
    fc
      .tuple(fc.integer({ min: 1, max: 16 }), fc.oneof(tie('message') as fc.Arbitrary<number[]>, fc.uint8Array()))
      .map(([field, body]) => [...varint((field << 3) | 2), ...varint(body.length), ...body]),
  ),
})).message;

/** Whether decoding returns, or fails with the documented error and no other. */
function decodesOrFails(decode: (bytes: Uint8Array) => unknown, bytes: Uint8Array): void {
  try {
    decode(bytes);
  } catch (error) {
    assert.ok(error instanceof ProtoError, `unexpected ${String(error)}`);
  }
}

test('OTLP protobuf: random bytes decode or fail with ProtoError', async () => {
  await fc.assert(
    fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
      for (const decode of decoders) decodesOrFails(decode, bytes);
    }),
    fuzz(1000),
  );
});

test('OTLP protobuf: nested messages, and truncations of them, decode or fail with ProtoError', async () => {
  await fc.assert(
    fc.property(message, fc.double({ min: 0, max: 1, noNaN: true }), (body, keep) => {
      const bytes = Uint8Array.from(body);
      for (const decode of decoders) {
        decodesOrFails(decode, bytes);
        decodesOrFails(decode, bytes.subarray(0, Math.floor(bytes.length * keep)));
        // The same body wrapped as the request's repeated resource field, which is where decoding goes deepest.
        decodesOrFails(decode, Uint8Array.from([0x0a, ...varint(bytes.length), ...bytes]));
      }
    }),
    fuzz(1500),
  );
});

test('OTLP protobuf: deeply nested messages fail with ProtoError instead of exhausting the stack', () => {
  let bytes: number[] = [];
  for (let depth = 0; depth < 5000; depth++) bytes = [0x0a, ...varint(bytes.length), ...bytes];
  for (const decode of decoders) decodesOrFails(decode, Uint8Array.from(bytes));
});
