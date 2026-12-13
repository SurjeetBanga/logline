import type { AgentsMessage, AgentsRequest } from '../../protocol/agents';
import { createAgents, type AgentsState } from './render';

interface AgentsApi {
  getState(): Partial<AgentsState> | undefined;
  setState(state: AgentsState): void;
  postMessage(message: AgentsRequest): void;
}

// The shared declaration types the Logs panel's messages; the Agents view's differ.
const api = acquireVsCodeApi() as unknown as AgentsApi;
const agents = createAgents(
  document.getElementById('root')!,
  { post: (message) => api.postMessage(message), save: (state) => api.setState(state) },
  api.getState(),
);
window.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
  if (event.data?.type === 'agents') agents.render(event.data as AgentsMessage);
});
api.postMessage({ type: 'ready' });
