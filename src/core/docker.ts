/** Following running Docker containers: the commands, and what they print. */

import { splitDockerTime, type LineSplit } from './container-prefix';

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  /** As Docker words it, such as `Up 3 hours (healthy)`. */
  status: string;
}

/** A followed command that is a run, and a source, of its own. */
export interface FollowCommand {
  id: string;
  label: string;
  args: string[];
  split: LineSplit;
  containerSource: (tag: { service: string }) => { serverId: string; server: string };
}

/** Containers offered at once, and followed at once: each is a process. */
export const MAX_CONTAINERS_LISTED = 500;
export const MAX_CONTAINERS_FOLLOWED = 20;

export const DOCKER_LIST_ARGS = ['ps', '--no-trunc', '--format', '{{json .}}'];

// Neither can begin with `-`, so neither is ever read as an option.
const ID = /^[a-f0-9]{12,64}$/;
const NAME = /^[A-Za-z0-9][\w.-]{0,254}$/;

const short = (value: unknown) => (typeof value === 'string' ? value.slice(0, 200) : '');

/** The containers `docker ps` printed, one JSON object a line, by name. Other lines are skipped. */
export function parseDockerContainers(output: string): DockerContainer[] {
  const containers: DockerContainer[] = [];
  for (const line of output.split('\n')) {
    if (containers.length >= MAX_CONTAINERS_LISTED) break;
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const id = value?.ID;
    // A linked container also lists the names others know it by, such as `web/db`.
    const name = (typeof value?.Names === 'string' ? value.Names : '')
      .split(',')
      .find((candidate) => NAME.test(candidate));
    if (typeof id !== 'string' || !ID.test(id) || !name) continue;
    containers.push({ id, name, image: short(value.Image), status: short(value.Status) });
  }
  return containers.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Follow a container's stdout and stderr. The source is its name, so following it again after it was
 * recreated, with a new id, adds a run to the same source.
 */
export function dockerFollowCommand(container: DockerContainer): FollowCommand | undefined {
  const { id, name } = container;
  if (!ID.test(id) || !NAME.test(name)) return undefined;
  const source = { serverId: `docker:${name}`, server: name };
  return {
    id: source.serverId,
    label: name,
    args: ['logs', '--follow', '--timestamps', '--tail', '200', id],
    split: (line) => {
      const timed = splitDockerTime(line);
      return timed && { tag: { service: name, container: name, time: timed.time }, payload: timed.payload };
    },
    containerSource: () => source,
  };
}
