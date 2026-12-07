import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { section, shortCount, type Ctx } from './dom';

// The AI stats section: what Claude Code and Codex used today, the agent sessions and what each spent, and sharing.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in one unit: now, 3m, 2h, 4d. */
export function ageText(lastAt: number, now: number): string {
  const elapsed = Math.max(0, now - lastAt);
  if (elapsed < MINUTE) return 'now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  return `${Math.floor(elapsed / DAY)}d`;
}

/** When a limit resets: the time of day within a day, else the date as well. */
export function resetText(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  const time = { hour: 'numeric', minute: '2-digit' } as const;
  if (Math.abs(resetsAt - now) <= DAY) return `Resets at ${at.toLocaleTimeString(undefined, time)}`;
  return `Resets ${at.toLocaleString(undefined, { month: 'short', day: 'numeric', ...time })}`;
}

export const sessionTotal = (session: OverviewAgentSession) => session.tokens.input + session.tokens.output;

/** A bar's width, as a percent of the largest total; a small total still shows. */
export function barPercent(total: number, max: number): number {
  if (total <= 0 || max <= 0) return 0;
  return Math.max(2, Math.round((total / max) * 1000) / 10);
}

export function aiStats(ctx: Ctx, ai: OverviewAi) {
  const { dom, host } = ctx;
  const { el, text, keyed, label, kv, linkButton, meter, dot } = dom;
  const now = ctx.now();
  const note = (value: string) => el('div', 'note', value);

  const today: (HTMLElement | false)[] = [label('Today')];
  if (ai.claudeOn) {
    today.push(kv('Claude Code', `${shortCount(ai.claude?.tokens ?? 0)} tok`));
    if (ai.claude && ai.claude.tokens > 0)
      today.push(note(`${Math.round(ai.claude.cachedShare * 100)}% read from cache`));
  } else
    today.push(
      linkButton(
        'enable-claude',
        'Turn on Claude Code usage',
        ctx.command('enableClaudeUsage'),
        'link-button muted-link',
      ),
    );
  if (ai.codexOn && ai.codex) {
    const percent = Math.max(0, Math.round(ai.codex.usedPercent));
    today.push(
      kv(`Codex · ${ai.codex.window}`, `${percent}%`),
      meter(Math.min(100, percent), `Codex ${ai.codex.window} limit used`, 80),
      note(resetText(ai.codex.resetsAt, now)),
    );
  } else if (ai.codexOn) today.push(el('div', 'note', 'Codex: no limit recorded yet'));
  else
    today.push(
      linkButton('enable-codex', 'Turn on Codex usage', ctx.command('enableCodexUsage'), 'link-button muted-link'),
    );

  const sessions: (HTMLElement | false)[] = [];
  const listed = ai.sessionsEnabled && ai.sessions.length > 0;
  sessions.push(el('div', 'sub sub-split', text('', 'Sessions'), listed && text('sub-note', 'Tokens')));
  if (!ai.sessionsEnabled)
    sessions.push(
      linkButton('show-sessions', 'Show agent sessions', ctx.command('showAgentSessions'), 'link-button muted-link'),
    );
  else if (!listed) sessions.push(el('div', 'note', 'No agent sessions in this workspace yet'));
  else {
    const max = Math.max(...ai.sessions.map(sessionTotal));
    for (const session of ai.sessions) sessions.push(sessionRow(ctx, session, max, now));
  }

  const { active, sources } = ai.sharing;
  const share = linkButton(
    'share',
    active ? 'Stop' : 'Share',
    ctx.command(active ? 'stopSharing' : 'shareWithAgent'),
    'button small secondary',
  );
  const sharing: HTMLElement[] = [
    label('Sharing'),
    el(
      'div',
      'kv',
      dot(active ? 'ok' : 'off'),
      text('grow', active ? `On · ${sources} ${sources === 1 ? 'source' : 'sources'}` : 'Not sharing'),
      share,
    ),
    ...ai.agents.map((name) => {
      const row = el('div', 'note', `Read by ${name}`);
      row.title = name;
      return row;
    }),
  ];

  return section(
    ctx,
    {
      id: 'ai',
      title: 'AI stats',
      action: { key: 'agent-sessions', label: 'Agent sessions', run: ctx.command('showAgentSessions') },
    },
    ...today,
    ...sessions,
    ...sharing,
  );

  function sessionRow(c: Ctx, session: OverviewAgentSession, maxTotal: number, at: number) {
    const total = sessionTotal(session);
    const { input, output, cached } = session.tokens;
    const fill = el('span', 'session-fill');
    fill.style.width = `${barPercent(total, maxTotal)}%`;
    const meta = el('span', 'grow', session.agent);
    const add = (part: Child) => meta.append(typeof part === 'string' ? c.dom.doc.createTextNode(part) : part);
    if (session.model) add(` · ${session.model}`);
    if (session.toolCalls > 0) add(` · ${session.toolCalls} tools`);
    if (session.failedCalls > 0) {
      add(' · ');
      add(text('warn', `${session.failedCalls} failed`));
    }
    const row = keyed(
      el(
        'button',
        'session',
        el('span', 'session-line', text('grow', session.title), text('r', shortCount(total))),
        el('span', 'session-bar', fill),
        el(
          'span',
          'session-line muted small',
          meta,
          session.lastAt !== undefined && text('r', ageText(session.lastAt, at)),
        ),
      ),
      `session:${session.id}`,
    );
    row.title =
      `${session.title}\nIn ${shortCount(input)} · Out ${shortCount(output)} · Cached ${shortCount(cached)}` +
      (session.model ? `\n${session.model}` : '');
    row.addEventListener('click', () => host.post({ type: 'showSession', id: session.id }));
    return row;
  }
}

type Child = Node | string;
