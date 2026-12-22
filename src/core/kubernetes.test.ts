import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kubeFollowCommand,
  listPodsArgs,
  logStreams,
  parseNamespaces,
  parsePods,
  sharedSelectors,
  type Pod,
} from './kubernetes';

// The shape of `kubectl get pods --output=json`, cut to the fields that matter.
function item(name: string, labels: Record<string, unknown>, extra: Record<string, any> = {}) {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, namespace: 'shop', labels, ...extra.metadata },
    spec: { containers: [{ name: 'api', image: 'shop/api:1' }], ...extra.spec },
    status: {
      phase: 'Running',
      containerStatuses: [{ name: 'api', ready: true, restartCount: 0, state: { running: {} } }],
      ...extra.status,
    },
  };
}
const output = (...items: unknown[]) => JSON.stringify({ apiVersion: 'v1', kind: 'List', items });

const api = { app: 'api', 'pod-template-hash': '7d9f8', tier: 'backend' };
const FIXTURE = output(
  item('api-7d9f8-bbbbb', api, {
    status: {
      containerStatuses: [
        { name: 'api', ready: false, restartCount: 7, state: { waiting: { reason: 'CrashLoopBackOff' } } },
      ],
    },
  }),
  item('api-7d9f8-aaaaa', api),
  item(
    'worker-0',
    { app: 'worker', tier: 'backend', 'statefulset.kubernetes.io/pod-name': 'worker-0', bad: 'has space' },
    {
      spec: { containers: [{ name: 'worker' }, { name: 'proxy' }], initContainers: [{ name: 'migrate' }] },
      status: {
        initContainerStatuses: [{ state: { terminated: { reason: 'Completed' } } }],
        containerStatuses: [
          { ready: true, restartCount: 1 },
          { ready: true, restartCount: 2 },
        ],
      },
    },
  ),
  item('old', {}, { metadata: { deletionTimestamp: '2026-12-21T10:00:00Z' } }),
  item(
    'job-x',
    {},
    { status: { phase: 'Succeeded', containerStatuses: [{ state: { terminated: { reason: 'Completed' } } }] } },
  ),
  item('--all', {}),
);

test('pods are read with their status, restarts, containers, and usable labels', () => {
  const pods = parsePods(FIXTURE)!;
  assert.deepEqual(
    pods.map((pod) => [pod.name, pod.status, pod.restarts, pod.ready, pod.streams]),
    [
      ['api-7d9f8-aaaaa', 'Running', 0, 1, 1],
      ['api-7d9f8-bbbbb', 'CrashLoopBackOff', 7, 0, 1],
      ['job-x', 'Succeeded', 0, 0, 1],
      ['old', 'Terminating', 0, 1, 1],
      ['worker-0', 'Running', 3, 2, 3],
    ],
  );
  assert.ok(!('bad' in pods.at(-1)!.labels));
  assert.equal(parsePods('not json'), undefined);
  assert.equal(parsePods('{"kind":"Status"}'), undefined);
  assert.deepEqual(parsePods(output(null, {})), []);
});

test('namespaces are read, and only names Kubernetes allows are kept', () => {
  const namespaces = output(
    { metadata: { name: 'shop' } },
    { metadata: { name: 'default' } },
    { metadata: { name: '-x' } },
  );
  assert.deepEqual(parseNamespaces(namespaces), ['default', 'shop']);
  assert.equal(parseNamespaces('error'), undefined);
});

test('labels shared by several pods are offered once for each set of pods, never a rollout hash', () => {
  assert.deepEqual(
    sharedSelectors(parsePods(FIXTURE)!).map((found) => [found.selector, found.pods.length]),
    [
      ['app=api', 2],
      ['tier=backend', 3],
    ],
  );
});

test('a pod and a selector are followed with a prefix, times, and room for their logs', () => {
  const pods = parsePods(FIXTURE)!;
  const pod = kubeFollowCommand('kind-dev', 'default', { pod: pods[0] })!;
  assert.deepEqual(pod.args, [
    'logs',
    '--context=kind-dev',
    '--namespace=default',
    '--follow',
    '--prefix',
    '--all-containers',
    '--timestamps',
    '--tail=200',
    '--max-log-requests=10',
    'pod/api-7d9f8-aaaaa',
  ]);
  assert.equal(pod.label, 'api-7d9f8-aaaaa');
  assert.deepEqual(pod.containerSource({ service: 'api' }), { serverId: pod.id, server: pod.label });

  const [selector] = sharedSelectors(pods);
  const shared = kubeFollowCommand('arn:aws:eks:x::1:cluster/a', 'shop', { selector })!;
  assert.deepEqual(shared.args.slice(-3), ['--max-log-requests=10', '--selector=app=api', '--ignore-errors']);
  assert.equal(shared.label, 'app=api (shop)');
  assert.equal(shared.id, 'k8s:arn:aws:eks:x:1:cluster/a/shop/selector/app=api');
  const line = shared.split('[pod/api-7d9f8-aaaaa/api] 2026-12-21T10:00:00.5Z {"level":"warn"}')!;
  assert.deepEqual(line.tag, {
    service: 'api',
    container: 'pod/api-7d9f8-aaaaa/api',
    pod: 'api-7d9f8-aaaaa',
    time: Date.parse('2026-12-21T10:00:00.500Z'),
  });
  assert.equal(line.payload, '{"level":"warn"}');

  // Several containers are each a source under the pod's.
  const worker = kubeFollowCommand('dev', 'shop', { pod: pods.at(-1)! })!;
  assert.deepEqual(worker.containerSource({ service: 'proxy' }), {
    serverId: `${worker.id}::proxy`,
    server: 'worker-0 (shop) · proxy',
  });
});

test('names that are not Kubernetes names, and too many logs, are not followed', () => {
  const pod = parsePods(FIXTURE)![0];
  assert.equal(kubeFollowCommand('dev', '--all', { pod }), undefined);
  assert.equal(kubeFollowCommand('a\nb', 'shop', { pod }), undefined);
  assert.equal(kubeFollowCommand('dev', 'shop', { pod: { ...pod, name: '-f' } }), undefined);
  for (const selector of ['-l=x', 'app', 'app=a=b', 'app=a b', '-x/app=a', 'app=-a'])
    assert.equal(kubeFollowCommand('dev', 'shop', { selector: { selector, pods: [pod, pod] } }), undefined, selector);
  const many: Pod[] = Array.from({ length: 101 }, () => pod);
  const target = { selector: { selector: 'app=api', pods: many } };
  assert.equal(logStreams(target), 101);
  assert.equal(kubeFollowCommand('dev', 'shop', target), undefined);
  assert.ok(
    kubeFollowCommand('dev', 'shop', { selector: { selector: 'app=api', pods: many.slice(1) } })!.args.includes(
      '--max-log-requests=200',
    ),
  );
  // A context that starts with a dash stays the value of its option.
  assert.equal(listPodsArgs('--help', 'shop')[0], '--context=--help');
});
