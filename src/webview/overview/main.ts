import type { OverviewRequest, OverviewView } from '../../protocol/overview';
import { createOverview, type OverviewState } from './render';

interface OverviewApi {
  getState(): OverviewState | undefined;
  setState(state: OverviewState): void;
  postMessage(message: OverviewRequest): void;
}

// The shared declaration types the Logs panel's messages; the overview's differ.
const api = acquireVsCodeApi() as unknown as OverviewApi;
const overview = createOverview(
  document.getElementById('root')!,
  { post: (message) => api.postMessage(message), save: (state) => api.setState(state) },
  api.getState(),
);
window.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
  if (event.data?.type === 'overview') overview.render(event.data as OverviewView);
});
api.postMessage({ type: 'ready' });
