import type { Rig } from './rig.ts';
import type { RoomScene } from './room-scene.ts';
import { plotPosition, resolveBindings } from './space.ts';
import type { Vec3 } from './space.ts';
import { isPlaced } from './stage.ts';

// The room the stage draws. A room model comes from outside and may hold a whole home; the party is in the rooms the
// rig stands in. So of a model with rooms, the stage draws those that hold a light and what belongs to them, and
// nothing of the others: they are not drawn, stop no light and take none. The stored model is never changed
// (GET and PUT /api/stage/room hand back what was stored): this derives what is drawn from it, in the page, for
// every stage at once (public-src/stage3d/kept-rig.js).

type Area = RoomScene['rooms'][number];
type RoomObject = RoomScene['objects'][number];
type Polygon = readonly (readonly [number, number])[];
type Spot = readonly [number, number];
interface Span { x0: number; x1: number; z0: number; z1: number }
// A room with the box around its outline: nothing of the room is nearer a point than that box.
interface Outline extends Span { area: Area }
// Where a light stands on the floor: one point for a lamp, the corners of its path for a strip.
export type Place = readonly { x: number; z: number }[];

/**
 * The box the stage draws, lights and fits its cameras to: its floor's middle and size, in the model's own metres.
 * `open` names the sides (x then z, lower then upper) that were cut from a larger model: light leaves through
 * them. A side that lies on the model's bounds is the model's own shell and stops light as before.
 */
export interface StageBox {
  x: number; z: number; width: number; depth: number; height: number;
  open: { x: [boolean, boolean]; z: [boolean, boolean] };
}
export type DrawnRoom = RoomScene & { box?: StageBox };

// A side of the box lies on the model's bounds when they agree to a micrometre; rooms as near at one point tie.
const SAME = 1e-6;
const TIE = 1e-9;

export function insidePolygon(polygon: Polygon, x: number, z: number): boolean {
  let crossings = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i], [xj, zj] = polygon[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) crossings = !crossings;
  }
  return crossings;
}

const turn = (v: Vec3, axis: 'x' | 'y' | 'z', angle: number): Vec3 => {
  const c = Math.cos(angle), s = Math.sin(angle);
  if (axis === 'x') return { x: v.x, y: c * v.y - s * v.z, z: s * v.y + c * v.z };
  if (axis === 'y') return { x: c * v.x + s * v.z, y: v.y, z: c * v.z - s * v.x };
  return { x: c * v.x - s * v.y, y: s * v.x + c * v.y, z: v.z };
};
const AXES: readonly Vec3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];

/** An object's own axes in the room, as three.js turns it (Euler XYZ). */
export const objectAxes = (rotation: Vec3 = { x: 0, y: 0, z: 0 }): Vec3[] =>
  AXES.map((axis) => turn(turn(turn(axis, 'z', rotation.z), 'y', rotation.y), 'x', rotation.x));

function spanOf(points: Polygon): Span {
  const span = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const [x, z] of points) {
    span.x0 = Math.min(span.x0, x); span.x1 = Math.max(span.x1, x); span.z0 = Math.min(span.z0, z); span.z1 = Math.max(span.z1, z);
  }
  return span;
}
/** How far apart two boxes on the floor are, and how far a point is from one: nought where they meet. */
const apart = (a: Span, b: Span): number => Math.hypot(Math.max(a.x0 - b.x1, b.x0 - a.x1, 0), Math.max(a.z0 - b.z1, b.z0 - a.z1, 0));
const off = (box: Span, x: number, z: number): number => Math.hypot(Math.max(box.x0 - x, x - box.x1, 0), Math.max(box.z0 - z, z - box.z1, 0));

const side = (ax: number, az: number, bx: number, bz: number, px: number, pz: number): number => (bx - ax) * (pz - az) - (bz - az) * (px - ax);

