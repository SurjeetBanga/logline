import assert from 'node:assert/strict';
import test from 'node:test';
import { dockerFollowCommand, MAX_CONTAINERS_LISTED, parseDockerContainers, type DockerContainer } from './docker';

const ID = 'a'.repeat(64);
// A line of `docker ps --no-trunc --format '{{json .}}'`, as Docker 27 prints it.
const row = (names: string, id = ID, image = 'nginx:1.27', status = 'Up 3 hours (healthy)') =>
  JSON.stringify({
    Command: '"/docker-entrypoint.sh nginx -g \'daemon off;\'"',
    CreatedAt: '2026-12-21 09:00:00 +0000 UTC',
    ID: id,
    Image: image,
    Labels: 'maintainer=someone',
    LocalVolumes: '0',
    Mounts: '',
    Names: names,
    Networks: 'bridge',
    Ports: '0.0.0.0:8080->80/tcp',
    RunningFor: '3 hours ago',
    Size: '0B',
    State: 'running',
    Status: status,
  });

test('running containers are read by name, and lines that are not containers are skipped', () => {
  const output = [
    'WARNING: something on stdout',
    row('web'),
    row('db/link,postgres', 'b'.repeat(64), 'postgres:17', 'Up 2 days'),
    row('--privileged'),
    row('ok', '--all'),
    'null',
    '',
  ].join('\n');
  assert.deepEqual(parseDockerContainers(output), [
    { id: 'b'.repeat(64), name: 'postgres', image: 'postgres:17', status: 'Up 2 days' },
    { id: ID, name: 'web', image: 'nginx:1.27', status: 'Up 3 hours (healthy)' },
  ]);
  assert.deepEqual(parseDockerContainers(''), []);
  const many = Array.from({ length: MAX_CONTAINERS_LISTED + 5 }, (_, index) => row(`c${index}`)).join('\n');
  assert.equal(parseDockerContainers(many).length, MAX_CONTAINERS_LISTED);
});

test('a container is followed by id, as a source named after it, with the time Docker printed', () => {
  const command = dockerFollowCommand({ id: ID, name: 'web', image: '', status: '' })!;
  assert.equal(command.id, 'docker:web');
  assert.equal(command.label, 'web');
  assert.deepEqual(command.args, ['logs', '--follow', '--timestamps', '--tail', '200', ID]);
  assert.deepEqual(command.containerSource({ service: 'web' }), { serverId: 'docker:web', server: 'web' });
  assert.deepEqual(command.split('2026-12-21T10:00:00.123456789Z   at run (a.js:1:2)'), {
    tag: { service: 'web', container: 'web', time: Date.parse('2026-12-21T10:00:00.123Z') },
    payload: '  at run (a.js:1:2)',
  });
  // Docker's own complaints have no time, and prefixes a program prints are its own text.
  assert.equal(
    command.split('Error response from daemon: configured logging driver does not support reading'),
    undefined,
  );
  assert.equal(command.split('api-1  | hello'), undefined);
});

test('a container whose id or name could be read as an option is not followed', () => {
  const bad: Partial<DockerContainer>[] = [{ id: '--all' }, { id: 'xyz' }, { name: '-f' }, { name: 'a b' }];
  for (const change of bad)
    assert.equal(dockerFollowCommand({ id: ID, name: 'web', image: '', status: '', ...change }), undefined);
});
