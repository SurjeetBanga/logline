import assert from 'node:assert/strict';
import test from 'node:test';
import { locateTool, toolProblem, type ContainerTool } from './followed-tool';

test('a tool is found on absolute PATH entries only, as an .exe on Windows', () => {
  const found = (files: string[]) => (file: string) => files.includes(file);
  assert.equal(
    locateTool('docker', 'linux', { PATH: '.:bin:/usr/bin:/usr/local/bin' }, found(['/usr/local/bin/docker'])),
    '/usr/local/bin/docker',
  );
  assert.equal(
    locateTool('kubectl', 'win32', { Path: '.;"C:\\Tools";C:\\bin' }, found(['C:\\Tools\\kubectl.exe'])),
    'C:\\Tools\\kubectl.exe',
  );
  assert.equal(
    locateTool('docker', 'darwin', {}, () => true),
    undefined,
  );
  assert.equal(
    locateTool('docker', 'win32', { PATH: 'relative' }, () => true),
    undefined,
  );
});

test('each way a listing fails says what to do next', () => {
  const cases: [ContainerTool, string, RegExp][] = [
    [
      'docker',
      'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock',
      /docker group/,
    ],
    ['docker', 'error during connect: open //./pipe/docker_engine: Access is denied.', /docker-users/],
    [
      'docker',
      'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      /Start Docker/,
    ],
    ['docker', 'failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine', /Start Docker/],
    ['kubectl', 'error: You must be logged in to the server (Unauthorized)', /Sign in again/],
    [
      'kubectl',
      'Unable to connect to the server: getting credentials: exec: executable aws failed with exit code 255',
      /Sign in again/,
    ],
    ['kubectl', 'Error loading SSO Token: Token for dev has expired', /Sign in again/],
    [
      'kubectl',
      'Unable to connect to the server: getting credentials: exec: executable gke-gcloud-auth-plugin not found',
      /sign-in helper/,
    ],
    [
      'kubectl',
      'Error from server (Forbidden): pods is forbidden: User "dev" cannot list resource "pods"',
      /pods\/log/,
    ],
    ['kubectl', 'error: current-context is not set', /use-context/],
    [
      'kubectl',
      'The connection to the server localhost:8080 was refused - did you specify the right host or port?',
      /use-context/,
    ],
    ['kubectl', 'Unable to connect to the server: dial tcp 10.0.0.1:443: i/o timeout', /VPN/],
  ];
  for (const [tool, stderr, expected] of cases) assert.match(toolProblem(tool, { stderr }), expected, stderr);
});

test('a failure that is not recognized is quoted, bounded, with a next step', () => {
  assert.equal(
    toolProblem('docker', { stderr: 'odd\nthing\x1b\n', exitCode: 1 }),
    'odd thing. Run `docker ps` in a terminal to see more.',
  );
  assert.match(
    toolProblem('kubectl', { stderr: '', exitCode: 3 }),
    /^kubectl exited with code 3\. Run `kubectl get pods`/,
  );
  assert.match(toolProblem('kubectl', { stderr: '' }), /code unknown/);
  assert.ok(toolProblem('docker', { stderr: 'x'.repeat(5000) }).length < 300);
  assert.match(toolProblem('docker', { stderr: '', timedOut: true }), /did not answer in time/);
  assert.match(toolProblem('kubectl', { stderr: '', tooMuch: true }), /namespace with fewer/);
  assert.match(toolProblem('docker', { stderr: '', tooMuch: true }), /Stop containers/);
});