/** Whether a light stands in a room: a point of its place lies inside the outline, or a section of its strip crosses it. */
function holds(room: Outline, place: Place): boolean {
  const { polygon } = room.area;
  return place.some(({ x, z }, k) => {
    if (!off(room, x, z) && insidePolygon(polygon, x, z)) return true;
    const from = place[k - 1];
    return !!from && !apart(room, spanOf([[from.x, from.z], [x, z]])) && polygon.some(([cx, cz], i) => {
      const [dx, dz] = polygon[(i + 1) % polygon.length];
      return side(from.x, from.z, x, z, cx, cz) * side(from.x, from.z, x, z, dx, dz) < 0 && side(cx, cz, dx, dz, from.x, from.z) * side(cx, cz, dx, dz, x, z) < 0;
    });
  });
}

/**
 * Where the stage draws the rig's lights in a room model, which is where the rig stands: each binding that names a
 * light of the patch, at its position or along its strip's path, and each light of a fixture on the Rig plot that
 * no binding names, where the effects sample it. A binding of a fixture that is not patched is no light, and a
 * fixture with no place anywhere is drawn nowhere: neither says where the rig stands.
 */
export function lightPlaces(rig: Rig, room: RoomScene): Vec3[][] {
  const fixtures = rig.fixtures as Parameters<typeof resolveBindings>[0];
  const { resolved, mapped } = resolveBindings(fixtures, rig, room.bindings);
  const places = resolved.filter(({ sources, missingSources }) => missingSources < sources.length)
    .map(({ binding }) => binding.path ?? [binding.position]);
  fixtures.forEach((fixture, index) => {
    if (mapped.has(fixture.id as number) || !isPlaced(fixture.position)) return;
    const { start, count } = rig.ranges[index];
    for (let unit = start; unit < start + count; unit++) places.push([plotPosition(rig, unit, room.bounds)]);
  });
  return places;
}

const onSegment = (x: number, z: number, [ax, az]: Spot, [bx, bz]: Spot): Spot => {
  const ex = bx - ax, ez = bz - az, length = ex * ex + ez * ez;
  const t = length > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / length)) : 0;
  return [ax + t * ex, az + t * ez];
};

/** How far a point on the floor is from a room: nought inside its outline. */
function away(polygon: Polygon, x: number, z: number): number {
  if (insidePolygon(polygon, x, z)) return 0;
  let least = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [px, pz] = onSegment(x, z, polygon[j], polygon[i]);
    least = Math.min(least, Math.hypot(x - px, z - pz));
  }
  return least;
}

/** An object's box as it stands on the floor: the outline of its eight corners seen from above, a convex polygon. */
function footprint({ position, size, rotation }: RoomObject): Spot[] {
  const axes = objectAxes(rotation), half = [size.x / 2, size.y / 2, size.z / 2], corners: Spot[] = [];
  for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
    corners.push([position.x + i * half[0] * axes[0].x + j * half[1] * axes[1].x + k * half[2] * axes[2].x,
      position.z + i * half[0] * axes[0].z + j * half[1] * axes[1].z + k * half[2] * axes[2].z]);
  }
  corners.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (points: readonly Spot[]): Spot[] => {
    const out: Spot[] = [];
    for (const point of points) {
      while (out.length > 1 && side(...out[out.length - 2], ...out[out.length - 1], ...point) <= 0) out.pop();
      out.push(point);
    }
    return out.slice(0, -1);
  };
  return [...chain(corners), ...chain([...corners].reverse())];
}

/**
 * The point of a footprint nearest a room, and how far from the room it is: nought where they overlap, else the
 * nearest pair of them, which a corner of one always is part of.
 */
