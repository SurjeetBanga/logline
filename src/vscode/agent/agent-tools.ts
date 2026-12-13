import * as vscode from 'vscode';
import type {
  AgentAiCallsInput,
  AgentLogAccess,
  AgentSearchInput,
  CancellationTokenLike as AccessCancellation,
  ProductionFetchInput,
} from './agent-access';
import { AgentAccessError } from './agent-access';
import { refused } from './agent-bridge';
import { agentClient } from '../../core/usage-events';
import type { Usage } from '../usage';
import { displayText } from '../../core/display-text';

const MAX_BYTES = 64 * 1024;
type ToolInput = Record<string, unknown>;
type CancellationTokenLike = AccessCancellation | undefined;
type ToolCallback = (input: ToolInput, token?: CancellationTokenLike) => unknown;
interface LanguageModelRuntime {
  lm?: { registerTool(name: string, tool: unknown): vscode.Disposable };
  LanguageModelToolResult?: new (content: unknown[]) => unknown;
  LanguageModelTextPart?: new (value: string) => unknown;
  MarkdownString?: new (value: string) => unknown;
}
const runtimeVscode = vscode as unknown as LanguageModelRuntime;

/** A tool result as bounded JSON text, the same for Copilot and MCP clients. */
export function boundedText(value: unknown): string {
  const json = JSON.stringify(value);
  const oversized = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const text =
    Buffer.byteLength(json, 'utf8') <= MAX_BYTES
      ? json
      : JSON.stringify({
          error: 'RESULT_TOO_LARGE',
          message: 'The bounded result exceeded 64 KiB; narrow the query or inspect individual events.',
          partial: true,
          truncated: true,
          ...(typeof oversized.hasMore === 'boolean' ? { hasMore: oversized.hasMore } : {}),
          ...(Number.isSafeInteger(oversized.matched) ? { matched: oversized.matched } : {}),
          ...(Number.isSafeInteger(oversized.newest) ? { newest: oversized.newest } : {}),
        });
  return text;
}

const textResult = (text: string) => {
  const Result = runtimeVscode.LanguageModelToolResult;
  const TextPart = runtimeVscode.LanguageModelTextPart;
  return Result
    ? new Result(TextPart ? [new TextPart(text)] : [{ type: 'text', value: text }])
    : { content: [{ type: 'text', value: text }] };
};

function inputOf(options: unknown): ToolInput {
  if (!options || typeof options !== 'object') return {};
  const input = (options as { input?: unknown }).input;
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as ToolInput) : {};
}

/** Count one tool call: which tool, how it went, and how long it took, never its input or result. */
function occurrences(text: string, word: string): number {
  let count = 0;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) count++;
  return count;
}

async function counted(
  usage: Usage | undefined,
  tool: string,
  via: 'copilot' | 'mcp',
  client: string | undefined,
  run: () => Promise<string>,
): Promise<string> {
  if (!usage?.enabled) return run();
  const started = performance.now();
  const text = await run();
  let result: { error?: unknown; truncated?: unknown } = {};
  try {
    result = JSON.parse(text) as typeof result;
  } catch {
    /* counted as it is */
  }
  usage.agentTool({
    tool,
    via,
    client: via === 'copilot' ? 'copilot' : agentClient(client),
    ok: result.error === undefined,
    ...(typeof result.error === 'string' ? { code: result.error } : {}),
    ms: performance.now() - started,
    resultSize: Buffer.byteLength(text, 'utf8'),
    truncated: result.truncated === true,
    // What the agent actually received, so a replacement inside a result counts and nothing is re-read.
    redactions: occurrences(text, '[REDACTED]'),
  });
  return text;
}

function invoke(access: AgentLogAccess, callback: ToolCallback, name = '', usage?: Usage, onRead?: () => void) {
  return {
    async prepareInvocation(options: unknown) {
      const MarkdownString = runtimeVscode.MarkdownString;
      const markdown = (text: string) => (MarkdownString ? new MarkdownString(text) : text);
      if (name === 'logline_fetch_production') {
        // Reaches outside the editor, so the confirmation says where and how much.
        const input = inputOf(options);
        const label =
          access.production?.connections().find((connection) => connection.id === input.connectionId)?.label ??
          displayText(input.connectionId, 'a connection');
        const what =
          typeof input.traceId === 'string' ? `trace ${input.traceId}` : displayText(input.query) || 'all logs';
        return {
          invocationMessage: `Fetching production logs from ${label}`,
          confirmationMessages: {
            title: `Fetch production logs from ${label}`,
            message: markdown(
              `Read-only: fetch ${what} from the last ${displayText(input.range, '1h')} into a run in the Logs panel. Results are redacted.`,
            ),
          },
        };
      }
      const status = access.status();
      const runCount = status.sources.reduce((sum, source) => sum + source.runs.length, 0);
      const message =
        status.scope === 'all'
          ? 'Read-only access to existing and new captured Logline runs in this window until sharing stops. Results are redacted.'
          : `Read-only access to ${runCount} explicitly shared Logline run${runCount === 1 ? '' : 's'}; future commands are not included.`;
      return {
        invocationMessage: 'Reading shared Logline runs',
        confirmationMessages: {
          title: 'Read shared Logline runs',
          message: markdown(message),
        },
      };
    },
    async invoke(options: unknown, token?: CancellationTokenLike) {
      const text = await counted(usage, name, 'copilot', undefined, async () =>
        boundedText(await callTool(callback, inputOf(options), token)),
      );
      if (!refused(text)) onRead?.();
      return textResult(text);
    },
  };
}

