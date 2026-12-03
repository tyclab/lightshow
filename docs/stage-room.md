# Rooms in Stage

Stage can draw a private room model instead of the generic venue. Room data lives in
`config/stage-room.json`, served through the same
authenticated API as the lighting controls. It is not part of a public source
checkout.

Room geometry changes the preview and the room form of the Spatial effects, which
sample each light's bound position in metres. It does not move fixtures in the
engine's Rig plot, alter any other effect or arm outputs.

A fixture without a binding keeps its Rig plot position scaled into the room
(`plotPosition` in `src/shared/space.ts`: plot x and y percent of the
room's width and depth, height percent of its height).
One output unit can have several visual bindings when a shared channel drives
several physical lights. `unit` is the zero-based light/cell within a fixture,
not a DMX channel or an index in the entire rig. On a panel whose grid has places
without a cell (a WLED read with its ledmap), `unit` counts the cells there are, in
row-major order, not the grid's places.

## Which rooms Stage draws

A model may hold a whole home. Stage draws the rooms the rig stands in, by itself; the stored
model stays whole, and `GET`, `PUT` and the download carry what was stored
(`src/shared/rig-rooms.ts`).

- A room is drawn when a light stands inside its polygon: a binding of a patched light at its
  `position` (a strip in every room its `path` runs through), or a fixture on the Rig plot that no
  binding names, where its plot position falls. A light outside every polygon, such as one hung in
  the line of a wall, makes no room drawn.
- An object is drawn when it belongs to a drawn room: at the point where its box, seen from above,
  comes nearest that room's polygon, no other room is nearer. Furniture belongs to the room it
  stands in, a wall to each room it bounds, a wall or a door between two rooms to both.
- The other rooms and their objects are not drawn, stop no light and take none. The cameras fit
  the box around the drawn polygons, and eye level stands behind the first listener in a drawn room.
- A model without rooms, or whose rooms hold no light, is drawn whole in its `bounds`.

## Room format

Version 1 uses metres and radians (`src/shared/room-scene.ts`). The floor is centred on the origin: `x` is
left/right, `y` is height, and `z` is floor depth. Apply the same transform to
walls, furniture and fixture positions when exporting a floor plan. A source's
revision and measurement confidence can be retained in the model.

```json
{
  "version": 1,
  "name": "Example room",
  "source": { "name": "Room survey", "revision": "1", "confidence": "estimated" },
  "bounds": { "width": 6, "depth": 4, "height": 3 },
  "rooms": [{
    "id": "main", "label": "Main room",
    "polygon": [[-3, -2], [3, -2], [3, 2], [-3, 2]],
    "color": "#9a8a78", "ceiling": "#e8e8e8",
    "floorPattern": { "kind": "planks", "width": 0.0615, "length": 0.45, "lengthSpread": 0.055,
      "angle": 90, "bond": "random", "tone": 0.17, "grain": 0.15, "joint": 0.4, "jointWidth": 0.0006 }
  }],
  "objects": [{
    "id": "back-wall", "kind": "box", "role": "wall",
    "position": { "x": 0, "y": 1.5, "z": -2 },
    "size": { "x": 6, "y": 3, "z": 0.1 }
  }],
  "bindings": [{
    "id": "lamp", "fixtureId": 17, "unit": 0,
    "position": { "x": -1, "y": 2.2, "z": 0 },
    "confidence": "estimated"
  }]
}
```

Objects are `box`, `cylinder`, `prism` or `mesh`, with role `wall`, `furniture` or `screen`.
A `screen` shows the picture while a sender paints it; a screen with
`picture: false` stays a dark screen.
Position is the object's centre; size is its local width, height and depth.
Optional `rotation` contains `x`, `y`, `z` Euler angles in radians. A cylinder's
local axis is Y; X/Z sizes are diameters. A prism also needs a local X/Z polygon
within its width/depth. Room polygons use world X/Z coordinates. Colours are
optional `#RRGGBB` values: an object's `color`, a room's `color` for its floor and its
`ceiling` for its ceiling. IDs must be unique within each collection.
Objects may set `opacity` from 0 (invisible) to 1 (opaque).

A room's optional `floorPattern` lays its floor as boards or tiles, with its `color` their
mean. `kind` is `planks`, `tiles` or `deck`; `width` and `length` are a piece's size across and along in
metres, `lengthSpread` how far each end joint moves either way at random, `angle` the degrees
from x toward z the pieces' length runs at, `bond` the share of a length each row is shifted by
(0–1) or `random`, `origin` the [x, z] a piece's corner lies on, `tone` the spread of the pieces'
light (a share of the mean), `grain` their streaks, and `jointWidth` (metres) and `joint` (a share
of the mean, up to 3) the joints between them.

A `mesh` contains `mesh: { vertices: [[x, y, z], ...], triangles: [[i, j, k], ...] }`.
Vertices are normalized local coordinates in −0.5…0.5, scaled by the object's
`size`, then rotated and placed at `position`. Triangle indices are zero-based and must refer to
three different existing vertices enclosing a nonzero area. Meshes support furniture and walls;
screen meshes are not accepted.

A physical light driven by several output units can use `aggregation: "weightedMean"`
and `sources: [{ "fixtureId": 17, "unit": 0, "weight": 1 }, ...]` instead of
`fixtureId`/`unit`. Weights must be positive and their sum finite; a binding accepts up
to 64 unique source units.

A room binding may include a surveyed `path` of 2–128 points in room metres, the run of a
strip. Room imports accept at most
8192 strip edges and reject zero-length edges and paths outside the room bounds.

A binding's optional `lightTarget: { x, y, z }` aims its preview at a lit surface.
It uses the room coordinate frame and must differ from the emitter (the path
midpoint for strips). Optional `lightTargetConfidence` is `estimated` or
`measured`. Physical positions, output addressing and effect sampling remain unchanged.

A furniture object may set `lightBindingId` to an existing binding ID: Stage draws that
binding's light on the object in place of a separate marker. Such an object can also set
`lightTint: "#c4dbea"`, the colour of a translucent shell around its light, and
`lightAfterglow: "#2a6040"`, the own light of a glow-in-the-dark material. All three are
preview rendering only and never move or change an output fixture.

Optional `anchors` name points effects can start from, such as speakers:
`[{ "id": "speakerLeft", "position": { "x": -1.5, "y": 1, "z": -1.5 } }]`. Optional
`listeners` are listening positions with a facing in degrees, seen from above: 0 looks
toward −z (the top of the Rig plot) and 90 toward +x:
`[{ "id": "desk", "position": { "x": 0, "y": 1.15, "z": 0 }, "facingDeg": 0 }]`.
Both stay inside the room bounds; a room holds up to 32 anchors and 8 listeners, and their
IDs must be unique across the whole room.

Models accept up to 128 room polygons and 4,096 bindings, with up to 128 vertices per
polygon and 8,192 total source references. A request carries at most
12 MiB of JSON. External asset URLs, scripts and unrecognised fields are rejected.

## Lumen and beam figures

Stage draws a light by its lumen at full white. A fixture's own figure comes first: the **Lumen** of its light shape (`emission.lumen`, set in
the fixture inspector) is what the whole fixture gives at full white, for any output.
Without one, a Hue lamp takes the row of the product its bridge names, and a lamp no row names
counts as the E27 bulb (`HUE_LUMEN` in `src/shared/emission.ts`). The rows are the maker's figures at 4000 K (its product pages, and the EU
product registry EPREL where a lamp is entered there):

