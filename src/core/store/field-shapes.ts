import { fieldNameList } from './columns';
import type { ServerIndex } from './server-index';

/**
 * The field names an event has, in order. A source's events nearly always
 * share a few shapes, so each event counts toward its shape, and field names
 * are counted once per live shape instead of once per event.
 */
export interface Shape {
  keys: string[];
  /** Retained events with this shape. */
  count: number;
  /** The source the shape belongs to; undefined for events without one. */
  index?: ServerIndex;
  /** Its name in the store's registry: the source and the field names. */
  id: string;
}

// The shapes a source used most recently, checked before the registry.
const RECENT_SHAPES = 4;

/** Whether an event's field names are exactly a shape's, in order. */
function hasShape(fields: Record<string, unknown>, shape: Shape): boolean {
  const keys = shape.keys;
  let i = 0;
  for (const key in fields) if (keys[i++] !== key) return false;
  return i === keys.length;
}

/**
 * The live shapes of the retained events and the field names they hold, counted
 * so that eviction releases a field name without scanning the ring. The store
 * counts events toward a shape; a shape's first event holds it and its last
 * releases it.
 */
export class FieldShapes {
  /** Every field a retained event has. */
  readonly names = new Set<string>();
  /** How many live shapes, across sources, have each field. */
  private readonly counts = new Map<string, number>();
  /** Live shapes by source and field names. */
  private readonly shapes = new Map<string, Shape>();
  /** Recent shapes of events without a source. */
  private readonly unsourced: Shape[] = [];
  private namesList?: string[];

  /** The shape of an event's fields: one of its source's recent ones, a known one, or a new one. */
  of(
    fields: Record<string, unknown> | undefined,
    index: ServerIndex | undefined,
    serverId: string | undefined,
  ): Shape | undefined {
    if (!fields) return undefined;
    const recent = index ? index.recent : this.unsourced;
    for (let i = 0; i < recent.length; i++) {
      const shape = recent[i];
      if (!hasShape(fields, shape)) continue;
      if (i) {
        recent.splice(i, 1);
        recent.unshift(shape);
      }
      return shape;
    }
    const keys: string[] = [];
    for (const key in fields) keys.push(key);
    if (!keys.length) return undefined;
    // Sources and events without one are named apart, so a source named '' is not mistaken for none.
    const id = `${serverId === undefined ? '-' : `+${serverId}`}\u0000${keys.join('\u0000')}`;
    let shape = this.shapes.get(id);
    if (!shape) shape = { keys, count: 0, index, id };
    recent.unshift(shape);
    if (recent.length > RECENT_SHAPES) recent.pop();
    return shape;
  }

  /** A shape's first retained event: its fields become known for the store and its source. */
  hold(shape: Shape): void {
    if (!this.shapes.has(shape.id)) this.shapes.set(shape.id, shape);
    for (const key of shape.keys) {
      const count = this.counts.get(key);
      if (count === undefined) {
        this.names.add(key);
        this.namesList = undefined;
      }
      this.counts.set(key, (count ?? 0) + 1);
      if (shape.index) shape.index.fields.set(key, (shape.index.fields.get(key) ?? 0) + 1);
    }
  }

  /** A shape's last retained event left: release the fields no other live shape has. */
  release(shape: Shape): void {
    if (this.shapes.get(shape.id) === shape) this.shapes.delete(shape.id);
    for (const key of shape.keys) {
      const count = this.counts.get(key)! - 1;
      if (count) this.counts.set(key, count);
      else {
        this.counts.delete(key);
        this.names.delete(key);
        this.namesList = undefined;
      }
      if (shape.index) {
        const serverCount = shape.index.fields.get(key)! - 1;
        if (serverCount) shape.index.fields.set(key, serverCount);
        else shape.index.fields.delete(key);
      }
    }
  }

  /** The built-in fields and the first 200 retained ones, kept until a field comes or goes. */
  fieldNames(): string[] {
    this.namesList ??= fieldNameList(this.names);
    return this.namesList.slice();
  }
}
