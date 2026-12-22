/** Following Kubernetes pods, one by one or by a label they share: the commands, and what they print. */

import { splitContainerPrefix } from './container-prefix';
import type { FollowCommand } from './docker';

export interface Pod {
  name: string;
  /** As `kubectl get pods` words it, such as `Running` or `CrashLoopBackOff`. */
  status: string;
  restarts: number;
  ready: number;
  /** The names of its containers, without init containers. */
  containers: string[];
  /** How many logs following it opens: init containers too. */
  streams: number;
  labels: Record<string, string>;
}

/** A label and value that several pods have, as `kubectl logs --selector` takes it. */
export interface PodSelector {
  selector: string;
  pods: Pod[];
}

export type KubeTarget = { pod: Pod } | { selector: PodSelector };

/** The most container logs one `kubectl logs` follows at once. */
export const MAX_LOG_STREAMS = 100;
const MAX_PODS = 2000;
const MAX_SELECTORS = 50;

// Kubernetes' own rules for names and labels. None can begin with `-`.
const NAMESPACE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const POD = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const LABEL_NAME = /^[A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?$/;

export const isNamespace = (value: string): boolean => NAMESPACE.test(value);
/** A context's name is free text from a kubeconfig; it is only ever passed as `--context=<name>`. */
export const isContext = (value: string): boolean => /^[^\x00-\x1f\x7f]{1,253}$/.test(value);

function isLabel(key: string, value: string): boolean {
  const slash = key.indexOf('/');
  const prefix = slash < 0 ? undefined : key.slice(0, slash);
  return (
    (prefix === undefined || (prefix.length <= 253 && POD.test(prefix))) &&
    LABEL_NAME.test(key.slice(slash + 1)) &&
    LABEL_NAME.test(value)
  );
}

export const CURRENT_CONTEXT_ARGS = ['config', 'current-context'];

const scope = (context: string) => [`--context=${context}`, '--request-timeout=10s'];

export const namespaceArgs = (context: string): string[] => [
  ...scope(context),
  'config',
  'view',
  '--minify',
  '--output=jsonpath={..namespace}',
];
export const listNamespacesArgs = (context: string): string[] => [
  ...scope(context),
  'get',
  'namespaces',
  '--output=json',
];
export const listPodsArgs = (context: string, namespace: string): string[] => [
  ...scope(context),
  'get',
  'pods',
  `--namespace=${namespace}`,
  '--output=json',
];

type Json = Record<string, any>;

function items(output: string): Json[] | undefined {
  try {
    const value = JSON.parse(output);
    return Array.isArray(value?.items) ? value.items : undefined;
  } catch {
    return undefined;
  }
}

/** The namespaces `kubectl get namespaces` listed, or undefined when it printed something else. */
export function parseNamespaces(output: string): string[] | undefined {
  return items(output)
    ?.map((item) => String(item?.metadata?.name ?? ''))
    .filter(isNamespace)
    .sort();
}

const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(Boolean) : []);
const names = (containers: unknown) =>
  list(containers)
    .map((container) => String(container.name ?? ''))
    .filter((name) => NAMESPACE.test(name));

function podStatus(item: Json): string {
  if (item.metadata?.deletionTimestamp) return 'Terminating';
  const statuses = [...list(item.status?.initContainerStatuses), ...list(item.status?.containerStatuses)];
  // Why a container is not running says more than the pod's phase, unless it simply finished.
  const reason = statuses
    .map((status) => status.state?.waiting?.reason ?? status.state?.terminated?.reason)
    .find((value) => typeof value === 'string' && value !== 'Completed');
  return String(reason ?? item.status?.reason ?? item.status?.phase ?? 'Unknown').slice(0, 60);
}

/** The pods `kubectl get pods --output=json` listed, by name, or undefined when it printed something else. */
export function parsePods(output: string): Pod[] | undefined {
  const found = items(output);
  if (!found) return undefined;
  const pods: Pod[] = [];
  for (const item of found) {
    if (pods.length >= MAX_PODS) break;
    const name = String(item?.metadata?.name ?? '');
    const containers = names(item?.spec?.containers);
    if (!POD.test(name) || !containers.length) continue;
    const statuses = list(item.status?.containerStatuses);
    pods.push({
      name,
      status: podStatus(item),
      restarts: statuses.reduce((sum, status) => sum + (Number(status.restartCount) || 0), 0),
      ready: statuses.filter((status) => status.ready === true).length,
      containers,
      streams: containers.length + names(item.spec.initContainers).length,
      labels: Object.fromEntries(
        Object.entries(item.metadata.labels ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string' && isLabel(entry[0], entry[1]),
        ),
      ),
    });
  }
  return pods.sort((a, b) => a.name.localeCompare(b.name));
}