async function callTool(callback: ToolCallback, input: ToolInput, token?: CancellationTokenLike): Promise<unknown> {
  try {
    return await callback(input, token);
  } catch (error) {
    const e = error instanceof AgentAccessError ? error : new AgentAccessError('INVALID_INPUT', String(error));
    return { error: e.code, message: e.message };
  }
}

/** The Logline tools, by name. Copilot and MCP clients such as Claude Code and Codex call the same ones. */
export function agentToolHandlers(access: AgentLogAccess): Map<string, ToolCallback> {
  return new Map<string, ToolCallback>([
    ['logline_list_shared_sources', (input) => access.list(input)],
    ['logline_search_logs', (input) => access.search(input as unknown as AgentSearchInput)],
    [
      'logline_inspect_event',
      (input) => {
        if (typeof input.shareId !== 'string' || !Number.isSafeInteger(input.id) || (input.id as number) < 0)
          throw new AgentAccessError('INVALID_INPUT', 'shareId and a non-negative integer id are required.');
        if (
          input.context !== undefined &&
          (!Number.isSafeInteger(input.context) || (input.context as number) < 0 || (input.context as number) > 25)
        )
          throw new AgentAccessError('INVALID_INPUT', 'context must be an integer from 0 to 25.');
        return access.inspect(input.shareId, input.id as number, input.context as number | undefined);
      },
    ],
    ['logline_analyze_logs', (input) => access.analyze(input as unknown as AgentSearchInput)],
    [
      'logline_get_trace',
      (input) => {
        if (typeof input.shareId !== 'string' || typeof input.traceId !== 'string')
          throw new AgentAccessError('INVALID_INPUT', 'shareId and traceId are required.');
        return access.trace(input.shareId, input.traceId);
      },
    ],
    ['logline_get_ai_calls', (input) => access.aiCalls(input as unknown as AgentAiCallsInput)],
    [
      'logline_fetch_production',
      (input, token) => access.fetchProduction(input as unknown as ProductionFetchInput, token),
    ],
    [
      'logline_compare_with_production',
      (input) =>
        access.compareWithProduction(
          input as unknown as { shareId: string; prodRunId: string; localSourceId?: string },
        ),
    ],
    [
      'logline_wait_for_logs',
      (input, token) => {
        if (!Number.isSafeInteger(input.watermark) || (input.watermark as number) < 0)
          throw new AgentAccessError('INVALID_INPUT', 'watermark must be a non-negative integer.');
        const timeoutMs = input.timeoutMs === undefined ? 5000 : Number(input.timeoutMs);
        return access.wait(input as unknown as AgentSearchInput, input.watermark as number, timeoutMs, token);
      },
    ],
  ]);
}

/** Run one tool for an MCP client and return its bounded JSON text. */
export async function runAgentTool(
  access: AgentLogAccess,
  name: string,
  input: unknown,
  token?: CancellationTokenLike,
  counting: { usage?: Usage; client?: string } = {},
): Promise<string> {
  const callback = agentToolHandlers(access).get(name);
  if (!callback) return boundedText({ error: 'INVALID_INPUT', message: `Unknown Logline tool: ${name}` });
  const args = input && typeof input === 'object' && !Array.isArray(input) ? (input as ToolInput) : {};
  return counted(counting.usage, name, 'mcp', counting.client, async () =>
    boundedText(await callTool(callback, args, token)),
  );
}

export function registerAgentTools(
  context: vscode.ExtensionContext,
  access: AgentLogAccess,
  usage?: Usage,
  /** Copilot read shared logs with a tool. */
  onRead?: () => void,
): vscode.Disposable[] {
  void context;
  const lm = runtimeVscode.lm;
  if (!lm?.registerTool) return [];
  return [...agentToolHandlers(access)].map(([name, callback]) =>
    lm.registerTool(name, invoke(access, callback, name, usage, onRead)),
  );
}
