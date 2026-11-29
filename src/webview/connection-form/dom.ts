import { displayText } from '../../core/display-text';
import { create } from '../dom';

export type Child = Node | string | false | undefined | null;

/** An element with attributes, properties starting `on` as listeners, and children. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = create(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function')
      element.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'className') element.className = displayText(value, 'null');
    else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'hidden')
      (element as unknown as Record<string, unknown>)[key] = value;
    else element.setAttribute(key, value === true ? '' : displayText(value, 'null'));
  }
  for (const child of children)
    if (child !== undefined && child !== null && child !== false)
      element.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return element;
}
