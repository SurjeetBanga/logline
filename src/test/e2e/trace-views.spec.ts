import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './vscode';

// Spans sent to the receiver in a real VS Code, seen as the Requests tab's service map and as a flame graph.

const NANOS = 1_000_000n;
const TRACE = '5b8aa5a2d2c872e8321cf37308d69df2';

interface SentSpan {
  id: string;
  parent?: string;
  name: string;
  /** Its start after the request began, and its duration, in milliseconds. */
  at: [start: number, duration: number];
  kind: number;
  attributes?: Record<string, string>;
  failed?: boolean;
}

const [SERVER, CLIENT] = [2, 3];
const SPANS: Record<string, SentSpan[]> = {
  web: [
    { id: '00000000000000a1', name: 'POST /checkout', at: [0, 180], kind: SERVER },
    { id: '00000000000000a2', parent: '00000000000000a1', name: 'POST', at: [10, 160], kind: CLIENT },
  ],
  orders: [
    { id: '00000000000000b1', parent: '00000000000000a2', name: 'POST /orders', at: [15, 150], kind: SERVER },
    {
      id: '00000000000000b2',
      parent: '00000000000000b1',
      name: 'INSERT orders',
      at: [20, 90],
      kind: CLIENT,
      attributes: { 'db.system.name': 'postgresql', 'db.namespace': 'shop' },
      failed: true,
    },
  ],
};

/** The spans as an exporter sends them, in OTLP's JSON. */
function exported(began: number) {
  const attributes = (values: Record<string, string>) =>
    Object.entries(values).map(([key, value]) => ({ key, value: { stringValue: value } }));
  const time = (ms: number) => String(BigInt(began + ms) * NANOS);
  return {
    resourceSpans: Object.entries(SPANS).map(([service, spans]) => ({
      resource: { attributes: attributes({ 'service.name': service }) },
      scopeSpans: [
        {
          scope: { name: 'e2e' },
          spans: spans.map(({ id, parent, name, at: [start, duration], kind, attributes: own = {}, failed }) => ({
            traceId: TRACE,
            spanId: id,
            parentSpanId: parent ?? '',
            name,
            kind,
            startTimeUnixNano: time(start),
            endTimeUnixNano: time(start + duration),
            attributes: attributes(own),
            status: failed ? { code: 2, message: 'duplicate key' } : {},
          })),
        },
      ],
    })),
  };
}

test('spans an app sends are drawn as a service map, and their trace as a flame graph', async ({ vscode }) => {
  const { logs } = vscode;
  await vscode.runCommand('Logline: Show Logs');
  await expect(logs.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible({ timeout: 30_000 });
  await logs.getByRole('tab', { name: 'Requests' }).click();
  await logs.getByRole('button', { name: 'Receive OpenTelemetry' }).first().click();

  const settings = JSON.parse(await readFile(join(vscode.workspace, '.vscode', 'settings.json'), 'utf8'));
  const send = () =>
    fetch(`http://127.0.0.1:${settings['logline.otlp.port']}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(exported(Date.now() - 1000)),
    }).then(
      ({ status }) => status,
      () => 'the receiver has not started',
    );
  await expect.poll(send, { timeout: 15_000 }).toBe(200);

  await logs.getByRole('button', { name: 'Service map' }).click();
  await expect(logs.getByRole('button', { name: /^web .*Service$/ })).toBeVisible({ timeout: 15_000 });
  const database = logs.getByRole('button', { name: /^shop 1 failed .*PostgreSQL$/ });
  await expect(database).toBeVisible();
  await database.click();
  const chosen = logs.getByRole('region', { name: 'Chosen part of the map' });
  await expect(chosen).toContainText('90 ms');
  await chosen.getByRole('button', { name: 'Open the failed one' }).click();

  await logs.getByRole('button', { name: 'Flame graph' }).click();
  const frames = logs.getByRole('tree').getByRole('treeitem');
  await expect(frames).toHaveCount(4);
  // The span the map led to is open here too, until another frame is chosen.
  await expect(logs.getByRole('treeitem', { name: /INSERT orders 90 ms, orders, .*failed/ })).toBeVisible();
  const span = logs.getByRole('region', { name: 'Chosen span' });
  await expect(span).toContainText('duplicate key');
  await logs.getByRole('treeitem', { name: /^POST \/orders 150 ms, orders/ }).click();
  await expect(span).toContainText('POST /orders');
  await expect(span).not.toContainText('duplicate key');
});