// Labels that name one rollout or one pod, so following them would not outlast it.
const UNSTABLE =
  /(^|\/)(pod-template-hash|controller-revision-hash|pod-template-generation|controller-uid|pod-name|pod-index|job-completion-index|rollouts-pod-template-hash)$/;
// The labels people select by, first: of those that match the same pods, one is offered.
const PREFERRED = ['app', 'app.kubernetes.io/name', 'k8s-app', 'app.kubernetes.io/instance'];

/** Labels shared by two or more pods, one for each distinct set of pods. */
export function sharedSelectors(pods: readonly Pod[]): PodSelector[] {
  const byLabel = new Map<string, { key: string; pods: Pod[] }>();
  for (const pod of pods)
    for (const [key, value] of Object.entries(pod.labels)) {
      if (UNSTABLE.test(key)) continue;
      const selector = `${key}=${value}`;
      let entry = byLabel.get(selector);
      if (!entry) byLabel.set(selector, (entry = { key, pods: [] }));
      entry.pods.push(pod);
    }
  const rank = (key: string) => (PREFERRED.includes(key) ? PREFERRED.indexOf(key) : PREFERRED.length);
  const seen = new Set<string>();
  return [...byLabel]
    .filter(([, entry]) => entry.pods.length > 1)
    .sort(([a, x], [b, y]) => rank(x.key) - rank(y.key) || a.localeCompare(b))
    .filter(([, entry]) => {
      const set = entry.pods.map((pod) => pod.name).join(' ');
      return !seen.has(set) && Boolean(seen.add(set));
    })
    .slice(0, MAX_SELECTORS)
    .map(([selector, entry]) => ({ selector, pods: entry.pods }));
}

export function logStreams(target: KubeTarget): number {
  const pods = 'pod' in target ? [target.pod] : target.selector.pods;
  return pods.reduce((sum, pod) => sum + pod.streams, 0);
}

/**
 * Follow a pod, or every pod a selector matches when the command starts, as one run. Each line carries its
 * pod and container. The source is the pod or selector; with several containers, one for each under it.
 * Undefined when a name is not one Kubernetes allows, or the logs are more than one command follows.
 */
export function kubeFollowCommand(context: string, namespace: string, target: KubeTarget): FollowCommand | undefined {
  if (!isContext(context) || !isNamespace(namespace)) return undefined;
  const pods = 'pod' in target ? [target.pod] : target.selector.pods;
  const name = 'pod' in target ? target.pod.name : target.selector.selector;
  if ('pod' in target) {
    if (!POD.test(name)) return undefined;
  } else {
    const [key, value, ...rest] = name.split('=');
    if (rest.length || value === undefined || !isLabel(key, value)) return undefined;
  }
  const streams = logStreams(target);
  if (streams > MAX_LOG_STREAMS) return undefined;
  const label = namespace === 'default' ? name : `${name} (${namespace})`;
  // `::` separates a source from the sources under it.
  const id = `k8s:${context.replace(/::+/g, ':')}/${namespace}/${'pod' in target ? 'pod' : 'selector'}/${name}`;
  const single = new Set(pods.flatMap((pod) => pod.containers)).size === 1;
  return {
    id,
    label,
    args: [
      'logs',
      `--context=${context}`,
      `--namespace=${namespace}`,
      '--follow',
      '--prefix',
      '--all-containers',
      '--timestamps',
      '--tail=200',
      // kubectl refuses to follow more logs than this, 5 unless told; leave room for pods added since the list.
      `--max-log-requests=${Math.min(MAX_LOG_STREAMS * 2, Math.max(10, streams * 2))}`,
      // One replica that is still starting must not end the others.
      ...('pod' in target ? [`pod/${name}`] : [`--selector=${name}`, '--ignore-errors']),
    ],
    split: splitContainerPrefix,
    containerSource: ({ service }) =>
      single ? { serverId: id, server: label } : { serverId: `${id}::${service}`, server: `${label} · ${service}` },
  };
}
