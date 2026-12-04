# Rooms in Stage

Stage can draw a private room model instead of the generic venue. Room data lives in
`config/stage-room.json`, served through the same
authenticated API as the lighting controls. It is not part of a public source
checkout.

Room geometry changes the preview and the room form of the Spatial effects, which
sample each light's bound position in metres. It does not move fixtures in the
engine's Rig plot, alter any other effect or arm outputs.

A model may hold a whole home. Stage draws the rooms the rig stands in, by itself; the stored
model stays whole, and `GET`, `PUT` and the download carry what was stored
(`src/shared/rig-rooms.ts`).

## Import or update a room

1. Open Rig → Room and expand **Room**.
2. Use **Download room JSON** before replacing an existing room or its saved positions.
3. Use **Choose room JSON**, then **Use** followed by the room's name: this replaces the stored room at once. Change single light positions afterwards under **Light positions** and save each with **Save position**.
4. If the revision changed, use **Reload room** before retrying.

The JSON format is defined by [room-scene.ts](../src/shared/room-scene.ts).

Models accept up to 128 room polygons and 4,096 bindings, with up to 128 vertices per
polygon and 8,192 total source references. A request carries at most
12 MiB of JSON. External asset URLs, scripts and unrecognised fields are rejected.

Preview aiming uses `lightTarget`. Physical positions, output addressing and effect sampling remain unchanged.

Furniture rendering uses `lightBindingId`, `lightTint` and `lightAfterglow`. All three are
preview rendering only and never move or change an output fixture.

## API and concurrent changes

Read `/api/stage/room` before using `PUT /api/stage/room` to replace the model or `DELETE /api/stage/room` to return to the generic venue.

Both require `If-Match` with the revision from
GET: missing revisions return 428; an intervening edit returns 412. Reload and
review that edit before replacing it. Failed validation or disk writes preserve
the previously loaded model.

Stage brightness and beam shapes use the estimates in [emission.ts](../src/shared/emission.ts).
These are preview calculations, not measurements of installed lamps.
