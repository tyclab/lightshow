import { buildRig, rigSignature } from '../../src/shared/rig.ts';
import { drawnRoom, lightPlaces } from '../../src/shared/rig-rooms.ts';
import { placeRig, roomRig } from './world.js';

// What the pooled scene (scene-pool.js) was last handed: a return to the view with nothing changed hands it the same again (scene.js setRig, setRoom).
const kept = { rig: { deps: null }, drawn: { deps: null }, placed: { deps: null } };
function keep(slot, deps, make) {
  const held = kept[slot];
  if (!held.deps || deps.some((value, i) => !Object.is(value, held.deps[i]))) {
    held.value = make();
    held.deps = deps;
  }
  return held.value;
}

/** `{ rig, drawn, placed }` for this patch and the stored room: the same objects while nothing they are built from changed. */
export function keptRig(fixtures, profiles, room) {
  // A profile refresh can change cells under one ID; room bindings resolve through the ids (space.ts).
  const ids = fixtures.map((f) => f.id).join(',');
  const rig = keep('rig', [rigSignature(fixtures), ids, profiles], () => buildRig(fixtures, (f) => profiles[f.profileId] || null));
  // The room every stage draws and places its lights in, the rooms the rig stands in (rig-rooms.ts): derived here once, so the two cannot differ.
  const drawn = keep('drawn', [rig, room], () => (room ? drawnRoom(room, lightPlaces(rig, room)) : null));
  const placed = keep('placed', [rig, drawn, fixtures, profiles], () => (drawn ? roomRig(fixtures, rig, drawn, profiles) : placeRig(fixtures, profiles, rig)));
  return { rig, drawn, placed };
}
