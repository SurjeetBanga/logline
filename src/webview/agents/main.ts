import type { AgentsMessage, AgentsRequest } from '../../protocol/agents';
import { EventScope } from '../event-scope';
import { createTooltips } from '../tooltip';
import { createAgents, type AgentsState } from './render';

interface AgentsApi {
  getState(): Partial<AgentsState> | undefined;
  setState(state: AgentsState): void;
  postMessage(message: AgentsRequest): void;
}

// The shared declaration types the Logs panel's messages; the Agents view's differ.
const api = acquireVsCodeApi() as unknown as AgentsApi;
// The same hover as the Logs panel's, so a session's usage reads as a table in both.
createTooltips(new EventScope());
const agents = createAgents(
  document.getElementById('root')!,
  { post: (message) => api.postMessage(message), save: (state) => api.setState(state) },
  api.getState(),
);
window.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
  if (event.data?.type === 'agents') agents.render(event.data as AgentsMessage);
});
api.postMessage({ type: 'ready' });