| Product name holds | Lumen | Per metre of run | From |
|---|---|---|---|
| gradient tube | 1800 | 1300 | the large tube, 1,800 lm over 1.377 m; the compact one gives 1,540 lm over 0.877 m |
| play gradient lightstrip | 1100 | 430 | 1,100 lm whatever the size; per metre the 65 inch strip's 2.54 m (55 inch 2.165 m, 75 inch 3.04 m) |
| gradient lightstrip | 1800 | 900 | the 2 m strip |
| lightstrip | 1600 | 800 | Lightstrip Plus, the 2 m base; its later model gives 1,700 lm |
| Centris ceiling | 2500 | | the panel of the three-spot bar: the fixture's 3,550 lm less three 350 lm spots |
| spot, GU10 | 350 | | the 5.7 W colour GU10 (EPREL 1508900); the 4.2 W lamp of 2024 gives 400 lm (EPREL 1805047) |
| candle | 470 | | the E14 candle (EPREL 1522893) |
| Play | 500 | | the Play light bar |
| Go table | 530 | | the Go portable table lamp |
| Go | 300 | | the first Go; its second model gives 530 lm |
| any other | 806 | | the E27 bulb, all round (EPREL 1522885) |

The registry gives a beam angle for directional lamps only. Hue's GU10 has 43° (the 5.7 W
colour lamp, 570 cd on its axis; EPREL 1508900 and 387862), which is the spread a spot is
drawn with; the white ambiance GU10 has 42° (EPREL 391948) and the 4.2 W colour lamp 40°. The
120° of a pendant, a ceiling fitting or a Centris ceiling panel, the 90° of a wall fitting and
the 55° of spots combined on one channel are assumptions, as is the 484 lm a metre
of a strip that is not Hue.

A pixel's 4.1 lm (`PIXEL_LUMEN`) is a
WS2812B's at full white, from the luminous intensity Worldsemi's datasheets give each colour: the
original sheet red 390–420, green 660–720 and blue 180–200 mcd, the V5 sheet at 12 mA red
300/310/500, green 600/780/1000 and blue 200/215/300 mcd (min/typical/max). A Lambertian emitter
gives π times its axial intensity, Φ = π·ΣIv: 4.1 lm at the V5 sheet's typical figures, 3.5 to
5.7 lm over its range. It stays an estimate, since neither sheet states the viewing angle.

## API and concurrent changes

`GET /api/stage/room` returns `{ ok, room, revision }`. With no imported model,
`room` is `null` and `revision` is `empty`. GET supports `If-None-Match` and 304
responses, so clients can check for updates without downloading unchanged
geometry.

`PUT /api/stage/room` accepts the room object above. `DELETE /api/stage/room`
returns to the generic venue. Both require `If-Match` with the revision from
GET: missing revisions return 428; an intervening edit returns 412. Reload and
review that edit before replacing it. Failed validation or disk writes preserve
the previously loaded model.

`GET /api/stage/room/report` returns `{ ok, revision, units, unbound, shared, far }`:
the units without a binding, the ones several bindings share, and the bound
ones more than a metre from their plot position.
