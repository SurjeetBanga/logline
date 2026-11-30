import { describeFailure } from './script-errors';
import { createViewer } from './viewer';

const api = acquireVsCodeApi();
// The first failure in the panel's own script is counted, by its type and where in viewer.js it was thrown: never
// its message or stack. Browser notices that are not failures, such as a ResizeObserver loop, are not counted.
let reported = false;
const failed = (event: Event) => {
  if (reported) return;
  const failure = describeFailure(event as ErrorEvent | PromiseRejectionEvent);
  if (!failure) return;
  reported = true;
  api.postMessage({ type: 'panelError', ...failure });
};
window.addEventListener('error', failed);
window.addEventListener('unhandledrejection', failed);
createViewer(api);
