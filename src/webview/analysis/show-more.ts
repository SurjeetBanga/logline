import { create } from '../dom';
import { count } from './chart-parts';

export interface PagedListOptions<T> {
  /** Names the section, so how far the reader expanded it outlasts the next draw. */
  id: string;
  /** The rows loaded, most important first. */
  items: readonly T[];
  /** How many rows show at first, and how many more each Show more adds. */
  page: number;
  render(item: T): Node;
  /** How many rows there are in all, loaded or not; `items.length` when not given. */
  total?: number;
  /** The most rows the host will send. */
  cap?: number;
  /** Asks the host for more rows than are loaded; the next draw brings them. */
  onMore?(): void;
}

/**
 * Long sections of the Analyze tab: each lists a page of rows, with Show more and Show less under them.
 * How far each is expanded is kept by its id, so the refresh that redraws them as logs arrive keeps it.
 */
export function createPaging() {
  /** How many rows the reader asked to see, by section, for sections expanded past their first page. */
  const shown = new Map<string, number>();
  /** Sections waiting for the rows they asked for. */
  const loading = new Set<string>();
  /** Each section's rows as last drawn, to keep how far they were scrolled. */
  const drawn = new Map<string, { rows: HTMLElement; scrollTop: number }>();

  function pagedList<T>(container: HTMLElement, options: PagedListOptions<T>): void {
    const { id, items, page } = options;
    const total = Math.max(items.length, options.total ?? 0);
    // Rows the host can send: all loaded when it has nothing more to give.
    const loadable = options.onMore ? Math.min(total, options.cap ?? total) : items.length;
    if (total <= page) shown.delete(id);
    loading.delete(id);
    const list = create('div');
    list.className = 'paged-list';
    container.append(list);
    const previous = drawn.get(id);
    const draw = (scrollTop: number) => {
      const wanted = Math.min(shown.get(id) ?? page, loadable);
      const visible = items.slice(0, wanted);
      const rows = create('div');
      rows.className = wanted > page ? 'paged-rows expanded' : 'paged-rows';
      rows.append(...visible.map((item) => options.render(item)));
      const footer = create('div');
      footer.className = 'paged-footer';
      const left = total - visible.length;
      if (loading.has(id)) {
        const note = create('span');
        note.className = 'paged-loading';
        note.textContent = 'Loading…';
        footer.append(note);
      } else if (visible.length < loadable) {
        footer.append(
          button('more', `Show ${count(Math.min(page, loadable - visible.length))} more · ${count(left)} left`),
        );
      } else if (left > 0) {
        const note = create('span');
        note.className = 'paged-note';
        note.textContent = `${count(left)} more not listed; narrow the search to see them`;
        footer.append(note);
      }
      if (wanted > page) footer.append(button('less', 'Show less'));
      list.replaceChildren(rows, ...(footer.children.length ? [footer] : []));
      rows.scrollTop = scrollTop;
      drawn.set(id, { rows, scrollTop });
    };
    const button = (action: 'more' | 'less', label: string) => {
      const control = create('button');
      control.type = 'button';
      control.className = 'show-more';
      control.dataset[action] = id;
      control.textContent = label;
      control.addEventListener('click', () => {
        const scrollTop = drawn.get(id)?.rows.scrollTop ?? 0;
        if (action === 'less') shown.delete(id);
        else {
          const wanted = Math.min(loadable, (shown.get(id) ?? page) + page);
          shown.set(id, wanted);
          if (wanted > items.length) loading.add(id);
        }
        draw(action === 'less' ? 0 : scrollTop);
        if (loading.has(id)) options.onMore?.();
        // Focus stays on the footer, on the same choice while it is still offered.
        const choices = [...list.querySelectorAll<HTMLElement>('.show-more')];
        (choices.find((choice) => choice.dataset[action] !== undefined) ?? choices[0])?.focus();
      });
      return control;
    };
    draw(previous?.rows.scrollTop ?? 0);
  }

  /** Puts each section's rows back where they were scrolled, once the draw is on the page. */
  function settle(): void {
    for (const [id, entry] of drawn) {
      if (!entry.rows.parentNode) drawn.delete(id);
      else entry.rows.scrollTop = entry.scrollTop;
    }
  }

  /** How many rows the reader asked to see of a section, when more than its first page. */
  const wanted = (id: string) => shown.get(id);
  /** The most rows asked of any section whose id starts with `prefix`. */
  const widest = (prefix: string) => {
    let most: number | undefined;
    for (const [id, rows] of shown) if (id.startsWith(prefix)) most = Math.max(most ?? 0, rows);
    return most;
  };
  return { pagedList, settle, wanted, widest };
}