function nearest(shape: readonly Spot[], polygon: Polygon): { x: number; z: number; d: number } {
  let best = { x: 0, z: 0, d: Infinity };
  for (const [x, z] of shape) {
    if (insidePolygon(polygon, x, z)) return { x, z, d: 0 };
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [qx, qz] = onSegment(x, z, polygon[j], polygon[i]), d = Math.hypot(x - qx, z - qz);
      if (d < best.d) best = { x, z, d };
    }
  }
  for (const [x, z] of polygon) {
    if (insidePolygon(shape, x, z)) return { x, z, d: 0 };
    for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      const [qx, qz] = onSegment(x, z, shape[j], shape[i]), d = Math.hypot(x - qx, z - qz);
      if (d < best.d) best = { x: qx, z: qz, d };
    }
  }
  return best;
}

/**
 * Whether an object belongs to one of the rooms `drawn`: to a room it belongs when, at the point where it comes
 * nearest that room, no other room is nearer. So furniture belongs to the room it stands in, a wall to each room it
 * bounds (outlines are the walls' inner faces, with the walls between and outside them), a wall or a door between
 * two rooms to both. Rooms too far to be the nearest anywhere on the object are passed over by their boxes.
 */
function belongs(object: RoomObject, rooms: readonly Outline[], drawn: ReadonlySet<Area>): boolean {
  const shape = footprint(object), box = spanOf(shape), [x0, z0] = shape[0];
  let reach = Infinity;
  for (const room of rooms) if (off(room, x0, z0) < reach) reach = Math.min(reach, away(room.area.polygon, x0, z0));
  reach += Math.hypot(box.x1 - box.x0, box.z1 - box.z0);
  return rooms.some((room) => {
    if (!drawn.has(room.area) || apart(room, box) > reach) return false;
    const { x, z, d } = nearest(shape, room.area.polygon);
    return rooms.every((other) => other === room || off(other, x, z) >= d - TIE || away(other.area.polygon, x, z) >= d - TIE);
  });
}

function boxAround(rooms: readonly Outline[], bounds: RoomScene['bounds']): StageBox {
  const x0 = Math.min(...rooms.map((room) => room.x0)), x1 = Math.max(...rooms.map((room) => room.x1));
  const z0 = Math.min(...rooms.map((room) => room.z0)), z1 = Math.max(...rooms.map((room) => room.z1));
  const cut = (edge: number, bound: number): boolean => Math.abs(edge - bound) > SAME;
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, width: x1 - x0, depth: z1 - z0, height: bounds.height,
    open: { x: [cut(x0, -bounds.width / 2), cut(x1, bounds.width / 2)], z: [cut(z0, -bounds.depth / 2), cut(z1, bounds.depth / 2)] } };
}

// The room last derived from each stored model: while the rig stands in the same rooms it is the same object, so a
// scene built from it stands when only the patch changes.
const derived = new WeakMap<RoomScene, { key: string; drawn: DrawnRoom }>();

/**
 * The room as the stage draws it for lights at `places`: the rooms that hold one, the objects that belong to them,
 * the listeners that stand in them, and the box around them; lights, anchors and bounds as stored. A model without
 * rooms, or whose rooms hold no light, says nothing of where the rig stands and is drawn whole: the model itself.
 */
export function drawnRoom(room: RoomScene, places: readonly Place[]): DrawnRoom {
  const outlines = room.rooms.map((area) => ({ area, ...spanOf(area.polygon) }));
  const held = outlines.filter((outline) => places.some((place) => holds(outline, place)));
  if (!held.length) return room;
  const rooms = held.map(({ area }) => area), key = rooms.map((area) => area.id).join(' ');
  const kept = derived.get(room);
  if (kept?.key === key) return kept.drawn;
  const standing = new Set(rooms);
  const objects = held.length === outlines.length ? room.objects : room.objects.filter((object) => belongs(object, outlines, standing));
  const listeners = room.listeners?.filter(({ position }) => rooms.some((area) => insidePolygon(area.polygon, position.x, position.z)));
  const drawn: DrawnRoom = { ...room, rooms, objects, ...(listeners ? { listeners } : {}), box: boxAround(held, room.bounds) };
  derived.set(room, { key, drawn });
  return drawn;
}
