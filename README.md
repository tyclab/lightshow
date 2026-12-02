# TycStation Lightshow

Lighting controller for Art-Net, sACN, WLED/DDP, OpenRGB and Philips Hue
Entertainment. Control it from the browser, MIDI or REST.
Manual looks, effects, pads and sequences work without Python; the live input,
which the auto show and reactive effects follow, runs a Python with the packages
in `requirements.txt`.

[TycStation Lightshow](https://github.com/tyclab/lightshow) builds on
[LightD31’s ArtNet Lightshow](https://github.com/LightD31/artnet-lightshow) under
the [MIT license](LICENSE) and is developed independently. Upstream is no
longer tracked; an upstream release is not a TycStation Lightshow release.

## Signal flow

```mermaid
flowchart LR
  Controls[Browser / MIDI / REST] --> Server[Server state and validation]
  Audio[Live input: loopback or line-in] --> Analysis[Python live analysis]
  Analysis --> Show[Auto show by ear and effect inputs]
  Analysis --> Clock[Musical clock]
  Analysis -->|Samples, while a page subscribes| Samples[Read-only samples topic]
  Samples --> LivePage[Party Visuals live-audio page]
  LivePage --> Screen
  Screen[Browser visualizer canvas: Music Assistant or live-audio page] --> Pixels[Authenticated pixel input / temporary ownership]
  Pixels --> Engine
  Clock --> Engine[Engine renderer / blackout / flash limits]
  Server --> Engine
  Show --> Engine
  Engine --> Preview[Browser preview]
  HueMap[Hue channels / segment members / ordered fixture units] --> Room[Private room export]
  Paths[Surveyed strip paths / corners / LED spans] --> Room
  Room --> RoomAPI[Authenticated Stage room import]
  RoomAPI --> Preview
  RoomAPI --> Space[Unit space: metres per light / plot fallback]
  Space --> Engine
  Space --> Preview
  Engine --> Guard[Output arming / transport gates]
  Guard --> Outputs[Art-Net / sACN / DDP / OpenRGB / Hue]
```

## Setup and deployment

### Source checkout

Use Node.js 24 LTS or newer.

```bash
npm ci
npm start
```

Open **http://localhost:3000**. `npm start` builds the browser client and starts
the server under its supervisor. Set the rig up in Rig, Music and Settings.

The server always starts **disarmed**, including after a crash or restart.
It also starts with the programme stopped, Blackout off and no held picture or pad
leases: a disarmed start is already dark. Use the global header on any tab or the versioned
`/api/control` endpoint when the rig should transmit. Arming does not start the programme.

`--no-supervisor` disables the built-in process supervisor.
`LIGHTSHOW_DATA_DIR` overrides the data location.

The rebrand preserves existing data paths, `LIGHTSHOW_*` environment variables,
browser storage keys, API/authentication headers and Hue registration names.
Existing shows, pairings and integrations continue to
use those identifiers; no manual data migration is required.

### Network access

The default bind is `127.0.0.1:3000`. To use another device:

1. In Settings → System → Server & access, generate an access token and apply it.
2. Set the bind address to `0.0.0.0`, apply, and restart.
3. Visit `http://<server>:3000/?token=<token>` once per browser, or enter the
   token in the access prompt. The browser saves it and removes it from the URL.

A non-loopback bind without a token is rejected both when saving and at
startup. Give integrations the same token in `X-Lightshow-Token`; REST also
accepts `?token=`. Configure **Public URL** when accessing through a custom
hostname or reverse proxy. Cross-origin requests and unrecognised hostnames
are rejected.

An authenticated reverse proxy may overwrite `X-Lightshow-Token` on HTTP and
Socket.IO traffic. Restrict the backend to the proxy and authorised
integrations; forwarded usernames alone do not authenticate a client.

### Under a path prefix

The page addresses its server relative to its own address: its files, `api/`,
`socket.io/`, the service worker and the manifest. A reverse proxy can therefore
publish the app under a path such as `https://example.org/tools/lightshow/`,
with no setting here, when it:

- strips the prefix before forwarding, since the server always answers at its root;
- passes WebSocket upgrades for `socket.io/`;
- opens the app with the trailing slash (`/tools/lightshow/`, not `/tools/lightshow`);
- sends a `Host` the server answers to (its own address or the **Public URL**'s
  host);
- passes the browser's `Origin` unchanged. A proxy that sets `Host` to the
  server's own address reports the host the browser reached in
  `X-Forwarded-Host` (its first value counts), and the cross-origin check then
  takes an `Origin` naming either. A proxy that overwrites `Origin` switches that
  check off for everything it forwards. `X-Forwarded-Host` never satisfies the
  `Host` check, which guards against DNS rebinding.

The service worker's scope is then the prefix, so it never answers for the page
that frames the app. Served at the root, every address is the same as before.

### Upgrade and rollback

Stop the service and copy the **entire config directory** before upgrading:
settings, patch, profiles, cues, MIDI bindings, effects, palettes, pads and
sequences. For the default source-checkout location:

```bash
cp -a config config.pre-engine
```

Use the actual `LIGHTSHOW_CONFIG_DIR` or `LIGHTSHOW_DATA_DIR` when it differs.
Preserve the matching application revision as well. Update through
the installation's normal release/service path; for a checkout, install the
locked dependencies with `npm ci` and rebuild with `npm run build:client`.
Restart, run preflight, check `/api/health`, and verify the preview while
outputs remain disarmed.

**Before rolling back to a pre-engine build, stop the server and restore its
matching copy of `config/`.** Newer builds migrate or write versioned preset,
pad and sequence data; older builds must not be pointed at those changed
files. Keep the newer config separately if returning to the newer build later.

### Service operation

The built-in supervisor restarts a crashed or unresponsive server. Heartbeats
arrive every second; the timeout is 15 seconds, or 60 during startup. Restart
backoff is 0.5, 1, 2, 5 and 10 seconds; three failures before startup complete
stop retries. Configuration failures exit 78; requested restarts exit 75.

Every start, supervised or not, restores the saved look from `config/look.json`
(written when the look changes). Active energy effects and Blackout are not restored, the
programme comes back stopped, and every start remains disarmed.

For an external service manager that owns restarts, run:

```bash
node server.js --no-supervisor
```

`LIGHTSHOW_SUPERVISOR=0` has the same effect. Without the built-in supervisor,
restart the process through the service manager; `/api/server/restart`
returns 409.

## Views and controls

For a live session, configure the fixtures and their positions in Rig, then
run the night from Show: the room in 3D as the rig paints it, the effects under
it, and the switches that matter along the top — armed or not, what paints the
room (the effects or the visualizer picture), the auto show on or off,
blackout and the master. Choose the main effect from the searchable, scrolling grid
under the stage. It is one list: with the search empty the quick deck leads it (the favourites starred in
Effect settings, the presets saved here, then the party looks), then the rest A to Z, each effect once: tiles with the effect's symbol beside its name, one to five side by side as the card's width and the text
size allow, each with its description as a tooltip and ⚡ on a rapid-flashing effect. Tiles that
share a name add a second line that tells them apart: the family (Spatial, Party Looks, …),
**Classic** for a classic pattern or **Saved preset**. The count stands in the card's title row,
and the chosen effect beside the search: **Current effect**
while the show plays and is not frozen, otherwise **Selected effect** with a line saying when it
plays (after Resume, or when the show plays; stopped and disarmed, that the preview shows it and Play
sends it). While the Auto show plays by ear (the live
director), a look picked by hand holds until the first bar half a minute after the last pick,
and the box says **Auto holds the picked look** meanwhile (`live.director.holding` in the state).
Under the **Visualizer** source the box
is one sentence with nothing to choose, the picture arriving or not, with an amber line while it
cannot paint; the list returns when **Effects** is chosen in the header. Under **Squid**, and under
**Effects** for Stems in Space with nothing to follow, the amber line sits above the list
([Unmet picture source](#unmet-picture-source)). The list does not offer the
utility effects (the strobes, Blinder, UV Wash, Kill, Glow and the strobe overlays): pads, cues,
sequences, the API and Effect settings keep them, and one that plays is still named. With an
Audio-reactive effect selected, playing, frozen or stopped, its Active and Mellow looks and its colour
wells sit between the search and the list. **E** on any view opens Show with the search ready,
except while typing in a field, under a dialog or while the box offers nothing to choose. A cue row under the stage recalls a saved
cue as the Cues card does (the current Background stays) or saves the look on stage as a new
cue under a name. The right column holds **Palettes** (the selected palette named over a
searchable list, two columns where they stay readable; the palette picked there is the show's:
every effect plays it, through each change of effect and each look of the auto show, until another
is picked or the list's first row, **Each effect's own colours**, takes it off; a colour changed
on the wheel makes the colours in play the show's palette too), **Edit colours**, one button that folds
the colour wheel and the colour order together (folded until it is opened; this browser
remembers it; opened, it lengthens the page by its own height: the palettes keep theirs,
Background moves down and the effects list takes the added height), and Background. An effect with a palette per band (a Disco) keeps its Bands card
there, with **Play the bands** while the show's palette plays over them. Show scales with the window: once the view is 68.75em wide (962.5 CSS px in the
app's 14px font) it has two columns as tall as the window; of the height the floors leave, the
stage takes one part and the effects list two, and the palette list what the right column leaves.
The floors: the stage at least 15rem and a third of its own width, each list four rows of tiles;
when they do not fit, the page scrolls. On a phone, in one column, the order is Stage, Effects,
Palettes, Edit colours, Background, the stage and the effects list each two fifths of the
window. The stage opens in **3D room**, with **2D plot** available beside it. If the browser takes
the 3D room's graphics away, the stage shows the 2D plot and says so; a reload brings the room back. Stop controls remain
under the stage when pads are playing.
Effect settings holds the full catalogue and mapping controls, the effect editor with a stage of its own
that draws the open draft, and the saved cues to rename, overwrite or delete; Perform is the tablet surface for
pads, strobes, the Matrix board and the tempo (typed, −1 and +1, ½ and ×2, the beat division); Sequence arranges clips or runs a playlist; Stage shows the
rig in 3D with its room bindings. Arming is a separate action
from preparing or previewing a look. Stage and the fixture plot draw the server's feed, so they move only
while the show plays: the header's **Play** starts it for every page at once, and **Stop**, a stop from
another client or the idle stop stills every page; a reload changes nothing. Disarmed they say **Preview
(disarmed)** and draw what arming would send, nothing reaching the rig. With nothing playing (no programme,
pad, held energy effect, Identify or Freeze) a note over the 3D stage and under the plot says the show is
stopped and that **Play**, in the header, starts it; choosing an effect then starts nothing. Armed they say
**Live output**. **Blackout** outranks the rest, armed or not, with a note over the 3D stage and under the
plot that points to **Restore** in the header.
A disarmed page nobody touches for `outputs.idleStopMin` minutes (60; Settings → Show, **Stop an
Unattended Show**) lets its DMX and picture feeds go: every view that draws a stage says **Preview paused
after 60 minutes without input.** over the stage, the stage draws its lights off under **Preview paused**,
and **Resume preview**, in the toolbar where Pause preview stands, brings the feeds back and
starts nothing; neither the toolbar nor the stage moves. Arming resumes it too; armed, a page never pauses.
**Pause preview**, in the stage's toolbar in 3D and 2D while it draws the disarmed preview, does the
same at once and says **Preview paused.**: only this page stops drawing; the show, Freeze, Blackout, Arm
and other pages are as they were, and nothing is sent. It works with the idle stop at `0`, and a reload
draws the preview again. The
server stops a disarmed show nobody attends after the same minutes (see
[Home Assistant integration surface](#home-assistant-integration-surface)).

The sticky header is one row on a desktop (two on a phone, 1000 px and narrower) and
the same on every view, including while scrolling through Show:

```text
[mark] [Effects | Visualizer | Squid]  [Auto show Off ○] [▶ Play] [Blackout] [Arm]  Master ━━●━ 100% (Resume)  [● 120 BPM Online] [⋮]
```

- **Picture source** comes first: **Effects**, **Visualizer** and **Squid** (offered once the
  rig has an LED panel; see [Squid picture](#squid-picture)), each as wide as its name. Each segment only chooses what
  paints the room: another source is one tap away, and the chosen one names no effect and
  opens nothing; its tooltip says what it paints with. The main effect is chosen in Show's
  effects list (**E** on any view). A source that cannot paint is never masked by the main
  effect: the units it owns go dark while the show plays, and the chosen segment turns amber
  with the reason as its tooltip ("Visualizer: no picture sender since 21:03:12", "Squid: no
  LED panel"); Show's Effects card and the stage say it too. See
  [Unmet picture source](#unmet-picture-source).
- **Auto show** is one switch, on exactly while the Auto show is the programme. Off
  goes back to the selected picture. Switching never starts or stops playback: playing,
  the new programme takes over in one go (a sequence lets its held picture go; it plays
  from the top next time); stopped, it stays stopped. Pads, a held energy effect,
  Freeze, Blackout and Arm stay as they are. Switching on while a programme plays needs
  a listening live input, or it is refused and nothing changes;
  stopped, the switch turns on and Play says what is missing. Below 1366 px wide the
  switch drops its On/Off word (the knob shows it); on a phone it reads **Auto** over the knob.
- **Play** is one button. It reads **■ Stop** whenever Stop would clear something: a
  programme playing, a paused sequence timeline, or pads (a held energy effect,
  Identify) over a stopped programme, where its name is **Stop and clear pads**. Stop
  ends the programme and clears the pads. Otherwise it reads **▶ Play** and its name says
  what it starts: **Play selected picture**, **Play Auto show** or **Play sequence**
  with the loaded sequence's name. A sequence is chosen in the Sequence view, not here; a
  programme that cannot start (no sequence loaded, no listening live input) is
  refused with the reason.
- **Resume** shows only while the picture is frozen, after the master (`(Resume)` above),
  where its appearing moves nothing (on a phone the end of the second row stays free
  for it); Freeze's button is on Perform, beside Tap (**Freeze**, reading **Resume**
  while frozen), and Freeze is also an `/api/control` action (Home Assistant, the API).
  **Blackout/Restore** and
  **Arm/Disarm** keep their own 44 px buttons at fixed places. Armed shows on the button itself: filled red, **● Armed**
  over **Disarm**; so does Blackout, filled red as well: **● Blackout** over **Restore**
  (below 1280 px wide the dot drops, so the word fits).
  **Arm** asks for the photosensitivity acknowledgement every time
  (see [Safety](#safety)); **Disarm** asks nothing.
- **Master** is the slider and its value.
- The **status chip** shows the BPM and the connection without a tap (on a phone
  the dot alone says Online); pressing it shows the show's state and the Energy,
  Strobes, Flash, Auto, Hue and Online pills. A bridge held by another app also
  shows on the chip as **Hue busy**.
- **⋮** holds this device's Theme, Keep awake and Full screen.

A refused or unacknowledged control shows once as a toast with **Refresh** and
clears when a later control change applies. Disarm ends the physical streams and
clears voices; it preserves programme playback, Freeze and Blackout. Re-arming
reveals the current picture.

**Audition effects** in Stage or the fixture plot plays any current or saved effect
against a deterministic 124 BPM demo: build, drop, breakdown and groove, with
synthetic beat, bass, mid and high levels. Pause, restart or scrub the demo; switch
Stage between **3D room** and **2D plot** to inspect the same moment. These are
simulated audio levels, so no music file or audio input is required. The audition
uses its own palette and transport under the live master and draws
each light as it emits, a dimmer channel's level times the emitters. It sends no look, engine, room or output
commands. It runs only while the outputs are disarmed, so rapid effects audition
without a question. Arming ends the audition. In the
editor on Effect settings, the open draft plays on a stage of its own on the same demo beat, with the live
colours and the look's flash limit, while the outputs are disarmed, the show stopped or playing; armed, under
Blackout or with the preview paused that stage is drawn as everywhere else, and Freeze holds the draft's frame.
It never gives the photosensitivity acknowledgement. **Hold on live rig** is the separate live voice control.

```mermaid
flowchart LR
  Demo[Local demo timeline] --> Audio[Typed audio and section source]
  Draft[Audition effect or edited draft] --> Preview[Browser preview sampler]
  Audio --> Preview
  Rig[Read-only patch and room] --> Preview
  Preview --> Room[3D room]
  Preview --> Plot[2D plot]
```
Import a private floor model and place its lights with the
[Stage room controls](docs/stage-room.md). Room geometry affects the preview and the
room form of the [Spatial effects](#spatial-effects); every other effect still reads the Rig
plot. Private room imports also accept bounded
inline triangle meshes for detailed objects; their shape and surface colour affect
only the preview. Furniture objects can reference an existing room light binding with
`lightBindingId`, so their surface emits its live RGB instead of a separate marker. Optional
`lightTint` models a translucent material colour, which also filters the light the room gets
from it, and `lightAfterglow` a glow-in-the-dark material's own light; neither changes
physical outputs.
Surveyed strip paths render as continuous
runs with their original corners and per-section colours; moving a strip moves the whole path.
Bindings can also carry a `lightTarget` in room metres, with optional
`lightTargetConfidence` (`estimated` or `measured`). It aims the preview from the
physical emitter toward the lit surface, overriding the fixture's pan and tilt
in that room. A strip uses its path midpoint to aim the run. Targets do not move
the emitter or change output/effect coordinates; the first wall or opaque furniture
surface stops the beam. Keep photo-derived targets marked estimated.

In a room, Stage draws every light at its physical size: a bulb about 7 cm across, a strip
1.4 cm thick, each pixel of a cell map 0.4 of its pitch (a 288-pixel cube is 288 small
emitters, not one marker). A fixture placed on the Rig plot that no binding names is drawn
where the effects sample it, its plot position scaled into the room, and stays listed for a
room position; with an explicit cell map it stands in a dark, see-through body spanning its
pixels, since the room has no object for it. A fixture with no position anywhere is not drawn. The room's
surfaces shade under a dim fill, the same whatever the outputs do. What a light gives the room
is drawn where the light is: its own glow, the room objects that are the light, and one pool
where its light lands, drawn by the lux it throws there as that surface's colour reflects it
(light adds as light, and a pool past white keeps its hue): a beam's where it is aimed, any other
light's on the surface it is aimed at or on the floor under it
([the rule](docs/stage-room.md)). A beam's haze stops at the walls, the floor and the ceiling,
as its light does. Light on a wall shows from that wall's side only; light on the ceiling,
which is never drawn, shows from above too. **Eye level** stands 1.5 m behind the room's first listener (or at its front
edge) at 1.6 m; a double-click turns the view around the point under the pointer, and a
right-drag or two fingers pan within the room.

To run reactive effects, configure and enable live input in Music → Live input, select
Reactive in Perform's Audio panel, and choose a Disco or Audio-reactive preset in
Effects. Check the meters and preview before arming. Expand Audio response to
adjust Party sensitivity, threshold, envelope and brightness, or the
Entertainment trigger threshold. These settings apply globally and are saved by
Apply.

For a reusable sequence, create it in Sequence, open Edit, add lanes and clips,
then Save it to the shelf. Playing or editing a loaded sequence does not save
it to the shelf; the editor document is kept in a recovery file instead, and
Undo/Redo step through its edits. Capture a range as a pattern to reuse it in
another sequence or assign it to a pad; Perform is the live control surface for
those pads. Starter playlists and generator builds an editable playlist from a
starter set or the effect library and previews it before replacing the editor
document. Show audio and pads stores the current audio response and pad deck
with the loaded show; Pad layouts saves named decks and remaps their fixture
targets onto another rig order.

Perform also offers tempo capture from live audio, half and double tempo, live
tempo and brightness automation; the colours of a selected Audio-reactive look are in Show's Effects box.
Fire and Ice are slow, strobe-free Party looks.

The effect catalogue and show workflows cover the Party & Disco and the
Entertainment scope. The detailed fields below describe the data contract as
well as the browser controls. See [feature coverage](docs/feature-coverage.md)
for deliberate scope decisions and the fork policy.
[Effects v2](docs/effects-v2.md) records the spatial framework and compatibility
decisions. The Effect settings view lists every current look in one tagged list (see
[Effects catalogue and tags](#effects-catalogue-and-tags)); old effect and palette
ids remain available to saved shows and integrations.

An **effect** draws the lights. A **look** combines the base effect, colours and fixture
settings. A **pattern** is a reusable sequence of clips. Favourites are quick access
to effects; pad banks launch effects or patterns over the look.

| View | Shortcut | Purpose |
|------|----------|---------|
| Show | 1 | The room in 3D and the looks beside it |
| Perform | 3 | Pads and Matrix, transport, strobe, tap, colours and the picture's colour grade |
| Rig | 7 | **Plan & patch** (the plan, the patch and the fixture inspector), **Room** (the rendered rig in 3D: import a room and bind its lights; **4** opens it), **Profiles**, **Outputs** (Art-Net, sACN, WLED, DDP, OpenRGB, Hue and the hardware limits) |
| Effect settings | 2 | **Effects** (the catalogue and the editor, whose own stage draws the open draft) and **Cues** (rename, overwrite or delete a saved cue; Show recalls and saves) |
| Sequence | 6 | Create/load sequences and select the loaded one as the programme; timeline tools and recording; lanes, clips and patterns behind Edit |
| Music | 8 | **Live input** (device, source, room latency, its Python, and what it hears now) and **Auto show** (what the Auto show does by ear: playing, idle, or waiting for the live input, and three switches for what it changes: effects, colours and accents; **5** opens it) |
| Settings | 9 | **Show** (an unattended show's stop, the flash limit, Hue's flash), **MIDI**, **Check** (the pre-show check, the DMX monitor and the log; **0** opens it), **System** (engine and server access) |

The strip under the header has two tabs, **Show** and **Perform**, and a **Setup** menu with the
other five views in three groups: **Rig** (Rig), **Content** (Effect settings, Sequence) and
**System** (Music, Settings). Setup names the view it has open (**Setup · Rig**). A dot on Setup,
visible with the menu closed, and on its Music entry (which then reads **Auto show running**)
says that the Auto show is playing by ear. A view with panels opens the one last used, the first
one the first time; each view keeps its digit and its hash, and so do the three former views that
are panels now: **4** and `#stage` open Rig's Room, **5** and `#auto` Music's Auto show, **0** and
`#preflight` Settings' Check, whichever panel that view last showed.

A fixture's **Group**, **Override** and **Off** are in Rig's inspector, beside Identify: select
the fixture on the plan or in the patch. Override holds it on the channels under the button
whatever the show plays; Off keeps it dark and keeps an override under it; Clear leaves it to
the show.

The global controls and the picture source appear once in the app header,
including setup views; choosing a source or an effect never starts the programme
or releases Freeze or Blackout.

The Sequence view chooses a sequence as the programme: load one there (saved or not) and
press **Select sequence**, under the transport; the header's Play then plays it. Selecting
loads nothing, so selecting again neither reloads nor restarts the sequence, and running
or stopped stays as it was; while no sequence is loaded there is nothing to select.
Replacing a loaded sequence with unsaved changes asks first; while a sequence plays or is
paused the server refuses to replace it and says so. Once a sequence is the programme,
**Use selected picture** goes back to the selected picture (so does the Auto show switch,
on and then off). Leaving a stopped sequence lets its held picture go without starting
anything. Both buttons and the line under them keep their places whatever the programme is.

Hashes open a view or one of its panels directly, such as `/#perform` or `/#rig/outputs`; an
address that names a panel wins over the one the view remembers.
Show opens by default. Old bookmarks open the place that holds them now: `#manual` Effect
settings, `#matrix` Perform's Matrix, `#stage` Rig's Room, `#auto` and `#timeline` Music's Auto
show, `#preflight` Settings' Check. The global header stays
in one place on every tab. Sequence tools retain timeline Pause and row navigation.
A paused timeline shows **Resume timeline** in Pause's place, on Perform and in Sequence;
it carries on from the held beat. The header keeps Stop while the timeline is paused.
The header's Resume releases only the picture hold.
The arrow keys, Home and End move between Show and Perform while a tab is focused. Enter, Space
or ↓ opens the Setup menu, the arrows, Home and End move in it, and Esc closes it.

Perform, Effect settings and the stage preview share the same status line:
main effect, sequence transport, visible voices and palette override. The
highlighted catalogue row, tagged **Main effect**, identifies it; a sequence or
voice may be above it. Perform and Effect settings list visible voices with individual Stop
buttons. Perform's **Stop pads** and Show's **Stop all voices** also clear
latched and off-bank effects; the programme plays on.

Pads with no custom label use the catalogue name. Once, hold and loop are distinct launch modes. The header's ⋮
selects theme, screen wake lock and fullscreen for the current device.

### Effects catalogue and tags

Effects opens on the deck: the starred favourites, the presets saved on this
server, then the party looks. Under it one list holds every current look and every
saved preset, A to Z by name; looks that share a name keep the order the server
sends them in. Each row carries the tags its code states: what the look reads, where
it draws, whose colours it plays and what it is for. A tag makes no claim about how
a look appears.

| Axis | Tag | The look… |
|------|-----|-----------|
| Reacts to | **Beat only** | follows the beat clock or the tempo, and no music or picture input |
| | **Static** | follows neither the beat nor any input: constant, or timed by a fixed rate of its own |
| | **Bands & drums** | follows stems, drum hits or frequency bands |
| | **Audio level** | follows the overall loudness |
| | **Song sections** | follows a song's sections or a build-up's progress |
| Surface | **Whole rig** | gives every light the same value at once |
| | **Room-placed** | is placed by room positions (Mapping: Through room) |
| | **Bars & panels** | draws cell by cell (a pixel effect) |
| Colour | **Own colours** | plays its own colours (white, UV, black or a palette of its own) instead of the look's |
| Use & safety | **Energy** | is an energy hold or a strobe voice over the running look |
| | **Rapid ⚡** | with the outputs armed, plays only after the photosensitivity acknowledgement |

A reaction also says where its input comes from: **track** (a song's sections and
stems: the demo track of an audition or the effect editor's stage sends them; the rig sends none, only a look's own
build-up span sets the progress, and otherwise the look runs on its clock) or **live**
(the Reactive audio mode with live input). The expression channel (`showDynamics`) is not counted as an input: only a
patch through the API sets it; when set it shapes many classic patterns and dims every
lamp look alike, and otherwise each of them sees the same resting values. A look laid out along
the Rig plot (every classic pattern that uses positions) carries no surface tag; a plot
variant's card reads **Across layout**. A badge's tooltip adds what a setting outside
the look changes: on Strobe, that the Ramp, Random and Burst functions follow the beat.

The chips under the search filter the deck and the list. Chips in one row (Reacts to,
Surface, Colour, Use & safety) show the looks that carry any of them; rows combine,
so a look must match every row that has a chip on. **Reactive** stands for the three
reactions. Each chip counts the looks it would show with the other rows as they are
and is disabled at zero; **Clear** turns every chip off. The search matches name,
description, id and family, and also the tag names, Reactive and the source marks.
The search stays above the list as it scrolls; the chips scroll with the page, and on
a phone they wrap under the search without scrolling sideways.

`src/shared/effects/tags.ts` holds the rules. A spec's kind and params decide its
tags, so a saved preset or an edited copy is tagged by what it now does (a Wash given
a bass beat accent becomes Bands & drums, live); the 59 classic patterns have no spec
and take theirs from a table in the same module. The server sends them on every
catalogue row and saved-preset summary as `tags` and, for a reaction, `via`.
MIDI's **Browse patterns** and **Browse effects**
lists are built from them: effects are the Energy looks, the bars' picture the Bars &
panels looks, patterns every other look; retired ids are in none.

### Spatial effects

The Effects list has one entry for each of the 39 spatial looks, over eleven
generators. Open an effect's editor to choose its
**Mapping** when its motion or selection uses positions:

- **Across layout** follows the Rig plot as a flat picture whose top is up. It
  needs no room setup.
- **Through room** follows physical positions, including depth, height and room
  anchors. Room bindings make the difference visible.

Wash, Breathe, strip-path/random stepping, technology/group zones, independent
random pixels and all-lamp strobing have no mapping switch: moving their positions
does not change the effect. The switch appears if edited settings make positions
matter. Every setting of the eleven generators and the strobe has a label, a range
and a place (`src/shared/effects/controls.ts`): each effect's own variables come
first (a wave's Shape, Heading, Width and Speed; a wall's Driven by, Length and
Direction), **Advanced** holds geometry, modulation and output settings, and a
setting the chosen shape does not read is hidden (a crossing wave shows no wall
length; a steady wash no depth). Switching a built-in's mapping makes that variant
ready to Play without saving a copy. Other draft edits are preserved and can be
auditioned or saved as usual.

There is no separate 2D/3D catalogue filter: the **Room-placed** tag marks the room
form, and a plot variant's card reads Across layout. Pads and sequence pickers also
offer one entry per look. Existing `v2.<name>.2d` and overlay ids, saved shows and aliases
keep their exact specs; a playing or pinned layout variant stays on the single
card. The Stage's **3D room / 2D plot** switch changes only the preview camera.

```mermaid
flowchart LR
  Look[One effect entry] --> Edit[Common controls]
  Edit --> Mapping{Uses positions?}
  Mapping -->|Yes| Choice[Across layout / Through room]
  Mapping -->|No| Shared[Same motion in either space]
  Edit --> Advanced[Geometry and modulation]
```

| Generator | What moves | Presets |
|-----------|------------|---------|
| Sweep | a plane through the room by azimuth and elevation (90° runs floor to ceiling): crest, line, comet, gradient or stripe, looping, bouncing or random | Groove Wave, Big Room Wave, Ascent, Double Wave, Swagger, Beat Accent Wash, Volume Gate Wash |
| Shell | rings from a speaker anchor, the listener, the centre or a random light, outward or inward, optionally twisted into a vortex, optionally with sparks in the last colour on each launch | Impact, Vortex, Speaker Shockwave |
| Orbit | a beam, sectors or a colour wheel turning round the listener from their facing | Rotation, Swirl, Beacon |
| Scatter | random places, fixtures and physical segments, optionally only on band hits | Scatter Strobe, Scatter Fade, Scatter Grow, Frequency Burst |
| Neural | bass, mids and highs placed by height, by distance from the speakers, by zone round the listener, as three level columns side by side, or bass thrown out from the middle with mids at both ends and highs scattered | Neural, Neural Distance |
| Wash | a steady colour or a shared breathing envelope | Wash, Breathe |
| Step | a pulse following an axis, each strip's cell order, height, listener azimuth or the patch order lamp by lamp | Chase, Path Runner, Surround |
| Zones | alternating, filling, covering in the next colour or swapping colours between sides, height bands, distances, stem regions, odd and even lamps, palette blocks, diagonals, corners, or halves that turn every other step | Zones, Surround Answer, Near and Far, Stems in Space |
| Noise | continuous clouds, aurora or flames sampled in space | Drifting Clouds, Aurora, Fire |
| Particles | soft objects and ballistic sparks, trails, falling drops and floor splashes | Light Orbs, Orb Collision, Fireworks, Rain |
| Globe | each light's own sphere: rings carry the spectrum (bass at the equator, highs at the poles) or the beat leaving the equator, lobes turn a quarter-beat step on every beat, and a bright spot in the ring's colour marks where they face | Globe Spectrum, Globe Pulse |

Globe reads each light as a sphere. Through the room, a light the Stage room places
as a solid (see [Room picture](#room-picture)) takes each bound cell's latitude from
its height over the bound cells' centre and its longitude round the vertical axis,
longitude 0 facing the listener; a cell of it no binding places takes its panel
latitude and its panel longitude turned as the bound cells are. Across the layout,
and for any other light, its panel rows are the rings (the top row at the top pole)
and its columns go once round. A lamp of one cell sits on the equator without lobes
or a spot. Three bands fill six rings: bass the two by the equator, mids the next two, highs the two by the poles. Live audio
sets them; without it the beat clock plays bass on every beat, mids on two and four
and highs on the off-beats. A pulse leaves the equator's rings on each beat, passes
the poles three quarters of a beat later and is as strong as the live level (full
without one). **Turn beats** is one turn round the axis; 0 holds the lobes and the
spot still. The live input is mono, so the turn follows the beat, not the stereo image.

Rising Wall fills from the floor with build-section progress. Falling Wall releases
that fill from ceiling to floor over one bar before a drop detonates into a shockwave,
fireworks or colliding orbs. On a build-up the live director plays Rising Wall once
over its own length; picked as a look or from a pad, Rising Wall starts again every
four bars without section progress and Falling Wall releases again on every bar line.
The live director and default pads use these spatial looks. Strobe overlays select all lights, steps, scattered
segments or zones over the underlying look. Popcorn is absent from the chooser; its
old ids resolve to Scatter Fade so saved sequences still load.
Automatic shows admit a spatial look after sampling it against the current room
geometry: two cycles with a fixed seed, every eighth beat. A look stays in when it
keeps at least a tenth of the fixtures lit on average and leaves no sampled all-dark
gap longer than one bar. Each fixture counts once, by the share of its cells lit from
a tenth of full level, so a large panel weighs as much as a single lamp. This is a
geometric coverage policy without audio, not a hardware limit or a guarantee for
every later random path. While checking, and when no look passes, automatic shows
use every look but the particle looks; manual selection remains available. Neural
looks stay manual choices.

Room coordinates are metres: **x** runs across the room, **y is height above the
floor**, and **z** runs along its depth. Vertical pixel surfaces must have room
bindings or per-cell height data; a flat plot alone cannot describe a hanging
curtain. A Sweep at 90° elevation climbs vertically. For a diagonal, set its
**From Point** and **To Point** (or named anchors), for example `(-2, 0.1, -2)`
to `(2, 2.5, 2)`. The crest travels through that line in all three dimensions;
Particles can use the same endpoints for an orb path. Choose points in your own
room's bounds. With Across layout, explicit points map continuously across the room's
width and depth: `plot x = 0.5 + x / width`, `plot row = 0.5 + z / depth`.
Named anchors use the nearest lamp's plot position. This floor projection omits
height on diagonal paths; when both endpoints project to one spot, height maps
from plot bottom to top (`plot row = 1 - y / room height`). Room mode retains all
three coordinates, including the diagonal's changing height. Fireworks use a
vertical 2D projection for an explicit launch point: X runs across the plot,
Y maps from bottom to top, and Z is ignored; named anchors keep their nearest
lamp's plot position.

Pixel addressing and effect selection are separate. Waves and particles sample
every addressable pixel. Scatter first balances occupied places, then fixtures,
then one physical segment within each chosen fixture. Its defaults use 1.5 m
places and 0.5 m segments: a keyboard or curtain does not receive thousands of
times the chances of a single lamp. **Selection: Lamps** flashes whole fixtures;
**Cells** restores independent random pixels and enables the old cluster-radius
control. New WLED imports default to **Pixels**; existing zone patches retain
their configured groups until explicitly repatched.

Unlit cells have zero RGB and zero brightness. Background defaults to off; an
explicit background has its own colour, independent of colour A. Rotation blends
its sector boundaries, including the emitter's size, to avoid a hard wall-wide
colour jump.

The **Background** card in Show, Effects and Stage separates ambient light from the effect. On Show it ends the right column, or follows Colours on a phone. **Follow effect**
uses the effect's authored background colours and movement; **Fixed colour** is a base
colour of your own, picked by hue, saturation and brightness (or the colour well) plus
white, amber and UV; **Off** removes the background.
The background level is independent of the effect editor's foreground brightness.
Under Follow, **Between notes** decides what the main effect's gaps (below) show. **Off**,
the default, leaves them as the effect draws them, so effects without an ambient field stay
dark between their notes. **Glow** lights them in the effect's own colour at the classic
Fade floor (25 of 255) times the background level; **Full** lights them in that colour at
the background level, as a Fixed colour fills them with yours. Either way the fill follows
the share the light leaves uncovered. The colour is the first the main effect plays: the
palette override's while one is on, else its own palette's, else the look's. Beds, Keep
dark, explicit dark cues, pads, clips, voices and the visualizer pictures are untouched,
and the browser preview shows the same fill.

A Fixed colour is the layer under everything the show plays: the main effect of every
family, classic patterns, pattern pads and other voices, sequence clips, and the
visualizer's room picture and pixel streams. It replaces the beds an effect authors and
shows wherever the light above leaves a lamp dark or dim, in proportion to the share left
uncovered: an unlit lamp takes the whole colour, a lamp at half takes half of it, a lamp at
full takes none. An effect's or a macro's brightness dims its cover with its light, so at 50 %
the peak of a swell still takes half of it. A picture unit is uncovered by its brightest
emitter, so its black shows the whole colour and full colours cover it. Explicit dark cues
stay dark: strobe and rapid-flash rests, Kill, a foreground drawn black at full opacity (the
Blackout scene), the classic flash patterns and ring strobe, fixture overrides and blackouts,
and the master blackout. An effect set to **Keep dark** under **Between effect hits**, below,
keeps its own black too. Off and Follow with Between notes off never light a lamp the
effect leaves dark, and neither does a black Fixed colour (no emitter lit), on every profile,
a dimmer-only lamp included.

**Fixtures** chooses what the card reaches: **Whole rig** (the default), **Wash
fixtures** or **Selected fixtures…**, ticked from the patch. Wash fixtures are the
single-light fixtures, those whose profile has no cells (lamps, PARs, Hue lamps,
WLED washes): the part of the rig a look's pattern paints when a pixel pattern takes
the bars. There is no wash role to assign; the split wash is a separate
setting. Fixtures outside the scope keep the effect's own background, as Follow
effect at 100 % with Between notes off leaves it. Overrides, a fixture's blackout, Kill and the master
blackout win inside the scope as everywhere, and the browser preview applies the
same scope as the rig. Selected fixtures are stored by fixture id, which belongs to
one patch: a cue recalled with **Restore saved background on recall** under another
patch reaches whichever fixtures carry those ids there; the card shows how many.

The Effects card's status names the running look the **Main effect**, beside its
pencil, and lists the **Picture layers** under it, from the top. **Pads and
overrides** names what plays over the main effect, the first few and how many more:
sequence clips or a stopped sequence's held or black frame, voices (pads, MIDI, the
API), the strobe, the Matrix while it plays, the palette override and fixture
overrides or blackouts; otherwise it reads None active. **Main effect** follows,
on wider screens only, as the chip above already names it on a phone. **Background**
gives this card's mode and fixtures, such as Fixed colour · Selected (3 of 8). The
strip is read-only.

**Between effect hits**, beside **Authored background level** in the effect editor,
decides what a Fixed colour does where an effect is dark. **Reveal background**, the
default, lets it show there; **Keep dark** is the choice for an effect that should not have
a background. Each dark or partly dark pixel is one of three things:

- A **bed**: ambient light the effect authors. The classic patterns' beds and floors
  (fade's and hit's included), the split wash, a V2 background floor and Neural idle,
  the Entertainment backlit rests and fade or matrix baselines, the Studio baseline, the
  Audio-reactive mellow bed, the Disco idle washes and release floors, a bitmap's
  coloured background. Follow keeps it, Fixed replaces it and Off removes it, under
  either setting.
- A **gap**: the share of a pixel the effect neither lights nor covers with a bed.
  A Party & Disco or V2 envelope, kernel or gate below full, an Entertainment lamp a row switches off or
  fades below full, the unlit share of a Disco lamp it owns or has not reached yet, a
  bitmap's black background (the black between Vertical Lines included), the share of
  each OG Groove Wave swell not yet lit, so the Fixed colour fades out as the swell fades
  in, the trough of a wave and the dark side of Swirl and Beacon.
  **Reveal background** lets the Fixed colour into it, in proportion to the uncovered
  share, and Follow's Glow or Full the main effect's colour; **Keep dark** leaves the gap
  the effect's own black. Off, and Follow with Between notes off, put nothing there under
  either setting, on every profile, a dimmer-only lamp included. Rotation,
  the noise fields, the travelling room waves and Studio draw their dark parts in colour at
  full level or over an authored bed, so they leave no gap.
- An **explicit dark cue**: black the effect authors, dark under both settings and
  in every mode. The rests of an effect that needs the photosensitivity
  acknowledgement (one marked Rapid flash, and kinds that always flash fast:
  Frequency Burst, the Entertainment matrix and Audio-reactive rows, rows at a quarter beat or
  faster, a fast-scrolling bitmap) or paces an automatic strobe of its own (a Disco
  with its strobe on), a foreground drawn black at full opacity (a black palette
  entry, the Blackout scene), and the strobe and energy effects, which author no
  background.

A gap stays owned: a pattern pad's or a sequence clip's gap is its own black, never
the look beneath, with the Fixed colour under it unless the clip keeps it dark. An effect
that chooses nothing plays the default, **Reveal background**, whatever its family;
effect-library entries saved before stored no choice where Keep dark was their family's
default, so the Entertainment, Disco and bitmap ones now reveal too until set to Keep dark.
Picking the default stores no choice. A macro's choice reaches the steps that make
none; a step's own choice wins. The editor offers the choice only where it can change
the output; elsewhere it reads **No gaps to fill**: the strobe and energy effects,
effects whose rests are strobe rests, the backlit and whole-room Entertainment rows, Studio,
the Audio-reactive looks, the Entertainment fields without a gap (above), generators with an authored
floor, and bitmaps without a black background. Classic patterns have no editor: Fixed
replaces their beds and shows under the light they draw below full, except under the
flash patterns (random-flash, the flash-* patterns, core, ramp, ramp-scatter,
decay-scatter, ring-strobe and flashes), whose rests stay dark.

Changing effects keeps the operator's background setting. Cue recall also keeps it
unless **Restore saved background on recall** is selected. The restart record saves
it, its fixture scope included. Effects retain an explicit **Authored background
level** in their editor: older presets inherit their previous brightness here once,
preserving their appearance before foreground and background levels are edited
independently. Nested macro and sequence effects keep their own authored gains.

Effect-library files now use version 4: version 3 added the authored background
level, version 4 the **Between effect hits** choice. Reading an older library
validates and converts it in memory; its next normal save writes the new version and
keeps the old file beside it as `<file>.v<old version>` (`<file>.v3` from a version-3
library, `<file>.v2` from a version-2 one). The restart record and the cues gain the
background field on their first save after the upgrade, and its fixture scope once
one is chosen, so keep a copy of the writable configuration before upgrading.
Restore that copy when rolling back to a build without background support: its
strict look and library readers cannot load the new fields and version and would
move the files aside. The same holds for the sequences file once a clip or a
pattern pad carries a **Between effect hits** choice, and for a cue or restart
record with a fixture scope or Follow's **Between notes** on Glow or Full: a build
without them cannot read those files, and only the effect library keeps an older copy
by itself. The whole rig, the default **Between effect hits** (Reveal background) and
**Between notes** Off store nothing new.

Known limitations of the background, pending the operator's decision because fixing
them changes Off, Fixed or Follow output against earlier builds:

- A Disco automatic-strobe flash on a lamp whose last command was a release keeps
  that release's bed ramp, so Off removes part of the flash's fall (a fifth of it
  40 ms in) and Fixed replaces that part.
- With Follow at 100 %, a bitmap's black background set to Keep dark sends a
  dimmer-only lamp its full level: the pixel is black at level 1, and a profile
  without colour channels outputs only the level (255). Under Reveal background, the
  default, it is unlit.

```mermaid
flowchart LR
    Music[Beat, bands and section progress] --> Field[Spatial generator]
    Room[Metric unit positions and emitter sizes] --> Field
    Field --> Compose[Base, sequence and overlay voices]
    Compose --> Guard[Shared output guard]
    Guard --> Preview[Stage preview]
    Guard --> Outputs[Outputs when armed by an operator]
```

Retired catalogue rows stay resolvable but are hidden from new-show pickers.
Saved effects keep authored legacy parameters on the legacy engines, which remain
for exact legacy playback. Selected
old preset ids intentionally map to modern 2D looks. The alias frame-diff script
(`node scripts/effects-v2-alias-diff.js [id=preset …]`) records those changes, and
those of classic ids moved onto v2 presets, without rewriting the golden fixtures. The colour strip offers the stage palettes, TycStation and a hue-pair
generator; every historical palette id still resolves.
Visualizer Flow and Visualizer Drift left with the Colour + motion picture source
(2026-11-15). A settings file that chose `inspired` loads as `effects`.

Every generator shares one trigger: the timeline, a beat accent (a pulse per interval,
as strong as its band with live audio) or a volume gate (the band above its threshold).
Colours follow position, time, the first palette colour, or step: the next palette
colour on every trigger interval.
Positions come from the Stage room: point bindings place their light, a strip path
spreads its cells along the path, and a weighted mean gives each source the lamp's
position. A cell without a binding, on a light the room does place, stands at the
nearest cell of that light with one (nearest on a panel's grid, else along the strip).
A light without any binding keeps its Rig plot position scaled into the room;
without a room, the generic Stage venue (12 × 8 × 4.6 m) stands in. Once the room
places a light, the looks play over the floor the rig stands on, not across the whole
room model: a sweep runs from the first light to the last, a left/right split falls
in the middle of the rig, rain falls over it and a ring ends at its far corner. Floor
and ceiling stay the room's, sizes and speeds stay metres, and the listener and
anchors stay where the room has them. A room that places no light plays across the
whole room. Optional room
anchors (`speakerLeft`, `speakerRight`) and listeners (`desk`, …) are described in the
[room format](docs/stage-room.md); without them a Shell starts at the room centre and
an Orbit turns round the centre facing the top of the plot. `GET /api/stage/room/report`
lists the lights without a binding, the ones several bindings share, and the bound
ones more than a metre from their plot position.

Every Spatial light takes the per-lamp flash permit, so no generator raises a light
faster than the flash interval allows, and a Hue lamp never flashes faster than its
hardware cap. A beat accent every quarter beat or faster with a flash envelope, a Scatter
stepping that fast with one, or a Shell launching rings that fast asks for the
photosensitivity acknowledgement first; Scatter Strobe and Frequency Burst are such rapid
flashes.

## Configuration

Use Rig, Music and Settings, then **Apply**. `GET /api/settings` reports
settings with secrets blanked, per-secret presence flags and pending restart
keys; `PUT /api/settings` changes selected fields.

Art-Net routing is part of the saved rig in `show.json`; the settings API exposes
that same route. A routing save or show import validates the whole patch, writes
one complete rig document, then publishes it to the renderer. Success includes
`saved: true`, `revision` and `applied: true` after the coherent frame is accepted
by the local sender. This does not confirm UDP delivery at a fixture. A sender
failure returns `saved: true, applied: false` and an error; the committed rig stays
saved, and an acknowledgement that arrives later clears the error. A superseded
request cannot claim that its older rig was applied.

Save Art-Net separately from other settings: mixed requests are rejected before
any changes with `mixed_settings_domains`. Outputs, node
**Send only here** and **Undo** all wait for this result. Old physical destinations
receive dark frames and their required ArtSync on their original ports before new
destinations receive light. Failed retirement is retried and withholds application.
New mapping revisions discard delayed and partially staged colours.

| Section | Fields and defaults |
|---------|---------------------|
| `server` | `host: '127.0.0.1'`, `port: 3000`, `token: ''`, `publicUrl: ''` |
| `artnet` | `enabled: true`, `host: '2.255.255.255'`, `port: 6454`, `universe: 0`, `discovery: true`, `sync: false` |
| `sacn` | `enabled: false`, `host: ''` for multicast, `priority: 100`, `sourceName: 'TycStation Lightshow'`, `universeOffset: 1`, `interface: ''`; stable generated `cid` |
| `hue` | `bridges: []`, `latencyMs: 0`, `strobe: 'flash'`; each paired bridge has an id, address, enabled flag, area and write-only credentials |
| `picture` | `source: 'effects'`, `'visualizer'` or `'squid'`; `blackPoint: 0.12`, the peak under which a picture unit stays dark; `decode: true`, sRGB to linear light; `grade`: the picture's optional colour grade, for the room's lamps and a panel's pixels, off by default, `{ enabled: false, whiteLimit: 0, saturation: 1, ceiling: 1, hueCeiling: 1 }`; see [Room picture](#room-picture) |
| `outputs` | `armed: false`; always reset to false at startup. `idleDisarmMin: 15`: minutes armed with nothing playing before the outputs disarm themselves; `0` never. `idleStopMin: 60`: minutes disarmed without a control action or page input before a show is stopped as Stop does and an idle page pauses its preview; `0` never |
| `live` | `enabled: false`, `source: 'loopback'`, `device: ''`, `latencyMs: 0`, `pythonPath: ''` (blank detects an interpreter that can run the live input) |
| `autoShow` | `effects: true`, `colours: true`, `accents: true`: what the auto show changes on the rig; see [Live input](#live-input) |
| `clock` | `tempoMode: 'auto'` or `'manual'` |
| `audio` | `mode: 'tempo'`, the party master controls, `ldjTrigger: 0.3` |
| `safety` | `photosensitivityAcknowledged: false` (ends at each disarm and start), `strobeMaxLatchSec: 60`, `hdFlashIntervalMs: 350`, `flashLimit: false` |
| `strobe` | Palette, rate, clock, background behaviour and brightness; see [Strobe](#strobe) |
| `midi` | `input: ''`, `output: ''`, `clockOutput: ''`, `controlFeedback: true` |
| `engine` | `thread: 'worker'`; `'main'` is available for diagnosis |

`server.host`, `server.port`, `server.token` and the engine thread require a restart.
Other settings apply immediately. The UI lists pending restart keys. A file from
an earlier build loads without the groups this one no longer reads (`sources`,
`spotify`, `deezer`, `auto`, `analysis`, `live.autoSync`), one log line naming
them, and is written back without them; its `analysis.pythonPath` becomes
`live.pythonPath`.

### Files and environment

| Location | Contents |
|----------|----------|
| `config/settings.json` | Settings and credentials; gitignored, mode 0600 |
| `config/show.json` | Canonical Art-Net routing, fixture patch and custom profiles |
| `config/cues.json` | Saved looks |
| `config/midi-map.json` | Custom MIDI map |
| `config/effects.json`, `palettes.json`, `pads.json`, `sequences.json` | Effect library, palettes, global pad deck, sequences, reusable patterns and named pad layouts |
| `config/sequence-workspace.json` | Recovery copy of the loaded sequence, playhead and pending take |
| `config/look.json` | Saved look content; playback restarts stopped, Blackout off |
| `config/stage-room.json` | Optional private Stage geometry and light bindings; mode 0600 |
| `logs/` | Structured logs |
| `.venv/` | Optional Python environment; with `live.pythonPath` blank the live input tries it first |

Settings and rig files use versioned envelopes. Unversioned files are validated and
backed up privately as `.pre-v1-*` before they are rewritten in the envelope, and
Art-Net routing then lives only in the rig file. Unknown future versions refuse
writes. Builds from before the envelope cannot read these files; the `.pre-v1-*`
backups are their copy.

The checkout is the default data directory. `LIGHTSHOW_DATA_DIR` moves the
whole data tree; `LIGHTSHOW_CONFIG_DIR` and `LIGHTSHOW_LOG_DIR` override
individual directories. Corrupt or unsupported
JSON store files are moved aside as `.invalid-<timestamp>` and defaults load.
Stored secrets are never returned by the settings API.

A `.env` in the startup directory is still loaded, but output and source
configuration is not read from it: use the settings API or UI. Supported environment controls are listed in
[.env.example](.env.example), including `DEBUG_MIDI`, log settings and data
paths.

## Rig and outputs

### Patch and placement

A fresh patch has four Cameo ROOT PAR 6 fixtures in 12-channel mode, on
Art-Net universe 0 at addresses 1, 13, 25 and 37.

| Channel | Function | Channel | Function |
|---------|----------|---------|----------|
| 1 | Dimmer | 7 | White |
| 2 | Dimmer fine | 8 | Amber |
| 3 | Strobe | 9 | UV |
| 4 | Red | 10 | Colour macros, held at 0 |
| 5 | Green | 11 | Sound |
| 6 | Blue | 12 | DMX delay |

Rig → Plan & patch adds fixtures, assigns profiles/addresses and places them
on the room plan. Positions use `{ x, y }` percentages. Fixture groups are
`front`, `back`, `room` or `floor`. Bar geometry is `{ length, angle }`:
length 1–100 stage percent, angle −180–180 degrees; `null` restores defaults.
Panel geometry describes its top edge. Positions and geometry are saved.

The fixture inspector's **Light shape** independently selects bulb/diffuse,
strip/panel or directional beam for any output protocol, including Hue.
Beam pan, tilt and spread are degrees: pan 0 faces the audience, tilt 0 is
horizontal, positive tilt points upward, and spread is the full cone angle.
Single-zone strips use the same output colour along their length; segmented
strips keep their individual cells. Stage and imported room bindings use the
selected shape and aim. Existing shows keep their default appearance until a
shape is chosen, except that a Hue lamp whose bridge names a spot, pendant,
ceiling or wall fitting defaults to a beam: spots 43° straight down (the beam
angle of Hue's GU10 lamp; 55° for spots combined on one channel), pendants,
ceiling fittings and a Centris ceiling panel 120° down, wall lanterns and
washers 90° level. **Lumen** states what the whole fixture gives at full white;
the Stage room draws its light by it, and a Hue lamp without one takes its
product's figure (`docs/stage-room.md`). A beam's pool lies on the first surface it
meets within 14 m (the floor, and in an imported room its ceiling, a wall of its
bounds or a box wall), stretched along the angle the beam strikes at; the
generic venue draws no ceiling, so a beam stops at its roof without one. Show
export/import and fixture undo preserve `emission` (`kind`, optional `pan`,
`tilt`, `beamAngle`, `lumen`) separately from cell geometry.

**Maximum brightness** is a fixture trim, 0–255, applied after looks and
masters; it is not a temporary override. A fixture override can set colour,
dimmer, strobe or blackout. Clear removes the override. Cues capture looks,
not patch changes.

Rig → Profiles lists the profiles and builds an LED bar's from its manual; any
other DMX profile is added as JSON with `POST /api/profiles`. Profiles in use cannot be
deleted. LED profiles use `cells`; `grid` describes a panel. An undriven
channel's nonzero default belongs in `defaults: [{ offset, value }]`.
Use `/api/profiles/bar` to build a bar profile from cell count, channel order,
stride and optional dimmer/strobe channels.

**Identify** selects fixtures or universes for 8 seconds by default, up to
60; 0 or `/api/identify/stop` ends it. Identify may send a temporary test even
while show outputs are disarmed. Removing a cue, fixture or profile offers
Undo for 12 seconds; restore still checks patch conflicts.

### Output protocols

| Output | Addressing | Setup |
|--------|------------|-------|
| Art-Net | UDP 6454, universes from 0 | Broadcast, unicast, or discovered-node routing; optional ArtSync |
| sACN/E1.31 | UDP 5568, universes from 1 | Multicast `239.255.x.y` or unicast; default offset +1 from the patch |
| WLED/DDP | Device host, optional port and LED offset | Discover by mDNS or add by address; no DMX address |
| Other DDP pixel device | Device host, columns × rows | Add by address and size; no DMX address, never asked over HTTP |
| OpenRGB | TCP SDK server, default port 6742 | Enable the SDK server, discover devices and add those with direct LED control |
| Hue Entertainment | Bridge and entertainment-area channel | Pair bridge, select area, add its lamps |

Art-Net and sACN can run together. Universe mappings and the selected network
interface are configured under Rig → Outputs. Preflight detects overlapping
patches, output reachability problems and competing sACN sources.

Disarm clears voices while preserving programme playback and the picture hold.
It sends a dark frame, terminates
sACN streams, stops DDP updates, closes OpenRGB connections and releases Hue
Entertainment sessions. Master blackout keeps the outputs owned and streaming.

### WLED

Find WLEDs on the local network or add a host directly. Adding reads its LED
count, RGB/RGBW layout and panel dimensions; up to 4096 LEDs form one fixture.
WLED fixtures have no DMX address. The server allocates internal rendering space
without consuming Art-Net/sACN universes.

**Add each segment** creates separate fixtures. Segment regions must not
overlap. A panel rectangle uses its LED offset and row stride; WLED resolves
its own wiring order. All segments of one device are delivered as one frame.
LEDs outside patched segments keep their previous values.

Patched pixel by pixel, a matrix also reads the ledmap WLED has loaded
(`/json/state`'s `ledmap`, `0` being `/ledmap.json`; a 404 means none). A ledmap
that routes some grid cells to `-1` (or past the strip) leaves only the cells with
an LED: each becomes a cell of the fixture at its column and row (the profile's
`cells[].at`, its grid the matrix or segment), in row-major order, and the output
carries `leds`, `columns` and one `areas` entry per cell, so DDP still sends the
whole matrix in WLED's logical order with the cells without an LED black; WLED maps
the rest as before. A ledmap that keeps every cell changes nothing, and so does one
that does not fit the matrix (another size, or a map whose entries do not fill
it): the matrix stays its full grid and the answer says why the ledmap is not used.
A ball wired as a 20 × 6 matrix whose ledmap keeps rings of 5, 15, 20, 20, 15 and
5 LEDs is a fixture of 80 cells. Zones, washes and strobe panels ignore the ledmap.

A fixture already in the patch takes a new ledmap when it is read again: **Read
again** beside it in Rig → Outputs → WLED (`POST /api/wled/refresh` with
`{ fixtureId }`) asks its WLED for its LEDs, its segment and its ledmap and
rebuilds its profile under the same id, so shows, sequences and its place keep
resolving it. A read that would change the fixture's cell count or its grid (as many
cells on another grid, or a matrix that now answers as a strip) changes nothing at
first: it answers what would change (`applied: false`: the cells and the grid before
and after, the room bindings that would move, drop or go stale, and whether a full
grid stops being one, which a pixel feed sized to the grid then no longer reaches),
and Read again shows that with **Apply** and **Keep as is**. Apply sends the request
again with `confirm: { cells, grid }` set to what it showed (`grid` null for a
strip); a device that answers another count or grid then is refused. `dryRun: true`
only ever answers. A read that keeps both the cell count and the grid is applied at
once. When the cells change on the same grid, the Stage room's bindings
follow each cell to its new index by column and row; a binding (or a weighted
source) whose cell no longer has an LED is dropped, and a furniture object it lit
loses only the light. When the device is now set up as another grid, the bindings
cannot be followed: they stay as they are, the answer counts them, and the room
needs exporting again. A fixture patched as zones, a wash or a strobe panel, or one
whose explicit cell map no longer matches, is refused, and so is a host answering
with another device's MAC, or a fixture re-patched or removed while its WLED was
being read. Nothing is read again on its own (the Stage's read of a board's current limit, below, changes no fixture).

RGB and RGBW fixtures can share a controller. RGB sections retain their colour
with a zero white channel; RGBW sections retain the palette's white value.
WLED's own auto-white and white-balance settings can still alter received colours.

Removing a fixture or disarming sends darkness and stops updates. WLED resumes
its own effects after its configured realtime timeout. Set its fallback preset
accordingly. Preflight checks reachability and changed LED counts.

A device patched by hostname takes frames once the name resolves. The name is
looked up again every 60 s, and every 5 s while it has no address; a lookup that
fails keeps the last address. A device that has taken no frame yet is passed
over and holds back neither control acknowledgements nor Hue, and disarm and
removal wait for nothing of it; one that has shown light still holds back a
frame it misses.

DDP has no reply, so a board that drops the stream is silent. While the outputs
are armed, the server reads each patched WLED's `/json/si` every 10 s (3 s
timeout, one request per board at a time, backing off to 60 s while it does not
answer). A board in live override (`lor` 1 or 2, as the WLED app sets it) keeps
its own effect and ignores the show; one that answers with `live: false` twice
in a row is not taking the stream either. Either is logged once as a warning
under `component=wled`, its return once at info, and both appear in the live
state's `wled` list and in `/api/health` (`outputs.wled`, and a problem that
makes the status `degraded`). Two missed polls in a row report the board as
`unreachable`. The server never changes `lor`. Each `wled` entry is
`{ host, fixtures, status, lor, live, problem }` with `status` one of
`checking`, `live`, `override`, `not-live` or `unreachable` and `problem` the
sentence to show, or null; the list is empty while disarmed, and it changes only
on a transition.

For the Stage preview the server also reads each patched WLED, and each host a DMX
universe is sent to, for what limits its LEDs' current: `/json/info`, `/json/cfg`,
`/json/state` and, when its realtime data follows its ledmap, the ledmap. It reads
them when it starts, when the patch reaches other hosts, and when Stage opens; it keeps
them in memory only and writes nothing to the board, the patch or an output. The
Stage then dims each board's light as WLED's limiter would on every frame
([WLED's current limit](docs/stage-room.md#wleds-current-limit)).

### Other DDP pixel devices

A DDP receiver that is not a WLED, such as an LED matrix running its own
firmware, has no API to say what it is. Rig → Outputs → Other DDP pixel devices,
or `POST /api/ddp/add`, adds one from its address, a label and its
size in columns and rows. Its profile is one RGB cell per pixel, numbered row by
row from the top left (a grid when both sizes are above 1, a strip otherwise),
and DDP sends the pixels in that order from offset 0 to port 4048. A panel wired
in a serpentine or from another corner remaps on the device. Like a WLED it has
no DMX address, takes internal rendering space and counts against the 64
fixtures and the 64 universes. No count limits the pixels of a patch: every
cell is rendered every frame, and Setup shows what that costs as the engine's
render time and the frames that came late in the last minute.

Its output is `{ protocol: 'ddp', host, device: 'generic' }`; a DDP output with
no `device` is a WLED, so shows saved before keep their meaning. The server
never sends a generic device an HTTP request: the WLED pre-show check, the
armed `/json/si` watch, and therefore `/api/health`, leave it out, and
`POST /api/wled/identify` with its host identifies it through the patch. Edits
can change its host but not turn it into a WLED or a WLED into one. Removing it
offers the same undo as any fixture, and it is saved with the show.

### Screen pictures on an LED panel

An external RGB picture can replace the base picture of one patched DDP panel.
Its bytes are lifted off the black point, and decoded to linear light when the
decode is on, as the room picture's are (see [Room picture](#room-picture)).
The lighting server remains its only sender: fixture wiring, WLED's LED map,
master blackout, brightness trims and hardware limits still apply. Manual
overrides, pad voices and Identify retain priority over the external picture.
Other fixtures continue their existing effects.

The optional `tools/browser-visuals` helper uses a MilkDrop canvas in a
dedicated fullscreen Chrome profile, from one of two pages that `--visualizer-url`
chooses:

- **Music Assistant's now-playing page** (`http://<music-assistant>:8095/#/now-playing?player=<player-id>&frameless=1`).
  While a usable canvas is visible, the helper removes the artwork, timeline and
  visual tint. If the visualizer is disabled, absent or idle, the ordinary player
  artwork remains visible; the helper does not enable it itself. Music Assistant
  remains the renderer and audio source, so only audio that passes through its
  player queue animates it.
- **Party Visuals' live-audio page** (`http://127.0.0.1:9090/bundles/party-visuals/graphics/milkdrop.html`,
  on the same NodeCG origin as `--controls-url`). It renders from this server's
  live input over the read-only `samples` topic ([Socket.IO](#socketio)), so it
  moves with whatever the live input hears, whoever plays it. The page fades its
  canvas layer out when it is idle (no lightshow, no live input, no audio, or
  three seconds under the live input's −80 dBFS quiet level) and back in with the
  sound, and the helper treats that fade as it treats Music Assistant's. Its
  `data-party-wait` attribute names what it waits for, which the helper reports
  and writes to `--status-file` as `display.wait`. Its `data-party-age` attribute,
  the median and worst age in ms of the newest sample it drew in the last seconds
  against the show PC's clock, goes to `display.ageMs` beside it: a diagnostic of
  the whole path, as good as the two machines' clock sync, that decides nothing. NodeCG may still be starting
  when Chrome opens it: a page that is not up for ten seconds is navigated to the
  configured address again, at most every ten seconds.

Either page follows the local Party Visuals on/off switch. OBS is not required.
Playback-path limitations and capture checks are in the
[visualizer troubleshooting notes](docs/agents/visualizer.md).
Every helper light output also follows the Lightshow's **Picture** selector:
**Effects** releases the curtain, panel and room leases and pauses capture;
**Visualizer** resumes them automatically. The fullscreen display
continues to follow the local Party Visuals switch.
`--status-file /absolute/path/status.json` publishes a complete readiness snapshot
once per second for a local controller: browser connection, visualizer readiness
and each output's armed/lease state. Consumers must check its timestamp; a stale
file does not mean the helper is running. It contains no URLs or credentials.

The default mode only manages the display: it does not read the Lightshow token,
connect to the lighting server or claim a fixture. Add `--curtain` to stream the
same canvas to one patched panel. Add `--panels 38:20x6,39:20x6` for additional
full-grid fixtures; it works with or without `--curtain` and `--room`. All outputs
use one browser session and helper process. Equal grid sizes share one capture
per iteration, while each fixture has its own lease and reconnect/backoff state.
A rejected or unavailable fixture does not stop the other outputs. Pixels are downsampled to its logical grid,
with centre-cover cropping by default. The helper defaults to 44 frames per
second; `--fps 1` through `--fps 60` selects a requested rate, capped by the
server's advertised `maxFps`. Older servers continue to work at their lower cap.
Include gaps in the supplied grid dimensions; WLED applies its physical map once.
A sparse curtain displays large shapes and colours rather than fine text. A WLED
read with its ledmap is not a full grid, so the helper leaves it out of `--panels`
and it takes the room picture instead.

The server accepts up to 60 frames per second per input lease and keeps only
the latest accepted picture. Its lighting engine currently renders and sends
at 44 Hz, including DDP: accepting 60 fps can reduce the age of the sampled
picture, but does not produce 60 hardware updates per second. Slow canvas
capture or acknowledgements reduce the achieved rate without building a queue.
Panel and room capture run together. On WebGL2 browsers, each capture size uses
three reusable GPU readback buffers and checks completion without blocking the
visualizer. It returns the newest completed picture, discards pictures older than
250 ms, and does no capture work between requests. Canvas replacement, hiding,
navigation and cleanup invalidate pending work. Browsers without WebGL2 retain
the synchronous 2-D fallback. The helper installs its page functions once per
connection instead of recompiling them for every capture.

These GPU buffers hold recent live pictures while Chrome finishes reading them;
they do not pre-render future lighting frames. Spatial effects run on the CPU at
the lighting engine's 44 Hz.

Every 30 seconds each output reports a small JSON summary: acknowledged frames
per second over the whole reporting interval, capture and acknowledgement latency
means/maxima, and rejection, stale-frame and failure counts. This is input delivery
rate, not lighting output or Music Assistant rendering FPS. Latency samples belong
to the interval in which each operation finishes. An inactive interval with no
capture attempts has `fps: null`, so disarming does not look like overload, and
its `reason` says why it is inactive (`Outputs disarmed`, `Visualizer idle`, …).
Music Assistant fades its visualizer out about a second after playback stops; the
live-audio page fades its layer out when it has no sound to draw (no lightshow, no
live input, no audio, silence) or a fault of its own, and names it in `display.wait`.
Either is an idle source, not a failure: the output releases its lease once,
counts one `idlePauses`, and claims nothing until the visualizer is back, then
resumes within a quarter of a second with no backoff to sit out. A capture still
running when the fade ends counts as the same pause, not as a capture failure.
Summaries use stdout unless `--telemetry-file` selects an absolute NDJSON path;
that file and one backup are limited to 1 MiB each. Slow or failed log writes
cannot block capture. Logs contain no credentials, URLs or device/lease identities.

```mermaid
flowchart LR
    Canvas[Music Assistant or live-audio page canvas] --> Capture[GPU downscale / three bounded readback buffers]
    Capture --> Ready[Non-blocking completion / newest fresh picture]
    Ready --> Ack[One frame awaiting acknowledgement per lease]
    Ack --> Latest[Latest accepted picture per lease, up to 60 fps]
    Ack -.-> Stats[30-second bounded telemetry / existing Alloy and Loki]
    Latest --> Engine[44 Hz lighting engine and flash guard]
    Engine --> Output[DDP and other configured outputs]
```

On Windows with Node 24+, install the helper and use the browser launcher from
[party-visuals](https://github.com/tyclab/party-visuals). The launcher creates a
dedicated persistent Chrome profile, waits for the selected TV and supplies an
ephemeral loopback debugging port. The helper accesses only the configured page:
the Music Assistant origin, now-playing route and player, or the live-audio page. Sign in normally in this profile;
credentials are not passed through the visualizer URL or command arguments.
Update the paired Party Visuals browser launcher as well: older installed
launchers explicitly pass `--fps 10`, which overrides this helper's default.

With `--curtain`, `--panels` or `--room` on Windows, the helper keeps the displays on while
the Lightshow reports armed outputs. Monitors whose lighting is a USB device,
such as the LG 27GN950-B rings that OpenRGB drives, drop that device when the
display sleeps, and nobody touches the show PC at a party to wake it. A hidden
Windows PowerShell child holds one display-required request
(`SetThreadExecutionState`, the same kind a video player makes) and the power
plan itself is left alone. The request ends with the child, and the child ends
when the outputs have been disarmed or the server unreachable for ten seconds,
when the helper stops, or when its stdin pipe closes because the helper died.
There is at most one, and a failed one is retried every 30 seconds. The helper
logs each change once, and telemetry records carry `displayHeld`. An elevated
`powercfg /requests` lists the child under `DISPLAY`. Display-only mode never
connects to the Lightshow, so it never holds the displays.

```powershell
cd tools/browser-visuals
npm.cmd ci --omit=dev
$profile = "$env:LOCALAPPDATA\PartyVisuals\browser-profile"
$url = 'http://<music-assistant>:8095/#/now-playing?player=<player-id>&frameless=1'
node cli.js --browser-profile $profile --visualizer-url $url
node cli.js --browser-profile $profile --visualizer-url $url --preview --output curtain-preview.ppm
node cli.js --browser-profile $profile --visualizer-url $url --curtain --fixture 53 --width 68 --height 42
```

Fill in your Music Assistant host and player id; the fixture and grid describe one
installation's curtain. Supply the intended player URL, fixture and grid for yours. Preview writes a local PPM
image and never connects to the Lightshow. `--fit contain` adds black margins;
`--help` lists all options. The local browser helper uses the existing NodeCG
`wash.on` control for visibility; intensity still applies to the legacy graphics.
An unavailable control endpoint covers the display and releases pixel input.

Curtain mode reads the existing Party Visuals lightshow URL and token-file
reference only in its local process. The Lightshow credential never reaches the
browser. Outputs must already be armed, with photosensitivity acknowledged.
Ownership belongs to the authenticated socket; only one sender can claim a panel.
Accepted frames renew its two-second timeout. Disconnect, disarm, missing frames
or explicit release return the panel to its existing effect. The render worker
enforces expiry independently. Frames and ownership are not saved in the show,
and this helper never arms outputs. Ctrl+C or the launcher's stop request releases
ownership cleanly.

Custom senders use the existing authenticated Socket.IO connection, with
`auth: { token, protocol: 2 }`. Each request uses an acknowledgement callback:

| Event | Payload | Successful acknowledgement |
| --- | --- | --- |
| `pixel-input:claim` | `{ fixtureId, width, height }` | `{ ok: true, leaseId, ttlMs: 2000, maxFps: 60, format: 'rgb24', order: 'row-major' }` |
| `pixel-input:frame` | `{ fixtureId, leaseId, data }` | `{ ok: true }` |
| `pixel-input:release` | `{ fixtureId, leaseId }` | `{ ok: true }` |

`data` is a binary `Uint8Array` or Buffer of exactly `width * height * 3` RGB
bytes. A target must be a full, non-zoned RGB DDP grid with at most 4096 cells.
Accepted frames renew the two-second timeout; rejected frames do not. Claims
belong to one socket and cannot survive disconnection or disarm. Rate-limit and
validation errors return `{ ok: false, code, error }`; repeated message flooding
disconnects the sender. Authenticated `GET /api/pixel-input` reports active input
dimensions and remaining time, without exposing ownership keys or pixel data.

Fullscreen Chrome displays the native visualizer directly; the optional curtain
feed reads that same canvas without a desktop capture or OBS process.

### Room picture

The same canvas can paint the whole rig. The header's picture source (or `POST /api/picture/source` with
`{ "source": "effects" | "visualizer" | "squid" }`) chooses what the base layer paints
from. With **Visualizer** selected, a sender claims the room picture over the
authenticated socket and sends one RGB colour per rig unit, sampled from the
picture at the unit's plan position: the plot's left-to-right is the picture's
left-to-right and the plot's top (the room's front) is the picture's top, so a
sweep across the screen sweeps across the room. Grid fixtures, including keyboards,
take the room picture when they have no live pixel feed. A valid pixel feed has
priority; when it expires, the grid returns to the room picture. A panel the Stage
room places on a ball (its bound cells on one sphere, within 8 % of its radius,
such as a WLED ball) samples the picture where its cells are: each bound cell at
the fixture's plot centre plus its room offset from the cells' centre across and
along the floor, so the ball's front and back take different parts of the
picture. A flat panel, a curtain, and any other 3-D body (a box, a panel round a
corner, whose wall columns would fold onto one point of the floor) keep their flat
place on the plot. The unit list's signature then carries the room's revision: after
a room import the server answers the helper's next claim `STALE`, and the helper
fetches the positions again at once and claims anew. Update the browser
helper with the server so it samples grid cells too. Voices, pads, Identify, overrides and
blackouts stay above it, and the master and trims still apply. Without a frame (none
yet, two seconds without one, or the sender's last one refused) the units the picture owns
are dark, not the effects: see [Unmet picture source](#unmet-picture-source). With **Effects** selected the server
accepts and ignores room frames; the browser helper releases all its light
inputs instead, including dedicated curtain and panel feeds, and resumes when
**Visualizer** is selected. Other external
pixel-input clients keep independent ownership in Effects and Visualizer modes.

```powershell
node cli.js --browser-profile $profile --visualizer-url $url --room
node cli.js --browser-profile $profile --visualizer-url $url --curtain --fixture 53 --width 68 --height 42 --room
```

`--room` captures a 64 × 36 cover-fitted copy (`--room-width`/`--room-height`)
and averages a 3 × 3 box around each unit, so one bright pixel does not flicker
a lamp. The helper asks the server for the unit list (`picture:units`, in the
renderer's unit order with each cell's plan position and a rig signature) and
claims against that signature; a re-patched or re-placed rig answers `STALE`,
the helper fetches the units again and claims anew.

| Event | Payload | Successful acknowledgement |
| --- | --- | --- |
| `picture:units` | none | `{ ok: true, signature, units, list: [{ fixture, cell, x, y, grid }] }` |
| `picture:claim` | `{ signature }` | `{ ok: true, leaseId, units, ttlMs: 2000, maxFps: 60, format: 'rgb24', order: 'units' }` |
| `picture:frame` | `{ leaseId, data, image? }` | `{ ok: true }` — `data` is `units * 3` RGB bytes; `image` is the picture itself, `{ width, height, data }` up to 128 × 128 RGB, for the Stage |
| `picture:release` | `{ leaseId }` | `{ ok: true }` |

A screen's near-black pixels still light a lamp in a plain colour: a lamp has
no black level of its own, and a byte of 20 is a dim colour on it, not black.
**Black point** (`picture.blackPoint`, 0.12 of full by default, 0.5 at most)
is the level of the screen picture at and below which a picture unit stays
dark, read at its peak channel. Above it the unit ramps up, from off at the
black point to unchanged at full, and keeps its hue, so a 255 peak stays a 255
peak: with the default, a peak of 30 or less is off. It lifts the room picture
and a panel's pixel stream alike, before the grade and whether or not the grade
is on.

**sRGB decode** (`picture.decode`, on by default) then turns each byte into the
light it stands for, with the IEC 61966-2-1 curve. A screen's bytes are not
light: sRGB 75 is 7 % light and drives 18 of 255, not 75; 128 drives 55;
(200, 120, 60) drives (147, 48, 12). A lamp's light follows the byte it is
sent, so without the decode a picture plays pale and flat. With the default
black point, (64, 32, 0) drives (5, 1, 0), (128, 64, 0) drives (40, 10, 0) and
(200, 120, 60) drives (135, 44, 11) before the masters; the three channels keep
their shares of light, so the colour does not turn.

Switch the decode off only for an output that decodes by itself. A WLED board
does not: it shows realtime input without its gamma while its `live.no-gc`
setting is on, which is WLED's default (WLED 16.0.1, `wled.h:453`,
`FX_fcn.cpp:1713`; the comment `// false` beside the setting in `cfg.cpp:620`
is not the default). Off, the bytes drive the lamps as sent, lifted off the
same black point: (64, 32, 0) drives (38, 19, 0) and (128, 64, 0) drives
(111, 55, 0). Hue lamps get the colour in the stream's RGB colour space (each
level times 257, below a byte included); the server applies no further curve.
The Stage's screens show the picture as sent either way.

An optional colour grade then works on the lifted colour, before the masters
and trims, on the room picture's lamps and on a panel's pixel stream alike (the
LED curtain's picture too); it is off by default. **White limit** takes that share of the white
component (the smallest channel) out and gives back the lost level in
proportion to what is still coloured, so a pastel turns to its own colour while
white only dims; the hue and the channel spread are kept. **Saturation** scales
the OKLCh chroma at the colour's original hue (100 % keeps it, grey stays grey),
and **Ceiling** scales the three channels together so none passes it; Hue lamps
take **Hue ceiling** instead. Perform shows the black point, the decode and the
grade while the visualizer is selected and applies a slider as it moves;
`POST /api/picture/grade` takes any of `{ enabled, whiteLimit, saturation,
ceiling, hueCeiling }` and keeps the fields it is not sent, and the black point
and the decode are settings fields (`PUT /api/settings` with
`{ picture: { blackPoint, decode } }`). Off (`enabled: false`), or a white
limit of 0, saturation 1 and both ceilings 1, leaves the lifted colour as it
is. The first defaults (on, 0.6, 1.25, 0.7, 0.5) were guesses from before the
black point; a settings file that still holds exactly those loads with the
grade off. A settings file with `picture.grade`, `picture.blackPoint` or
`picture.decode` in it is refused by builds from before them, which move it
aside and start from defaults: take the keys out before rolling back.

One sender holds the picture at a time; `GET /api/picture` reports the selected
source, the black point, the decode, the grade, the live lease without pixel
data and `unmet`. The picture a frame carries goes
to the pages subscribed to the picture topic (`picture-image`, the newest up to
24 times a second, null once the sender is gone), and the 3D Stage, the one
subscriber, paints it on the room's screens: the objects a room
export marks `role: screen` (the TV and the monitors in a house-model export).
A screen with `picture: false` stays dark: it is in the room, and the picture does
not play on it.

### Squid picture

**Squid** in the picture source plays the TycStation squid on the rig's largest LED
panel: the DDP grid with the most cells, the first patched on a tie (a grid one cell
high or wide is a strip, not a panel). Every other lamp keeps the main effect, so
with the **TycStation** palette as the global override the room takes the mark's
colours around it. The picture is six loops, 68 × 42 frames rendered from the
squid drawings (`assets/squid`, from tyclab/tycwled `curtain/squid`), played in
turn: breathing, ink, deep sea, eyes, skin, water. A panel of another size gets the whole
picture, centred, each cell the mean of the pixels it covers.

The loops follow the show's beat clock (the live input's beat at a party). Each
spans the whole number of bars nearest its drawn length at the tempo it starts on,
four beats to the bar: at 120 BPM a 16-second loop is 8 bars and plays as drawn; at
128 BPM the 9.6-second one is 5 bars, 2 % faster. Its motion so keeps its drawn pace
within half a bar, and each loop starts on a bar line of the clock (the live input
counts beats, not downbeats, so that line need not be the music's). A clock that
steps back or jumps ahead starts the current loop again on its bar.

The frames take the path an external panel feed takes ([Screen pictures on an LED
panel](#screen-pictures-on-an-led-panel)): lifted off the picture's black point and
decoded when the decode is on, below voices, pads, overrides and Identify, under the
masters, trims, blackout and flash limits, through the panel's ledmap. A WLED read
with its ledmap (fewer cells than its grid) takes each cell's pixel at its column and
row. They need the photosensitivity acknowledgement as any picture does, and the
programme playing. While Squid is chosen, outside pixel feeds and the room picture
wait, and the browser helper releases its leases as under **Effects**. The files are
decoded once (65 ms on a desktop CPU) after Squid is chosen and outside the frame loop (the
panel is dark meanwhile and the source reads `loading`); choosing another source frees the
8 MB of frames. A rig without an LED panel cannot be given the Squid: `POST
/api/picture/source` answers 409 `squid_no_panel` and changes nothing.
A settings file holding `picture.source: 'squid'` is refused by builds from before
it: choose another source before rolling back.

### Unmet picture source

A chosen source that cannot paint is shown, not masked (the operator, 2026-11-15: the scene
"just playing until conditions for the visulaisizter or shquid are matched" was "bullshit
and confusion"). The state's `picture.unmet` (in `/api/state/live`, `/api/state` and `GET
/api/picture`) lists what the server observes, one entry per fact, `{ code, since, detail? }`
with `since` in epoch milliseconds, `[]` when the source paints:

| Source | Code | While | Cleared by |
|---|---|---|---|
| Visualizer | `disarmed` | outputs disarmed (a lease needs Arm) | Arm |
| Visualizer | `unacknowledged` | photosensitivity not acknowledged | the acknowledgement |
| Visualizer | `no-sender` | no lease; `since` the last frame, or the server's start | a claim |
| Visualizer | `no-frame` | a lease with no frame yet | a valid frame |
| Visualizer | `rig-changed` | the rig change ended the lease | a new claim |
| Visualizer | `bad-frame` | the owner's last frame was refused (`detail`: why); no frame is held | its next valid frame |
| Squid | `no-panel` | no DDP grid of at least 2 × 2 | a rig with one |
| Squid | `panel-unmapped` | the panel has no cell map the renderer can use | a rig that maps it |
| Squid | `loading` | the loops decode or resize | done |
| Squid | `loops-failed` | the loops did not load (`detail`: the error) | a load that succeeds, on choosing Squid again |
| Squid | `no-beat` | the clock gives no finite beat | a finite beat |
| Squid | `unacknowledged` | armed and not acknowledged | the acknowledgement |
| Squid | `board-problem` | the panel's WLED ignores the stream or does not answer (`detail`) | the report clearing |
| Effects | `no-stems` | Stems in Space with neither stems nor reactive bands | either arriving |

While the show plays, the units the unmet source owns emit nothing: under Visualizer every
unit without a valid pixel feed of its own, under Squid its panel (every other lamp keeps
the main effect). The dark takes the picture's place, above the sequence, the effect and
the Background, which does not fill it as it fills a black picture; voices, pads,
overrides, Identify, Freeze's held light and Blackout stay above it, and it fades through
the outputs' configured transitions like any other change. Stems in Space draws only the
stems or bands that arrive (bands only in the reactive audio mode); a stem it lacks is
zero. A frame from a sender without
the lease is refused without touching the owner's picture; a helper that fails to capture
releases its lease and shows as `no-sender` (its own reason stays on its status page).
`board-problem` says what the board reports: the dark is sent, but a board that ignores the
stream may not show it. The server logs one line per source change, lease claim, release
and expiry with its reason, and change of the codes. Home Assistant's party start keeps
the stored source, so a stored Visualizer with no sender gives a dark room and the reason
on the deck.

### OpenRGB

Each device is a fixture, with one RGB cell per LED and no DMX address.
The server allocates its internal rendering space and sends only its own pixels.
The patch keeps the device name as well as its number so discovery can resolve
renumbered devices, and its location (where OpenRGB says it is plugged in) so
two devices of one model, such as identical monitors, keep their fixtures
whichever wakes first; while one is away, its fixture stays dark rather than
driving the other. A device patched before locations were kept is matched in
order, as before, and its location is learned the first time every device of
its name is listed. Devices must support a direct LED colour mode. Each
device is put in that mode before its first frame whatever mode OpenRGB
reports, since another client or the device itself may have left it: on a new
connection, after a device-list change, and again at every arm, also on a
connection still open from the show before.

Disarm or removal sends darkness and closes the connection; a connection stays
open while a device on it still owes its dark frame. OpenRGB has no
realtime timeout: another client/profile must restore the desired hardware
effect. Unavailable PCs generate warnings; other outputs continue. A device that
cannot take a frame (still connecting, asleep, behind) is passed over and holds
back neither control acknowledgements nor Hue; disarm and removal still wait for
one that has shown light to go dark. Missing devices
retry after 1 second, doubling to at most 30 seconds. Frames pause briefly while
discovery validates device numbers, then healthy devices resume at the normal
frame rate without replaying dropped frames. A device-list update or reconnect
retries immediately. OpenRGB never answers a request for a device it no longer
lists, so a device-list update that arrives while a device is being read
reconnects at once, without a back-off, instead of holding every reply behind it.

### Philips Hue

1. Create an entertainment area in the Hue app.
2. In Rig → Outputs → Philips Hue, discover the bridge or enter its address.
3. Press the bridge link button and pair; choose an area.
4. Add the area's lamps to the patch and place them on the plan.

Multiple bridges can stream simultaneously. A bridge supports one active
entertainment stream; stop another sync client before connecting. Lightshow checks
every area on the bridge before starting, including areas other than the selected
one. An occupied area is named in the bridge status and left to its owner; the
other bridges continue independently. Lightshow retries automatically when the
area is released.

A Sync Box, the Hue app or another controller can take an area at any time, so
every 10 s, armed or not, the server reads each enabled bridge's area list (GET
only, backing off to 60 s while the bridge does not answer). An area that another
app streams is shown before an arm and while armed: the header's status chip
reads **Hue busy**, and its **Hue** pill reads **busy** and leads to Rig → Outputs, where the bridge's card names the area
and the app id holding it, and preflight warns. The live state's `hue` list
carries one entry per enabled, set-up bridge, `{ id, label, status, occupiedBy,
problem }`, with `occupiedBy` `{ areaId, area, streamer }` or null and `problem`
the sentence to show, so a Home Assistant sensor polling `/api/state/live` sees it as
well. The lightshow never stops another app's stream; it is logged once when it
starts and once when it ends. An enabled, configured bridge whose stream fails degrades health
while outputs are armed. Starts require a verified application identity and a readable
bridge-wide ownership check; unknown or conflicting ownership leaves output stopped.
Stop waits for release before a replacement can start, including a removed and re-added
bridge or one renamed while keeping the same host. Duplicate configured hostnames
cannot start simultaneous sessions; host matching ignores case and a final DNS dot,
but does not assume different DNS aliases refer to the same bridge. Shutdown awaits
removed sessions too. A release failure remains visible and blocks reconnection until reconciled.
A timed-out DTLS handshake reopens the Entertainment
session after checking ownership again; retrying only the socket can leave a
stalled bridge unresponsive. Up to five one-second handshakes are attempted; then the session
closes and retries back off from 2 s to 60 s until the output is stopped. Pairing keys
are stored as secrets.

Hue frames leave from the engine thread's sender together with Art-Net, sACN, DDP and
OpenRGB, read from the same rendered frame before `hue.latencyMs` holds the others back.
A bridge gets a frame only when every other output took it, or when a blackout leaves
its lamps dark, so a pending Art-Net route retirement never lets new light reach Hue
first. That thread owns each bridge's DTLS socket and session; the main thread keeps
pairing, discovery, the area watch and the application identity, which it looks up on
arm for a bridge paired before it was stored. Disarming sends each streamed lamp a dark
frame, then releases the area; the disarm is acknowledged once those frames are out.
When the engine thread dies, misses its stop (1.5 s) or is replaced by the main thread,
the server releases the sessions it held by CLIP alone, and no thread connects to Hue
until that is done; the next stream stops a session of this application still running
before it starts its own. Disconnect refuses while lamps remain patched unless
`removeFixtures: true` is supplied.

Each physical lamp gets a profile built from its bridge capabilities: colour gamut,
its warm/cool white temperatures, or the fixed white it dims. It also keeps each
light's product name and CLIP v2 archetype (the fitting chosen in the Hue app, read
from the device, else the light); **Refresh lamp profiles** adds them for lamps
patched earlier. Gradient strips and
Play gradients are one fixture with ordered cells, one per entertainment section.
The profile travels with the saved show. Hue profiles are selected by discovery,
not imported or changed manually; UV is represented as visible violet.

Hue, WLED and OpenRGB fixtures have no DMX address. Internal rendering space starts
at universe 60000; small devices can share it, and each transport reads only its
fixture's pixels. It is never transmitted over Art-Net or sACN. `hue.latencyMs`
delays the other outputs relative to Hue; use `/api/hue/sync-test` to compare them.

A Hue lamp is streamed the levels the renderer computed before it rounded them into
the lamp's internal channels: the stream carries 16 bits per primary, and the lamps
resolve 11-bit brightness and 12-bit x/y. A slow fade near dark keeps its steps and
a dim colour its proportions (5 % of 255/128/0 is 12.75/6.4/0, not 13/6/0). The
rendered frame stays the authority: a channel streams its level only while the level
rounds to the byte the frame holds, and a blackout or retirement frame streams its
bytes, so whatever changes a byte after rendering holds on the lamp. Art-Net, sACN,
DDP, OpenRGB and the previews keep the bytes; the Stage draws a Hue lamp at byte
precision.

Existing Hue fixtures retain their IDs, positions, geometry, hardware limits and
channel bindings when loaded. Their compatibility profiles retain the original
colour rendering even when a bridge is offline. **Refresh lamp profiles** reads current capabilities while preserving
fixture and section identities. It keeps old strip sections as separate fixtures so
sequence, MIDI and room bindings remain valid. Unreadable or ambiguous lamps and
changed section counts are retained and listed in the response for review.

Each section of a Hue lamp records what it lights: the members (entertainment service
and segment) its channel had when the lamp was added, as `output.members` in
`output.channels` order. In the saved file they sit beside the show (`hueMembers`, by
fixture id, with the channels they belong to), so a build from before them still loads
the patch by its stored numbers; members that no longer fit their lamp are left out and
recorded again. The bridge numbers an area's channels itself and numbers them
again whenever the area's lamps or positions change in the Hue app, so the numbers are
read from the bridge: on each arm, after each session that ended while armed, when a
bridge or its area changes in the settings, and whenever the area watch sees the area's
grouping differ. An arm asks the bridge for its areas once; the lamps' names are read
again only when the grouping differs from the one last read. A grouping that differs is
followed from that answer at once and a running stream goes on; the patch and the log
follow when the names are read. Each section streams to
the one channel whose members equal its recorded ones; a changed number is written
back to `output.channels`, so the saved show, the Rig and room exporters keep the
current one. A lamp with a section whose members are no longer exactly one channel
(the area grouped its segments otherwise, or the lamp left the area) stays dark, and
the log and preflight name it, what it was patched for and where the area has those
lamps and segments now: remove it and add it again. After an arm or a session that
ended, a bridge's lamps stream once its area was read; a read that fails meanwhile, or
an area the bridge no longer has, is the bridge's failure, retried from 2 s to 60 s
while armed, and nothing is rewritten. A lamp saved without members adopts them once
from its stored numbers (logged), also when it arrives later (an older show imported, a
removal undone); one whose number the area lacks, names no lamp for, or is another
lamp's by that lamp's members, is reported instead. A renumbered lamp whose new number
a dark lamp still holds streams to it but keeps its saved number, so the patch never
names a channel twice; the number is taken up as soon as that lamp is removed. Adding a
lamp is refused while a fixture records one of its members or still holds one of its
numbers, and the answer says which. Preflight and identify resolve a bridge's lamps as
the stream does. A lamp that stops resolving while its stream runs gets
no further frames and keeps its last streamed colour until the session is released.

```mermaid
flowchart LR
  Saved[Saved fixtures and stable IDs] --> Load[Load and validate channel bindings]
  Bridge[Bridge lamp capabilities and ordered sections] --> Add[Add one fixture per physical lamp, recording each section's members]
  Load --> Refresh[Optional profile refresh / retain existing sections]
  Bridge --> Refresh
  Add --> Allocate[Allocate internal rendering space]
  Refresh --> Allocate
  Allocate --> Render[Renderer / hardware limits / blackout]
  Area[Area read on arm, after a session, on a settings change and a changed grouping] --> Resolve[Each section to the channel with its recorded members]
  Resolve --> Transport
  Render --> Transport[Each device reads its own cells]
```

### Hue flash handling

Hardware admission and rate limits apply to Hue lamps, including software
emulation of strobe-channel requests. Brightness-flash effects use `hue.strobe`
to choose their presentation within those limits:

- `flash` retains hard cuts and the effect's own background glow.
- `pulse` falls over 200 ms to a floor of 40/255, or the effect's own glow.

Authored Party attack/release envelopes are preserved in either mode.
Disco's automatic strobe retains its 200 ms fall on every lamp. The setting
does not rewrite these envelopes. Fixed-output energy effects also remain
exempt from palette override: White Strobe, Blinder, UV Wash and Kill keep
their output; Colour Strobe and Glow follow the override's first colour.

## Looks, palettes and cues

The base `pattern` accepts classic pattern ids or effect-preset ids. Effects lists the catalogue A to Z with
code-derived tags, filters it by tag chips and supports favourites; see
[Effects catalogue and tags](#effects-catalogue-and-tags).
Editing a built-in saves a copy; user presets are editable and deletable.
`GET /api/effects` exposes family parameter schemas and preset metadata.

Base looks, effects and the global override use one palette model and one editor.
The palette strip in Perform selects its destination: **Main effect** edits the selected look;
**Global override** replaces palettes across the stage, and is the palette Show's list picks. Effects with their own palettes receive
a temporary colour edit; their saved preset, pads and sequence clips remain unchanged.
**Colour distribution** chooses the first colour, colours across the effect, or colours
over time where the effect supports it. **Reset effect colours** restores the preset.
Selecting an effect again clears this edit; cues capture and restore it.
Strobe has one catalogue entry, starting on First colour, with First colour, Cycle palette
and White emitters settings. White and Colour Strobe pads and historical IDs retain their behaviour. Fixed white, UV
and blackout energy effects retain their dedicated output.

A palette contains 1–8 `colours`: `#RGB`, `#RRGGBB`, `#RRGGBBWW`,
`#RRGGBBWWAA` or `#RRGGBBWWAAUU`, plus `{ random: true }` slots. Named
`gradients` have ordered stops (`{ at, slot }` or `{ at, colour }`), `rgb`,
`oklch` or `step` interpolation, and optional wrapping. Named `sets` contain
up to four gradient roles; `gradientSet` and `gradientRole` select the active
role. Without authored gradients, effects keep their existing interpolation.

White and pale colours play only where they are picked: a white preset (Warm White, Cool
White, Lavender, Moonlight) in a colour slot, White Strobe, Blinder, Strobe's White emitters,
and the palettes whose name says white (Arctic, Lunar and Whiteout among the looks, White Off
and White strobe among the party tables). Pale is what an RGB lamp shows with its red, green
and blue sharing half its peak or more (HSV saturation 0.5 or less, the white, amber and UV
dies folded in): the white presets fold to 0.23–0.50, every saturated one to 0.81 or more.
The other looks, the effects' own colours, the defaults new colours start from, random
palette draws, the auto show and the energy hold button carry none. Two colours that are not
pale never meet in a pale one, in a gradient, a fade or a layer over the background: where
their straight mix would (cyan and magenta in lavender, red and cyan in grey, amber's die over
a teal), they go round the hue wheel the short way, and the white, amber and UV dies give only
as much of that light as it has room for. An effect over a Fixed or filled background is at
most full.

`POST /api/set` accepts `basePalette` and `overridePalette` bodies, or null.
`POST /api/set` accepts `effectColours: { pattern, palette?, mode?, bands? }` for the selected
main effect, or `null` to reset. `pattern` must match the selected effect; stale edits
are refused before other fields change. Palette bodies retain gradients and all
six channels. Palette-only edits preserve effect phase. Distribution changes follow
the effect's normal parameter-change behaviour. A global override still takes precedence.

`PUT /api/palette-override` accepts the same body or `{ paletteId }`.
`paletteOverride` and `paletteOverrideId` remain compatible with existing
clients. Old indexed palettes retain their curated 2/3/4-colour variants;
old palette files, presets and cues load without losing colours or Random.
The lists offer the stage palettes and **TycStation**, with the palettes saved
here. The two- and three-colour tables the party effects came with are what
those effects draw from and are not offered; their ids still work through REST
and Home Assistant. The **TycStation** palette (`tycStation`) holds the
product mark's two colours, blue and red; violet is what the two make where
they mix, not a colour of its own. The mark is written as screen colours
(`#5AA2FF`, `#FF4A3D`), which are tinted for a dark page; the palette holds
the pure colour of each, its strongest channel alone at full (`#0000FF`,
`#FF0000`). A colour between two channels keeps a share of the weaker one
however far it is saturated, and a lamp with white LEDs fills that up with
white. As the global override (`PUT /api/palette-override` with
`{ "paletteId": "tycStation" }`) it colours every lamp's effect. The shared editor and the active colour slot offer hue,
saturation and brightness sliders. RGB edits retain the white, amber and UV
emitters, available as separate numeric fields. **Generate a hue pair** controls
the starting hue, angular separation, saturation and brightness; it fills the
editor draft, which can then be applied or saved as a palette. The library offers
every built-in and saved palette in either destination.

### Bands

Show and Effects colour the main effect in the **Bands** card. A Disco (the band
effect) shows its channels: Bass, Voice and Treble for Spectrum, one channel for
Peak or Neural. Each has a level meter (Spectrum: the band's power against twice its
hit gate, the gate at the middle mark), **Enabled**, **Fade** and **Fast Pulse**, and a
strip of the colours it plays, which opens its colours. A control that cannot act is
hidden: a band switched off shows only Enabled, Fast Pulse and the fade brightness only
act through Fade, Neural ignores them.

While the picture sets the colours (the **Visualizer** picture source with a picture
arriving) the card shrinks to one line, **Colours follow the picture**: its colour controls would change nothing. Switching
it off chooses **Effects** as the picture source, which gives the colours back to the effect.

A band's colours are either a **hue range** or an ordered sequence of up to eight colours:

- A hue range is two points on the rim of the colour wheel, joined round the rim. Each hit plays a hue
  drawn evenly from the start handle up the wheel to the end handle; with the start
  past the end the range wraps across red. **Steps** plays only the two end hues.
- A sequence plays in its order, spread evenly from the first colour to the last.
  **Blend** mixes neighbours in OKLCH (yellow to blue passes teal, not grey); **Steps**
  gives each colour an equal share and plays it whole, dark colours included. The
  strip is drawn from the same function the lamps play.
- Spectrum and Peak hits draw their place on the bar at random from the effect's seed;
  Neural places pitch on it, low notes at the left. The release keeps the colour at
  the channel's fade saturation.

Open a band's colours to edit them on the **colour wheel**: hue round the ring (red at
the left, rising clockwise), saturation from the white centre to the rim. Each colour is
a numbered point; the **sequence path** joins them in order (dashed for Steps, round the
rim for a range). Drag a point to recolour it (a range's points stay on the rim); tap an
empty place to add the next colour, up to eight; a drag that starts on an empty place
adds nothing. A point sits where its colour plays on a lamp without white, amber and UV
dies, so a colour with one of them in it is paler than its red, green and blue alone; a
point dragged is the colour of its new place, at the brightness it showed, with no white,
amber or UV left in it. A range given a third colour becomes a sequence of its two ends and the
new colour. Beside the wheel the **colour order** lists 1st, 2nd, … with each colour's
hex (tap it for a colour picker): drag a row's handle or press Up/Down on it to reorder,
× removes, and choosing a row picks its point. **Add colour** adds one from the keyboard.
Below the wheel **Fade brightness** sets the level the band fades to after a hit (its
`fadeBrightness`). Then **Blend** or **Steps**, and the searchable palette list: **Hue
range** first, then every built-in and saved palette with its preview, which loads its
colours as points (**Manage palettes** edits the saved ones). Wheel points take the arrows:
Left/Right turn the hue, Up/Down the saturation (**Shift** for ten). Edits are the main effect's temporary edit
(`effectColours.bands`): they play at once without restarting the Disco, reset with
**Reset** or another effect, and are captured by cues.

Any other effect keeps its own palette: the card shows it on the same wheel, colour order
and palette list, with its **Colour distribution**. On Show that card is split: **Palettes**
names the selected palette over the list, and **Edit colours** folds the wheel and the order. A palette with authored gradients
keeps its length and order there. The band ranges do not
recolour other effects: their palettes are authored per look.

A Disco channel saved before Blend and Steps (`useAmbience` with a `palette` and no
`mix`) keeps its earlier meaning: one colour a hit, its hue only, at the channel's
saturation. `POST /api/set` accepts `effectColours: { pattern, bands }`, `bands` being
up to five entries (one per channel, `null` to leave it) of `enabled`, `fade`,
`allowPulse`, `minHue`, `maxHue` (0–65535), `useAmbience`, `palette` (1–8 hex colours),
`mix` (`blend` or `steps`) and `fadeBrightness` (0–254); the result must validate as the
effect's parameters.

Random stage slots roll once when selected. Cues snapshot full palette bodies.
A sequence captures the override's colours, gradients and id; stop, unload
or completion restores that snapshot unless a manual palette change takes
over. Editing or deleting the saved palette cannot alter that snapshot.

Save a cue from the current look or supply a `look` explicitly. Recall restores
its pattern/effect, colours, masters, fixture overrides and strobe settings;
it does not save a held strobe as active. A cue carries no transport: recall
leaves a running show running and starts a stopped one, so the cue is always
seen (cues saved with `running` still load). Cues can be renamed, reordered,
recaptured and recalled by id or case-insensitive name.

## Voices and pads

A voice plays above the base or sequence. Strobe tier has priority; ordinary
voices use launch order, target specificity and start time. State summaries
include `id`, `source`, `label`, `mode`, `tier`, `kind`, `targets`, `launchSeq`,
`startedAt`, `until`, `hidden` and `spec`.

| Mode | Lifetime |
|------|----------|
| `hold` | Until release, disconnect or a missing renewal for 1.2 seconds |
| `once` | Its requested ms/beats or the preset's duration |
| `latched` | Until stopped; manual strobe-kind voices also obey the latch cap |

There are two banks of eight pads. Each stores
`{ bank, slot, label, accent, content, launch, quantise, targets }`.
`launch` is `once`, `hold` or `loop`; `targets` is `shared` or fixture ids.
`quantise` is beats: 0 launches immediately; a nonzero value waits for its
next grid while a base, voice or sequence is active. Otherwise it starts now.
Default energy and strobe pads launch immediately; other defaults use 0.25.

| Content kind | Result |
|--------------|--------|
| `preset` | A built-in or user preset with an effect spec |
| `pattern` | A saved lane/clip bundle played as one voice |
| `strobe` | Manual strobe while held, using the pad's targets and grid |
| `sequencePattern` | Insert a saved pattern into the loaded sequence |
| `null` | Empty pad; pressing returns 204 |

Saving rejects unknown content and legacy pattern ids without a corresponding
preset. Pattern voices map shared lanes to the pad targets and track lanes to
target fixtures in patch order. Hold and loop repeat the bundle; once plays it
once. Strobe content permits only hold, not once/toggle.

REST, Socket.IO and MIDI `padPress` share these launch semantics.
Renewal extends only an existing hold. Explicit stop revokes the old token;
it cannot relaunch until released or absent for 1.2 seconds. MIDI holds also
end on port loss; a missing note-off is bounded by the strobe cap for a strobe
pad and five minutes for other pads.

Legacy energy ids remain available: `white-strobe`, `color-strobe`, `blinder`,
`uv-wash`, `kill`, `palette-strobe`. A momentary hold can cover a latched energy
and reveal the latch again on release. Explicit stops clear the latent intent.

### Matrix

Hold up to eight cells. Each contributes a colour to one board voice; equal
colours remain separate touches. Modes are `fireworks`, `flashes`, `pulses`,
`cycle`, `solid`. Cell holds expire without renewal; releasing the final cell
stops the voice. Stop-all or disarm clears the board and pending changes.

Choose a built-in or saved palette for the grid. Gradient palettes are sampled
into eight cells; ordinary palettes show their colours, including white, amber
and UV channels. Random entries resolve once per selection or Reroll. Shuffle
palette selects another palette. Lock colours turns taps into a retained
selection while this browser keeps renewing its lease. Unlock, Release colours,
changing palette, leaving the view, losing focus or disconnecting releases it.
Locked colours are not restored after a restart.

### Strobe

| Field | Values/default |
|-------|----------------|
| `palette` | 1–6 RGBWAUV hex colours; the fresh look's red, Congo blue, cyan and magenta |
| `function` | `palette` default; `ramp-up-down`, `ramp-up`, `ramp-down`, their `-rnd` variants, `random`, `break` |
| `speed` | Program speed 1–255; 128 |
| `flashesPerSecond` | Integer 1–5; 2 |
| `continueBetween` | `true`: underlying look between flashes; `false`: black |
| `clock` | `beat` default, or `wall` |
| `brightness` | 0–1 |
| `onMs`, `blackMs` | Fixed at 100 ms each |

Beat clock uses the finest beat division under the configured rate and cycles
colours; wall clock uses seconds and random palette selection. Bursts accept
100–30,000 ms. `/api/strobe/off` stops all manual strobe-kind voices, including
API/pad launches. Latches are capped by `safety.strobeMaxLatchSec`.

Drawn programs use the beat clock and their own speed; `flashesPerSecond` and
`clock` select the palette-flash behavior. Programs also render Hue bulbs, spots and strip sections within their device
limits. The same curves drive the legacy look strobe, while Standard
uses a verified hardware channel or software fallback. Shapes are applied
before device flash guards, so ramps, random flashes and bursts obey fixture
limits. Manual programs and palette flashes share admission history across
voice replacements. Hue admission measures the final RGB sent to each bulb or
strip section, including mixed RGB/white emitters, master levels and transitions.
The global flash limiter, acknowledgement and blackout
still apply; older saved strobes default to palette flashes.

## Sequencer

Live sequence status includes `activeClips`, naming the clips currently winning on patched fixtures.

Create a sequence in Sequence, or load one from its shelf. A new sequence has
one shared lane and 4/4 at the current BPM. Edit exposes name, lanes, clips,
mute/solo, pattern insertion and save/duplicate/delete. Deleting a saved
sequence requires confirmation; Unload releases the current sequence.

Unsaved changes are marked, and replacing or unloading them asks for confirmation.
Timing and playlist settings are under Edit; saved tempo, music mode and initial
palette take effect on Play. Select a clip to edit its timing/targets or open its
effect settings. Apply to clip embeds that edited effect without changing its
source preset. **Hold on live rig** launches a live voice using the clip's targets and releases on exit.
Playlist rows move the playhead by click or keyboard without starting or stopping
the programme. Select the sequence with **Select sequence**, under the transport, then start or stop it with the header's Play. Saved patterns can be renamed, mapped to lanes or deleted.
Clips can carry a name; selected clips can be grouped, moved together by beats
or lanes, and ungrouped. Command rows have Run now.

Undo and Redo cover whole edits of the loaded sequence, up to 50 steps, and are
shared by every client; loading another sequence clears them. The loaded
sequence, its playhead and any unfinished take autosave to
`config/sequence-workspace.json`. A restart reopens that document stopped; a
pending take opens in Review and is never kept or played automatically. A
recovery file that cannot be read stays untouched and autosave pauses until
"Archive recovery file and use current show" renames it aside.

Show audio and pads captures the Party audio response, all sixteen pads and the
active pad layout into the loaded sequence's `performance`. While such a show is
loaded, Perform edits its copy, not the global defaults; Use global setup
removes it. A named pad layout stores pads with fixture slots instead of ids;
applying it previews the mapping onto the show's track lanes, or the patch order
without track lanes, and refuses unmapped slots. Missing pad content is listed
and only left empty after it is explicitly allowed.

Starter playlists and generator offers the Universal and Bonus Entertainment
sets, the rig-compatible library, the whole library or an empty playlist.
Rapid-flash effects are omitted unless included; self-paced strobes and classic
looks are always omitted and listed with the reason.

| Field | Meaning |
|-------|---------|
| `mode` | `arrangement` or `playlist` |
| `lanes` | Up to three shared lanes; at most one track lane per fixture |
| `clips` | `id`, `laneId`, `startBeat`, `lengthBeats`, `loopBeats`, exactly one `presetId`/`effect`, `targets`, `mute`, optional `name` |
| `clipGroups` | `{ id, clipIds }` with at least two clips; a clip belongs to one group |
| `commands` | Palette, tempo, brightness or goto commands at beats |
| `automation` | Tempo or brightness automation |
| `loop`, `snap`, `timeSignature`, `bpm`, `musicMode` | Loop bounds, grid and timing |
| `options` | `autoplay`, `shuffle`, `randomPaletteOnLoop`, `initialPalette`, `randomizeInitialPalette` |
| `performance` | Optional show-owned `{ master, pads, activePadLayoutId }` |

A track clip wins over shared lanes; a later shared lane wins over an earlier
one; later clip start wins within a lane. Solo excludes other lanes and mute
still suppresses a soloed lane. Missing target fixtures receive nothing.
Playlist mode requires one shared lane with non-overlapping chronological rows.

| Transport | Behaviour |
|-----------|-----------|
| Global Start | Start the selected sequence, or resume its paused timeline |
| Pause | Hold sequence position while selected clips continue looping |
| Global Stop | Clear programme and pad foreground; show only the background, preserving Freeze, Blackout and Arm |
| Unload | Clear the loaded document after global Stop; does not start Look |
| Next/previous/shuffle/jump/seek | Select another position or clip |
| Resync | Align to beat or bar; 6/8 is three quarter-note beats per bar |

Without a future loop, an arrangement ends at the bar after its final clip or
command. A playlist ends after its last row unless autoplay is off or shuffle
continues selection. Natural completion releases the look and reports `ended`;
the next Play starts from the beginning. Recording can continue beyond that end.

Patterns are reusable lane/clip bundles: capture a range or insert a saved
pattern at a beat. Capturing includes complete intersecting clips and can
expand the returned range. A pattern pad plays the bundle as a voice instead.

Punch recording stages pad launches after count-in. `overdub` adds clips;
`replace` removes whole overlapping clips on the written lanes/fixtures.
Starts/ends snap to the nearest grid, ties away from zero, minimum one quantum.
Empty pads and strobe pads record nothing. Keep validates one transaction;
conflicting edits return 409 and retain the take. Discard changes nothing.
Saving the loaded sequence to the shelf remains a separate action.

A kept take reports `added`, `removed`, `range` and `beyondRange` for removed
clips extending outside the take. State includes transport, beat/bar, lane
selection and recording status; `sequences` and `sequencePatterns` provide the
shelf summaries. The shelf permits 64 saved sequences.

## Safety

The photosensitivity acknowledgement is asked every time the outputs are armed:
the **Arm** button opens the warning, and confirming it acknowledges and then arms.
It holds until the disarm; a disarm and a server start end it, so the next arm
asks again. While the outputs are disarmed nothing reaches the rig and nothing
waits for it: there is no notice and no question, previews play, rapid effects
are accepted, and `GET /api/safety` and the state report
`photosensitivityAcknowledged: true`. A remote that arms (MIDI, the
API) gives it with `POST /api/safety/acknowledge` before or after its arm.
Armed without it, rapid-flash presets/voices,
strobes, rapid sequence content and rapid Matrix modes are refused, and so are
the seven classic programs that strike flashes (Flash Chase, Flash Scatter,
Flash Alternate, Flash Burst, Strobe Core, Ring Strobe, Ring Backlit, marked
Rapid ⚡). Named by hand they are refused; reached any other way (a saved bar
picture) they render and preview dark. A strobe burst the live director picks is
refused the same way; the director logs the refusal and plays on. REST
returns `409 photosensitivity acknowledgement required`; socket commands
return `error-msg`; MIDI reports the refusal. Stop/release remains
available. Armed without it, the **Strobes locked** indicator in the header's status
details and in Perform opens the warning.

| Control | Scope |
|---------|-------|
| `safety.strobeMaxLatchSec`, default 60 | Maximum manual strobe-kind latch lifetime, regardless of launch route |
| `safety.hdFlashIntervalMs`, default 350 | Per-lamp bright-rise interval for the Party effects (`hd.*`); not Disco or every effect family |
| `safety.flashLimit`, default false | Limit large-area flashing to three flashes per second, from the frame it is switched on: the room's light is followed while it is off, so a strobe already running is held from that frame |
| Master blackout | Darken the show while retaining output ownership |
| Disarm | Darken/release output streams and clear voices; programme, Freeze and Blackout remain unchanged |

Other rapid loop/latched effects do not inherit the manual strobe cap.
Hue flash/pulse adaptation preserves the exemptions described under
[Hue flash handling](#hue-flash-handling).

A browser visualizer's picture, from either page, reaches the rig only as a
pixel-input or room-picture lease: a claim needs armed outputs and the
acknowledgement, and in the renderer every unit it paints passes the per-unit
hardware rate limit (`maxFlashHz`, 20 Hz for DDP and DMX by default) and, with
`safety.flashLimit`, the large-area limiter, before the master and blackout. The
screen itself shows the page as it renders; neither page's screen picture is
flash-limited.

## Music and audio

### Live input

The live input hears the music as it plays: what this computer plays (WASAPI
loopback on Windows, the output's monitor on Linux) or an input, such as a line-in
off the booth. Enable it in Music → Live input, choose what it listens to and the device, and
check that it says **Listening**. The server runs `src/live_input.py` as a
subprocess under a Python that has the packages in `requirements.txt`:

```bash
python -m pip install -r requirements.txt
```

`live.pythonPath` (Music → Live input → Python) names the interpreter; blank
detects one, trying a `.venv` in the data directory first and preferring an
interpreter that has those packages. Preflight's Python check names what is
missing. Nothing downloads models. What the live input reads from the sound, its
events and its tuning are in [Live input analysis](docs/audio-analysis.md).

The live input analyses every hop (256 samples at 22.05 kHz, about 86 a second)
and reports each one until it has heard 3 s of digital silence under −80 dBFS;
then it reports four states a second, marked `quiet` in the state's `live` block.
The first sound returns it to every hop at once, at most 93 ms late that once.
While a page subscribes to the `samples` topic, the live input also sends each
block it reads, mono 16-bit, before analysing it; with no subscriber it sends none.
On its stdout NDJSON this is `{"type": "pcm", "on": true}` on stdin (answered with
the same line; `"on": false` stops it) and then, per block,
`{"type": "pcm", "end", "rate", "at", "dropped", "data"}`: `end` the stream's sample
count after the block's newest sample, `at` the wall clock (seconds) when the block
was read, `data` the samples as 16-bit little-endian base64, `dropped` how many
blocks it left out so far. While it wants samples the server writes back, for each
state and sample line it reads, how far it has read: `{"type": "pcm", "read": <stream
seconds>}`, and none while more than 4 KiB of them wait unread in the process's
stdin. A sample line goes out only while the server has read to within 1024
samples (46 ms) of the block before it; otherwise the block's samples are left out
and counted. The count since the server started is `samplesDropped` in the state's
`live` block (`GET /api/state`, and the Socket.IO state). So a server that reads slowly or stops never finds more than that much
sample data ahead of fresh samples, and a sample line never fills the pipe the state
and event lines need: those stay whole, lossless and in order, written by the same
thread, and keep the pace they have without a subscriber. This rests on the read
receipts, so it holds on every platform; it assumes the pipe holds a few kilobytes
beyond those 1024 samples (Linux's holds 64 KiB; the Windows pipe was not measured).

The auto show is the live director (`src/show/live-director.ts`). It plays while
Auto is the programme and the live input listens, and answers what it hears: a new look on a section change, cut when the
music rises and faded when it falls; Rising Wall, or the pattern at double pace,
over a build-up; a burst in the look's colour on a drop (never White Strobe or Blinder); now and then an accent on a spike; dark in a
silence, with a new look when the music returns; and a new look after sixteen bars
without a change. It picks only looks the rig shows (see
[Spatial effects](#spatial-effects)). A look picked by hand holds as described under
[Views and controls](#views-and-controls). The state's `live.director` is
`{ active, pattern, silent, holding }`; `pattern` is `null` while the director has set no effect.

A look takes its four colours from the saturated colour presets, without Amber: on a rig
it is mostly bright light. Three switches on Music's **Auto show** panel choose what the auto
show changes (`autoShow` in the settings). Each is on by default, saved as it is switched and
applied from the director's next look or event; none undoes what is on the rig:

- **Effects** (`autoShow.effects`): the effect of each look, and Rising Wall over a build-up.
- **Colours** (`autoShow.colours`): the four base colours of each look. A palette picked on Show
  is the show's and plays over them, until the list's first row there takes it off.
- **Accents** (`autoShow.accents`): the burst on a drop or a spike, and the doubled pace of a
  build-up. Off, the director leaves the beat division alone, except to end a build it doubled.

With Effects and Colours both off a new look changes nothing. Silence still turns the rig dark,
and a look picked by hand still holds.

### Clock and sync

Patterns keep time by the live input's beat while it listens, else by the free
clock (Tap). `clock.tempoMode: 'manual'` stops following the live input and keeps
the free clock.

Tap, type or nudge takes the tempo by hand until the live input locks to something new.
Follow, or `POST /api/tempo/auto`, returns immediately to automatic timing.
BPM accepts 20–300 including fractions. Divisions are 1, 2, 4, 8 and 16.
A playing or paused sequence and active/pending voices keep the free clock
running even with `running: false` for the base.

State `clock` is `{ source, bpm, byHand, beatPos, epoch, at }`, with `source`
`live` or `tap` and wall-clock milliseconds in `at`. Extrapolate as
`beatPos + (now - at) / 60000 * bpm`; reset interpretation on a new `epoch`.
Do not extrapolate a stopped Tap clock with no base, voice or active sequence.

`live.latencyMs` (−500 to 500) accounts for the room's audio path. Hue latency separately
delays the DMX outputs to align with Hue lamps.

### Audio modes

| `audio.mode` | Behaviour |
|--------------|-----------|
| `off` | Effects use their own loops without audio triggers |
| `tempo` | Default; musical tempo without live reactive levels |
| `reactive` | Live levels drive reactive, Disco and Audio-reactive effects |

With no input, reactive effects use their tempo behaviour. Master controls
include sensitivity, smoothing, attack (up to 2 s), release (up to 5 s),
threshold, reactive depth and brightness. `ldjTrigger` defaults to 0.3.
The highest applicable voice, then sequence clip, then base owns each detector;
otherwise configured defaults apply. `/api/audio` reports detector ownership.

## MIDI

Select input/output ports in Settings → MIDI. Only the selected ports open;
**none** leaves that direction disconnected, and an unavailable port is never
replaced automatically. The list refreshes every two seconds while Settings
is visible and excludes the server's own RtMidi ports.

Learn binds the next matching control to an action; parameters such as cue,
fixture, bank and slot belong to that binding. Optional MIDI channel restricts matching. Reset restores the
built-in X-Touch Compact map. Custom maps live in `config/midi-map.json`.

The classic layout remains the default, including existing saved mappings.
Choose **X-Touch show control** and **Apply layout** to use fixture brightness
trims, palette override buttons and an energy-effect selector on encoder 3's
push. The fixture faders then limit brightness without taking fixtures out of
the show. Applying a layout replaces bindings; **Undo** restores the previous
map. Merely selecting a layout changes nothing.

Actions cover transport, tap/tempo mode, patterns, colour slots, palettes,
energy holds, pads (`padPress` with bank/slot), cues, fixture controls and
master, strobe speed and BPM faders. Additional actions browse patterns, effects, pixel
pictures, colour slots, palette overrides and beat divisions; adjust fade time
and held-strobe rate; choose random looks/colours; double/halve BPM; stop effect
voices; fire a bounded strobe burst; or toggle the auto show. Browse patterns
covers every current look but the bars' pictures and the energy looks, Browse effects
the energy holds and strobes, and the bars' picture the Bars & panels looks, by the
[tags](#effects-catalogue-and-tags) the server sends; retired ids are in none of them.
Flashing actions use the same acknowledgement and limits as the browser controls.
Encoders detect whether the device sends positions
or relative steps, including two's complement and binary offset. Learn captures
that mode; keep turning until the capture completes. If the messages remain
ambiguous for two seconds, the requested binding type is retained. Button/LED
feedback follows the mapping.

Motorised fader feedback defaults on; disable `midi.controlFeedback` for an
echoing loopback. Touch sensors do not count as absolute fader values.
`midi.clockOutput` sends 24 pulses per beat plus start/stop on its own port.
`DEBUG_MIDI=1` logs incoming messages. A saved map that binds an action this
build no longer has (the auto show's intensity and sync faders) loads without
that binding, one warning in the log each.

### Default mapping — Behringer X-Touch Compact

Set the controller to **Standard MIDI mode** (Layer A) and select its ports in
Settings → MIDI. The built-in map accepts factory encoder positions and detects
encoders configured to send relative steps. The actions remain the same.

| Control | MIDI | Action |
|---------|------|--------|
| Encoder 1 | CC 10 (absolute position or detected steps) | BPM ±1 |
| Encoder 2 | CC 11 (absolute position or detected steps) | Master dimmer |
| Encoders 3–6 | CC 12–15 (absolute position or detected steps) | Fixture 1–4 dimmer |
| Encoder 7 | CC 16 (absolute position or detected steps) | Strobe speed |
| Faders 1–4 | CC 1–4 (absolute) | Fixture 1–4 dimmer |
| Fader 9 | CC 9 (absolute) | Master dimmer |
| Encoder push 1 | Note 0 | Tap tempo |
| Encoder push 2 | Note 1 | Toggle blackout |
| Encoder push 3 | Note 2 | Toggle play/stop |
| Encoder push 4–7 | Note 3–6 | Fixture 1–4 blackout |
| Encoder push 8 | Note 7 | Energy override (hold) |
| Button row 1 | Notes 16–23 | Patterns |
| Button row 2 | Notes 24–31 | 2 patterns + Colour A presets 1–6 |

## Global control contract

`GET /api/control` returns `{ ok, control }`. Send a deliberate action with the
last displayed `version: 1`, `session` and `revision` to `POST /api/control`, plus
`action` and optional `programme` (`look`, `auto`, `sequence`). Actions are
`select`, `start`, `stop`, `freeze`, `resume`, `arm`, `disarm`, `blackout`, `restore`.
`select` or `start` naming another programme while one plays switches to it in one
step, as the Auto show switch and the Sequence view's **Select sequence** do. Naming another programme
while nothing plays starts nothing and lets a stopped sequence's held picture go.
`control.layers` is true while a voice (pad), a held energy effect or Identify is on:
the layers Stop clears besides the programme.
A successful response follows the renderer acknowledgement. If none arrives
within 2 seconds the action fails and `control.fault` says so; an acknowledgement
that arrives later clears that fault and marks the revision applied. A 409 requires a
refresh and a new operator action; never fetch a newer revision and retry silently.
Protective Stop, Disarm and Blackout also accept stale revisions. While the renderer
is starting, enabling or releasing actions return 503 before changing state; the
protective actions remain available.

Freeze holds the complete logical picture, including background, pads, sequence,
pixels and Identify, before live masters and output safety. New or incompatible
fixture cells remain dark. Freeze does not pause programme time; Resume shows the
current picture and never starts a stopped programme. Pads pressed while frozen
are rejected, not queued. If the render worker loses its held picture, the server
reports that reason and holds dark until Resume. Blackout always darkens Identify
as well. Freeze under Blackout holds the underlying scene.

Content edits, cues and recovery cannot start, arm, release Freeze or release
Blackout. `/api/set` transport fields return 409. Global Stop ends the programme
and voices, and leaves background settings and the other global controls unchanged.

## Home Assistant integration surface

Use authenticated REST commands and a sensor polling `/api/state/live` (every
live key of `/api/state`, without its catalogues or the rig's `fixtures` and
`profiles`); the server
requires no Home Assistant-specific transport. Supply `X-Lightshow-Token` and
`Content-Type: application/json` for JSON bodies. Keep GET polling separate
from POST/PUT/DELETE actions. The page itself can sit in Home Assistant's
sidebar behind its login through a path-stripping ingress proxy that sends the
token header ([Under a path prefix](#under-a-path-prefix)).

| Integration function | API/state |
|----------------------|-----------|
| Ownership switch | `/api/control` actions `arm` / `disarm`; state `control.armed` |
| Programme and picture | `/api/control` actions `select`, `start`, `stop`, `freeze`, `resume`; state `control` |
| Master | `/api/master/:value`; `/api/control` actions `blackout` / `restore`; `masterDimmer`, `control.blackout` |
| Palette | `PUT /api/palette-override` with `{ paletteId }`; clear with DELETE; feedback `paletteOverrideId` plus materialised `paletteOverride` |
| Pads | Toggle or once; `pads.layout`, `pads.lit` |
| Voices | GET/POST/DELETE `/api/voices`; state `voices` |
| Strobe | PUT settings, POST on/off/burst; state `strobe`; burst 100–30,000 ms |
| Sequence | Load/unload and transport routes; state `sequence`, shelf `sequences` |
| Matrix | PUT mode and POST press/release; state `matrix` |
| Audio | GET/PUT `/api/audio`; state `audio`; reactive effects need reactive mode |
| Safety | GET `/api/safety`, explicit POST acknowledgement; state `safety` |
| Availability | `/healthz` for liveness; `/api/health` for diagnostics |

Disarm when releasing the rig to the house. Blackout alone does not release
Hue Entertainment, WLED realtime control or OpenRGB ownership. Every restart
is disarmed; an integration must deliberately re-arm. Disarm leaves programme
transport and the picture hold unchanged. If no programme, voice, sequence,
auto show or pixel input is active at every 10 s check for
`outputs.idleDisarmMin` minutes (15) is disarmed as `/api/outputs/disarm`
would. Surface a 409 safety refusal to the operator instead of retrying it as
an acknowledgement.

A disarmed show nobody attends is stopped. While disarmed and `control.playing`
or `control.layers` is true, `outputs.idleStopMin` minutes (60, in the live
state as `idleStopMin`) without an accepted control action and without a page's
`activity` event end it with the same `stop` the header sends, and one line is
logged under `component=control`. Polling, status reports and other requests do
not count, so a remote that leaves a disarmed programme running on purpose sets
`idleStopMin` to `0`. A sequence stopped this way starts from the top on its
next Start. Arming clears the count; armed, the show is never stopped this way
and the idle disarm above applies.

Each arm or disarm that changes the state logs one info line under
`component=outputs` with `armed` and `via`: `rest` (the three
`/api/outputs/*` routes or `PUT /api/settings`),
`schedule` (the idle disarm, with its `reason`) or `boot` (the forced disarm
at start). A request also gives its `route` (method and path, without the
query string), `remote` address and, when sent, `forwardedFor`, `userAgent`
and `client` (its `X-Lightshow-Client` header). Tokens, the query string and other headers are never logged.

## REST API

All endpoints return JSON. When a token is configured, send it as an
`X-Lightshow-Token` header or a `?token=` query parameter.

### State and transport

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/state` | Full current state (`armed` says whether anything leaves the machine; `wled`, while armed, whether each WLED takes the stream — see [WLED](#wled); `hue`, which Hue bridge another app's area holds — see [Philips Hue](#philips-hue)) |
| GET | `/api/state/live` | The live state alone: `/api/state` without the built-in catalogues (the `catalogs` keys, about 117 KB), `dmxSnapshot` or the rig's `fixtures` and `profiles` (most of the rest), for a poller such as a Home Assistant sensor. `rigRevision` changes whenever the fixtures or the profiles do |
| GET · PUT · DELETE | `/api/stage/room` | Private Stage room model; writes require the current `If-Match` revision. See [room format](docs/stage-room.md) |
| GET | `/api/stage/room/report` | Read-only: `{ ok, revision, units, unbound, shared, far }`, where the [Spatial effects](#spatial-effects) place each unit against the room bindings and the Rig plot |
| GET | `/api/stage/supply` | Read-only: `{ ok, reads, readAt, models, gaps }`, each WLED's current limiter as last read, which the Stage scales its light by; `?fresh=1` reads the boards again first. See [WLED's current limit](docs/stage-room.md#wleds-current-limit) |
| POST | `/api/set` | Patch state fields (JSON body); answers `{ ok, state }` with the live state, as `/api/state/live` gives it |
| POST | `/api/tap` | Tap tempo |
| GET · POST | `/api/control` | Versioned explicit global controls; see contract below |
| POST | `/api/play` · `/api/stop` | Retired ambiguous transport; returns 409 with upgrade guidance |
| POST | `/api/bpm/:value` | Set BPM (20–300, fractions allowed) |
| POST | `/api/bpm/adjust/:delta` | Nudge BPM |
| POST | `/api/tempo/auto` · `/api/tempo/manual` | Automatic tempo match on (follow the music) or off (keep the tapped or typed BPM); `auto` while on ends a tempo held by hand; answers `{ ok, tempoMode, clock }`, stored across restarts |
| POST | `/api/master/:value` | Master dimmer (0–255) |
| POST | `/api/blackout/on` | Protective compatibility alias for global Blackout; toggle/off return 409 |
| POST | `/api/pattern/:id` | Set pattern (e.g. `chase`, `rainbow`) or an effect preset as the base look; an unknown id is taken and plays nothing |
| POST | `/api/color/:slot/:index` | Set colour slot `a`–`d` (index 0–23) |
| GET | `/api/palettes` | The unified catalogue and legacy look sizes, plus the selected base |
| POST | `/api/palette/:id` | Write all four slots from a look (`{ size }` — 2, 3 or 4; default 4) |
| POST | `/api/energy/:id` · `/api/energy/off` | Latch an energy override (a voice; a strobe one is a 409 until the photosensitivity acknowledgement) · clear it, and end a latched strobe |

### Effects, palettes and safety

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/effects` | `{ families, builtin, user, palettes: { builtin, user } }` — every family with its parameter schema, the built-in presets, yours, and both sets of palettes |
| GET | `/api/effects/:id` | One preset (404 `No such effect`) |
| POST | `/api/effects` | Save a preset of your own (201 `{ ok, preset }`) |
| PUT · DELETE | `/api/effects/:id` | Change or delete one of yours; a built-in answers that it cannot be changed (save a copy) |
| POST | `/api/effects/command` | `{ cmd, arg? }` to the effect playing as the base look; answers once the renderer has decided (see [Looks, palettes and cues](#looks-palettes-and-cues)) |
| GET | `/api/palettes/:id` | One palette, built in or yours |
| POST · PUT · DELETE | `/api/palettes` · `/api/palettes/:id` | Save (201), change or delete a palette of your own |
| PUT | `/api/palette-override` | `{ colours: ['#RRGGBB', …] }` (1 to 8) or `{ paletteId }`: override effect palettes (fixed white, UV and blackout energies keep their output); random entries roll once per request; answers `{ ok, paletteOverride }` |
| DELETE | `/api/palette-override` | Remove it |
| GET | `/api/safety` | `{ photosensitivityAcknowledged, hdFlashIntervalMs, strobeMaxLatchSec }`; the first is true while disarmed |
| POST | `/api/safety/acknowledge` | Give the photosensitivity acknowledgement; it holds until the next disarm |

### Voices, pads, strobe and the matrix board

A refused effect for want of the acknowledgement answers
`409 photosensitivity acknowledgement required`.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/voices` | The running voices |
| POST | `/api/voices` | `{ effect \| preset, targets?, mode?, ms? \| beats? }` — `targets` `shared` or fixture ids, `mode` `once` (default, with `ms` or `beats`) or `latched` (no length); answers `{ ok, id }` |
| DELETE | `/api/voices/:id` · `/api/voices` | Stop one (404 `No such voice`) · all (`{ ok, stopped }`) |
| GET · PUT | `/api/pads` | The layout and the lit pads (`{ layout, lit }`) · a whole layout (`{ pads }`) |
| PUT | `/api/pads/:bank/:slot` | One pad's fields (bank 0–1, slot 0–7) |
| POST | `/api/pads/:bank/:slot/toggle` | Start or stop a pad as a loop |
| POST | `/api/pads/:bank/:slot/once` | Fire it once (`?ms=` for a length) |
| GET | `/api/show-setup` | The effective audio response and pads, whether the loaded show owns them, the fixture order and the layout names, with an `expected` revision token |
| GET · POST | `/api/pad-layouts` | The named pad layouts · save the current deck as one (`{ name, expected }`, 201) |
| GET · PUT · DELETE | `/api/pad-layouts/:id` | One layout · rename it or recapture the deck (`{ name, capture?, expected }`) · delete it (`{ expected }`) |
| POST | `/api/pad-layouts/:id/preview` | `{ mapping? }` — fixture slots onto the current order, missing slots and missing content |
| POST | `/api/pad-layouts/:id/apply` | `{ expected, mapping?, allowMissingContent? }` — replace the deck; 409 for unmapped slots, missing content not allowed, a stale `expected` or a take awaiting review |
| GET | `/api/strobe` | `{ active, mode, settings }`, as every strobe route answers |
| PUT | `/api/strobe` | Strobe settings, any of them (see **Strobe**) |
| POST | `/api/strobe/on` · `/api/strobe/off` | Latch (ends at the cap) · stop every strobe voice |
| POST | `/api/strobe/burst/:ms` | One burst, 100–30,000 ms; any other length is a 400 |
| GET | `/api/matrix` | `{ mode, colours, voice }`, as every matrix route answers |
| POST | `/api/matrix/press` · `/api/matrix/release` | `{ colour: '#RRGGBB', token? }` — touch a cell (up to eight at once) · `{ colour }` or `{ token }` — let go |
| PUT | `/api/matrix` | `{ mode }`: `fireworks`, `flashes`, `pulses`, `cycle` or `solid` |

### Sequencer

Transport routes answer `{ ok, status }`; with no sequence loaded they answer
409.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/sequence` · `/api/sequence/status` | The loaded sequence, its clip table as the engine plays it (`table`) and its status · the status alone |
| PUT | `/api/sequence` | Load a whole sequence, or `{ id }` of a saved one |
| DELETE | `/api/sequence` | Unload it: nothing is loaded, a running take is dropped, and the look is the rig's base again |
| GET · POST | `/api/sequences` | The saved sequences · save one (201; 409 if the id is taken) |
| GET · PUT · DELETE | `/api/sequences/:id` | One saved sequence |
| POST | `/api/sequence/pause` · `next` · `prev` · `shuffle` | Timeline tools; programme Start/Stop use `/api/control`; legacy play/stop return 409 |
| POST | `/api/sequence/seek/:beat` · `/api/sequence/jump/:clipId` | Go to a beat · to a clip |
| POST | `/api/sequence/resync/:boundary` | `beat` or `bar` |
| POST | `/api/sequence/loop` | `{ on, startBeat, endBeat }` |
| GET · POST | `/api/sequence/patterns` | The saved patterns · save one (409 if the id is taken) |
| GET · PUT · DELETE | `/api/sequence/patterns/:id` | One pattern |
| POST | `/api/sequence/insert-pattern` | `{ id, atBeat }` into the loaded sequence |
| POST | `/api/sequence/capture-pattern` | `{ fromBeat, toBeat, laneIds, name }` from the loaded sequence (201) |
| POST | `/api/sequence/record` | `{ mode: 'overdub' \| 'replace', countInBeats?, quantise? }` (0–1024 and 0–64 beats, default 0) — start a take |
| POST | `/api/sequence/record/stop` | `{ keep }` — keep or discard the take; answers `{ ok, added, removed, status }`, and for a kept take that wrote something `range: { fromBeat, toBeat }` and `beyondRange: [{ id, laneId, startBeat, lengthBeats, beforeBeats, afterBeats }]` |
| POST | `/api/sequence/record/review` | Stop the take's capture and keep it pending for Keep or Discard |
| POST | `/api/sequence/undo` · `/api/sequence/redo` | `{ revision }` — step the shared edit history; 409 unless `revision` is the loaded sequence's current one |
| GET | `/api/sequence/workspace` | Recovery status (`dirty`, `recovered`, `pending`, `blocked`, `error`) and the autosaved document |
| POST | `/api/sequence/workspace/start-fresh` | Rename an unreadable recovery file aside and resume autosave from the current sequence |
| POST | `/api/sequence/setup` | `{ expected, action: 'capture' \| 'global' }` — store the current audio response and pads in the loaded sequence, or remove them |
| POST | `/api/sequence/command/:id/run` | Run one command row now |
| GET · POST | `/api/sequence/generator` | The playlist templates · `{ template, name?, lengthBeats?, includeRapid? }` → `{ sequence, skipped, rapid }`, nothing loaded |
| GET · PUT · DELETE | `/api/performance/automation` | Live tempo/brightness automation status · `{ axis, settings }` start one axis (409 while a sequence plays or the look is stopped or blacked out) · stop both |
| GET | `/api/performance/input` | The live input's latest tempo reading for tempo capture |

### Audio

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/audio` | The audio settings, the levels heard and the detectors |
| PUT | `/api/audio` | `{ mode?, master?, ldjTrigger?, scopeId? }` — `master` by field, the rest kept; with a show-owned setup loaded, `master` edits that show, and a `scopeId` naming another show answers 409; answers `{ ok, changed, settings, detectors }` |

### Fixtures, profiles and shows

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/fixture/:id/override` | Set a fixture override (JSON body) |
| POST | `/api/fixture/:id/blackout/toggle` · `/api/fixture/:id/clear` | Per-fixture blackout / clear |
| POST | `/api/fixture/:id/max/:value` | Fixture maximum brightness (0–255) — scales the fixture's output; not an override |
| POST | `/api/fixtures` · DELETE `/api/fixtures/:id` | Add / remove fixtures. With no body, one generic par behind whatever is on the default universe; with `{ profileId?, count?, universe?, address?, label? }`, `count` (up to 64) of that profile one after another, on into the next universe when one fills (a strip on universes of its own); answers `{ fixtures: [ids], placed: [{ universe, address }] }`. A Hue lamp profile is refused: Hue lamps are added with `POST /api/hue/:bridge/add`. DELETE answers with the fixture and its index |
| POST | `/api/fixtures/restore` | Put a deleted fixture back (`{ index, fixture }`) |
| POST | `/api/profiles` · DELETE `/api/profiles/:id` | Register / remove a fixture profile (`cells` makes it an LED bar, `grid` a panel; `defaults: [{ offset, value }]` holds undriven channels off 0) |
| POST | `/api/profiles/bar` | Build and register an LED bar profile from `{ id, name, cells, firstChannel, order, stride?, dimmer?, strobe? }`; `?dryRun=1` answers with it without registering |
| GET · POST | `/api/show` | Export / import the patch |
| GET | `/api/wled/discover` | Ask the network for WLEDs (mDNS): `{ devices: [{ host, name, leds, rgbw, matrix, version, segments, patched }] }` |
| POST | `/api/wled/add` | Add a WLED to the patch from `{ host, label?, segments? }`: its profile from `/json/info`, with internal allocation and no DMX address, sent DDP. With `segments: true`, a fixture for each segment in its `/json/state` not patched yet: `{ fixtures, profiles, info, segments }` |
| POST | `/api/ddp/add` | Add a DDP pixel device that is not a WLED from `{ host, label?, columns, rows, position? }`: 2–4096 RGB pixels row by row from the top left, internal allocation, no DMX address, output `device: 'generic'`; `position` is `{ x, y, height? }` as on the plan. Answers `{ fixture, profile }`; a host already patched is 409 |
| GET | `/api/openrgb/discover?host=&port=` | Ask an OpenRGB SDK server for its devices: `{ host, port, devices: [{ index, name, type, leds, direct, location, patched }] }` |
| POST | `/api/openrgb/add` | Add devices of an OpenRGB server to the patch from `{ host, port?, devices?: [index], label? }` — those named, or every one with LEDs not patched yet — each a fixture with a cell per LED and no DMX address, sent over the SDK: `{ fixtures, profiles, devices }` |

### Outputs

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/outputs/disarm` | Protective compatibility alias: darken and end all output streams, clear voices, preserve programme and global latches. Legacy arm/toggle and `outputs.armed` settings writes return 409 |
| GET | `/api/artnet/nodes` | The Art-Net nodes that answered, with the universes each outputs, and whether frames are being routed by them; `?scan=1` asks the network now |
| GET | `/api/network/interfaces` | This machine's IPv4 addresses and their broadcast addresses, for sACN's network and the Art-Net target |
| POST | `/api/artnet/identify` | `{ address, universes?, seconds? }`: send the node ArtAddress *locate* (and *normal* after), and identify the fixtures on the universes it outputs |
| GET | `/api/sacn/sources` | The other sACN sources heard, and `conflicts`: universes this rig sends that one of them sends too; `?listen=1&seconds=` listens (again) |

### Identify

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/identify` | `{ fixtures?: [ids], universes?: [n], seconds? }` — those fixtures, and everything on those universes, show themselves for `seconds` (default 8, up to 60; 0 stops). Answers `{ ids, remainingMs }`; the live state carries it as `identify` |
| POST | `/api/identify/stop` | Stop identifying, a streamed WLED or OpenRGB device included |
| POST | `/api/wled/identify` | `{ host, seconds? }`: through the patch when the WLED or another DDP device is in it (`via: 'patch'`), else a WLED's picture streamed over DDP (`via: 'device'`) |
| POST | `/api/openrgb/identify` | `{ host, port?, device, seconds? }`: through the patch when the device is in it (`via: 'patch'`), else its picture streamed over the SDK (`via: 'device'`, with `leds` and `name`) and the device put back after |
| POST | `/api/hue/:bridge/identify` | `{ lamp, seconds? }`: the lamp of the bridge's area through the patch (`via: 'fixture'`), else the bridge's own identify (`via: 'bridge'`) |

### Cues

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/cues` | Every cue, with its full stored look |
| POST | `/api/cues` | Save a cue (`{ name }`, capturing the live look, or `{ name, look }`) |
| PUT | `/api/cues/:id` | Rename (`{ name }`), overwrite from the live look (`{ recapture: true }`), or replace outright (`{ look }`) |
| DELETE | `/api/cues/:id` | Delete a cue |
| POST | `/api/cues/:id/recall` | Put a cue on stage; answers `{ ok, state }` with the live state, as `/api/state/live` gives it |
| POST | `/api/cues/by-name/:name/recall` | Put the cue with that name on stage (case ignored), answered as above with its `id`; 404 when none carries it |
| POST | `/api/cues/restore` | Put a deleted cue back (`{ cue, index }` — what DELETE answered with) |
| POST | `/api/cues/reorder` | Reorder the stack (`{ ids }`); ids left out keep their relative order |

### Auto show

Auto is a programme of [`/api/control`](#global-control-contract) (`programme: 'auto'`);
starting it needs a listening live input (409 otherwise). `POST /api/auto/start` and
`/api/auto/stop` are retired and return 409. The live state's `live.director` says what
it is doing, and the settings' `autoShow` block (`PUT /api/settings`) what it changes
(see [Live input](#live-input)).

### MIDI and integrations

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/midi/ports` | List MIDI ports |
| POST | `/api/midi/connect` | Connect ports `{ input, output }` |
| GET | `/api/midi/map` | The live map, the action catalogue, and whether it is customised |
| PUT | `/api/midi/map` | Replace the whole map |
| POST | `/api/midi/map/reset` | Back to the built-in X-Touch layout |
| POST | `/api/midi/map/preset/:id` | Apply `classic` or `performance`; GET map lists available layouts |
| PUT | `/api/midi/map/binding` | Bind or clear one message (`{ kind, number, binding }`) |
| POST | `/api/midi/learn` | Arm learn; the request is held open until a control moves |
| POST | `/api/midi/learn/cancel` | Disarm learn |
| GET | `/api/live/devices` | The audio outputs and inputs the live input can hear, and its capture library |
| POST | `/api/preflight` | Run the pre-show check against the live subsystems |

### Philips Hue

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/hue/status` | Every bridge: id, label, address, whether it is on and paired, its area, what its stream is doing and `occupiedBy`, the area another app streams on it; plus `latencyMs` |
| GET | `/api/hue/discover` | Bridges Philips' cloud service has seen on this network |
| POST | `/api/hue/pair` | Pair with `{ host, label? }` — the bridge link button must have been pressed in the last 30 seconds. Answers `409` with `pressLink: true` if it has not. A new address is added to `hue.bridges` (as `bridge-1`, `bridge-2`…, on, with no area yet); one already there gets fresh keys. Answers the bridge and its areas |
| GET | `/api/hue/:bridge/areas` | Entertainment areas on that bridge, with their channel ids and lamp names |
| GET | `/api/hue/:bridge/lamps` | Its chosen area's physical `lamps` (id, name, product, archetype, `lights` with each member light's product, archetype and `contentOrder`, devices, ordered `channels`, capabilities and `shows`) plus authoritative `channels` with product, archetype and device/segment membership (each member's lamp `name`) and each member's `contentOrder` for room exporters. `contentOrder` is the light's `content_configuration.order` as the Hue app set it (`forward` or `reversed`: which end shows segment 1), null when the light has none or the bridge is still changing it |
| POST | `/api/hue/:bridge/add` | `{ lamps? }`: patch those lamp ids, or every unpatched lamp, with a bridge-derived profile and `output: { protocol: 'hue', bridge, channels, members }` (`members[k]`: the `{ serviceId, segmentIndex }` list of channel `channels[k]`). Legacy `{ channels? }` selects the lamps containing those channels. A lamp whose channel number a fixture still holds from before the area changed is refused by name (409), and listed as `skipped` when every unpatched lamp was asked for |
| POST | `/api/hue/:bridge/refresh` | Refresh existing lamp capabilities without replacing fixture IDs or channel order. Sections first follow their recorded members in the area (changed numbers are written back; a lamp saved without members records them by its numbers); returns `refreshed` fixture IDs and `skipped` entries with reasons, a lamp that no longer resolves among them |
| POST | `/api/hue/:bridge/disconnect` | Forget that bridge, keys and all. `409` while its lamps are in the patch unless `{ removeFixtures: true }` takes them along |
| POST | `/api/hue/sync-test` | Flash every fixture white once a second for 10 s, to tune `hue.latencyMs` |

`:bridge` is an id from `/api/hue/status`. Credentials are never returned by any of these —
`/api/hue/status` reports only whether a pairing exists, and `GET /api/settings`
lists the bridges with their keys blanked. The bridges themselves are ordinary
settings under `hue.bridges`, saved through `PUT /api/settings`: an entry sent
back with blank keys keeps the stored ones, an entry left out is forgotten, and
a file from before several bridges were possible loads its one bridge as
`bridge-1`.

### Settings

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/settings` | Redacted values, secret-presence flags and pending restart keys |
| PUT | `/api/settings` | Update selected settings groups/fields |
| POST | `/api/settings/token/suggest` | Generate a token suggestion; apply it through settings |

### The server

| Method | Path | Description |
|--------|------|-------------|
| GET | `/healthz` | Liveness: `{ ok: true }`, no token needed |
| GET | `/api/health` | Status (`ok` / `degraded` / `failing`), problems in words, uptime, engine, main-thread delay, memory, outputs, supervisor — see [diagnostics](#pre-show-checks-and-diagnostics) |
| GET | `/api/logs` | The last log entries: `?after=<seq>` for those after one, `?level=` (`trace`…`fatal`) and `?limit=` (up to 1000); answers `{ last, entries }` |
| POST | `/api/server/restart` | Restart the server under the supervisor (the look comes back); 409 without one |

### Socket.IO

The UI uses Socket.IO rather than polling. Clients send `set`, `override`,
`fixture`, `tap`, `voice-hold`, `energy-hold` and `midi-connect`; the server emits
`midi-status`, `midi-map`, `midi-learn` and `error-msg`, and the state in
protocol 2:

- **Protocol 2** — asked for with `auth: { protocol: 2 }`; a client that asks
  for none is answered the same way. A `snapshot` on connect (`{ protocol, versions, state }`), then
  `patch` events carrying only the keys that changed, grouped by domain (`look`,
  `rig`, `show`, `sources`, `audio`, `sequence`, `catalogs`, `library`,
  `voices`, `pads`, `system`) and numbered per domain:
  `{ d, v, set, del? }`. The `rig` domain's `fixtures` and `profiles` go out
  whenever their contents change, with the live state's `rigRevision`, which
  changes with them. A client that sees a gap in a domain's numbers sends
  `sync` (with an ack) for a new snapshot. `sync` with `{ live: true }` leaves
  out the `catalogs` keys, as the browser helper's state poll does; with
  `{ live: true, rigRevision }` it leaves out `fixtures` and `profiles` too
  while that revision is the current one, and a client that names no revision
  gets them every time. DMX goes
  out as `dmx-frame`, binary (`src/shared/dmx-frame.ts`: per universe its
  number, its length and its bytes), at the engine's frame rate while it
  changes — volatile, and only to clients that sent `subscribe: ['dmx']` (and
  until `unsubscribe`). The `audio` topic works the same way: after
  `subscribe: ['audio']` the client
  gets `audio` events, volatile, up to thirty a second and only when they
  change — `{ t, party: { full, bass, mid, high }, disco: { gate, level, hit }, spl: { db, level, beat, section, eventT? } }`
  — and `audio` with `null` when the input has gone. After
  `subscribe: ['picture']` the client gets `picture-image` (`{ width, height, data }`,
  RGB bytes), volatile, the room sender's newest picture up to 24 times a
  second, and `null` once when its lease ends. Every topic sends its latest at
  once on subscribing. After `subscribe: ['samples']` the client gets the live
  input as heard: `samples` events `{ g, end, rate, data, at }`, `data` mono 16-bit
  little-endian samples up to the stream's sample count `end` of live input
  process `g`, at most 1024 a packet. `g` is the wall-clock millisecond the process
  started, strictly increasing within a server run; a restarted server picks a new
  one unless the wall clock stepped back since, and Party Visuals also takes a count
  that starts again below what it holds as a new stream. A new process counts its
  samples from zero. `at` is the server's wall clock (ms) when
  the newest block was read from the device, a diagnostic only as good as the two
  machines' clock sync. Each packet waits for the client's acknowledgement;
  samples arriving meanwhile are sent with the next one, contiguous, and when more
  than 1024 have come only the newest are, so a slow client gets the newest samples
  and never a backlog. An unacknowledged packet holds it back for at most a second:
  then the next one is sent anyway, so a stalled link can hold one packet a second.
  The live input sends samples only while a client subscribes; the topic is
  read-only and takes the same token as every other. The live page holds the DMX and picture topics only
  while its tab is visible: hidden, it unsubscribes, and shown again it
  subscribes. Disarmed, it also lets them go after `idleStopMin` minutes
  without input, or at Pause preview, until Resume preview or an arm. It sends `activity` (no
  payload) on deliberate input (pointer down, key, wheel, touch), at most once
  a minute; the server's idle stop counts from it.

The `voice-hold` message holds a voice while a button is down:
`{ action: 'press' | 'renew' | 'release', token, pad?: { bank, slot }, effect?, targets? }`.
`token` (1–64 characters) names the hold; `pad` presses that pad, `effect` is
an effect or `{ preset }` (`{ preset: 'strobe' }` holds the strobe), and the
holder sends `renew` within 1.2 s or the voice dies, as it does when the socket
disconnects. A refusal comes back as `error-msg` with `source: 'voice-hold'`.
`energy-hold` (`{ action, token, effect }`, `effect` an energy override id) is
the older form of the same hold for an energy effect; the pages send `voice-hold`.

The `fixture` message carries
`{ id, address?, universe?, label?, profileId?, maxBrightness?, position?, group?, geometry?, emission?, output? }`.
`position` is `{ x, y }` in percent of the stage plot, or `null`; `group` is one
of `front`, `back`, `room`, `floor`, or `null`; `geometry` is an LED bar's line
(a panel's top edge), `{ length, angle }` (length 1–100 in stage percent, angle
−180–180 degrees clockwise on the plot), or `null` for the default; `output` is
`{ protocol: 'ddp', host, port?, at?, rowStride? }` to send the fixture's
pixels to a WLED — from its LED `at` for a segment, a row every `rowStride`
LEDs for a rectangle of a panel — `{ protocol: 'openrgb', host, port?, device,
name?, location?, leds }` to send them to device `device` of the OpenRGB SDK server at
`host` (found by `name` when the server has renumbered it, and by `location`
among devices of one name), `leds` LEDs long
(as `POST /api/openrgb/add` patches it) — or `null` for
Art-Net and sACN. A device's protocol cannot be changed here: only its destination
within the same protocol can be edited, and supplied DMX addresses are ignored.
A Hue lamp's
`{ protocol: 'hue', bridge, channels }` is given by `POST /api/hue/:bridge/add`
and cannot be set or changed here.

## Pre-show checks and diagnostics

Run `npm run preflight` or use Settings → Check. Checks cover patch/output
configuration, Art-Net nodes, sACN conflicts, Hue, WLED/OpenRGB, MIDI, the Python
the live input runs and the live input's device. Art-Net has nothing to check when
every fixture goes to its own device (Hue, DDP, OpenRGB) and only an empty
universe leaves. The live input accepts its device the way the capture opens
it: by the backend's id (`auto_null`) as well as by name.

| Result | Meaning |
|--------|---------|
| `ok` | Working |
| `warn` | Degraded or unverified; does not fail the run |
| `FAIL` | Will not work; command exits 1 |
| `--` | No check needed |

`/healthz` is an unauthenticated liveness probe. `/api/health` reports
`ok`, `degraded` or `failing`, problems, uptime, engine timing, memory, outputs,
supervisor and effect/voice/sequence counts. Disarmed is informational. In
`engine`, `skippedFramesLastMinute` counts frames dropped in the last 60 s and
`skippedFramesTotal` every frame dropped since the engine's ticker started; the
pre-show engine check and the Settings → System → Engine note read the last minute only,
so a stall at start-up stops warning a minute later. `renderedTotal` counts the
ticks that rendered a frame. `idle` is true while the outputs are disarmed, no
page watches the DMX feed and no identify runs: the engine then
renders every ninth tick (about 5 a second), and every tick again as soon as a
change, an effect command or an Art-Net retirement waits on a frame. `awake`
names what keeps it from idling, as the performance record does. `roomChanges`
is the flash limit's own count, from the engine's report once a second: the most
changes of the room's light in any one second from the frame `safety.flashLimit`
was switched on, on the time the engine gave each frame, and 0 while it is off.
Three flashes are six changes; one more rise within the second ends in a fall that
dimming cannot hold, so seven is the limit holding and eight is not. `eventLoop`
gives the main thread's delay in milliseconds over the last 30 s window: the
excess over the 10 ms sampling timer, so an idle loop reads 0.

Logs appear in the terminal, under Settings → Check in the app and in `logs/lightshow.log`.
Files are JSON lines, rotated at 10 MB with three retained rotations. The file
is written off the event loop, so a disk that stalls delays the file, not the
show; lines still waiting at exit are written before the process ends, and a
disk that does not answer keeps at most 10 MB waiting, then logs how many
older lines it dropped.
`LOG_LEVEL` changes verbosity; `LOG_FORMAT=pretty|json` controls terminal
format. `/api/logs` supports sequence, level and limit filters.

At info level, the existing health monitor writes one `component=performance`
JSON record every 30 seconds. It contains measured `actualFps` (ticks) and
`renderedFps` (frames rendered, lower while `idle`), configured `targetFps`,
render/lateness percentiles in milliseconds, event-loop delay, memory bytes,
whether outputs are armed and whether the engine is `idle`. Rates use monotonic
elapsed time; `actualFps`, `renderedFps`, `intervalMs` and `intervalSkipped` are
null on the first sample, after a ticker restart or when a worker report has not
advanced. Check `engineSampleAgeMs` for stale worker reports. `windowFrames` and
`lateFrames` describe the last 2,640 ticks; `skippedFramesTotal` is cumulative
for the current ticker, while `intervalSkipped` covers `intervalMs`.
`eventLoopP50Ms`, `eventLoopP99Ms` and `eventLoopMaxMs` exclude the 10 ms
sampling interval. These are engine timings, not confirmation that a device
displayed every frame. `rssBytes` is the whole process; `heapUsedBytes` and
`heapTotalBytes` are the main thread's used and committed V8 heap.
`engineHeapUsedBytes` and `engineHeapTotalBytes` are the engine thread's own
heap from its last once-a-second report, which the main heap does not include;
both are null while the engine renders on the main thread, and from a start or a
thread restart until that thread's first report. `liveQuiet` is true while the live input hears digital
silence and reports four states a second, false while it hears sound, and null
while it is not listening. `awake` lists what keeps the engine from idling:
`armed`, `dmx` (a page on the DMX feed) or `identify`; an empty list with `idle` false means a frame is still
owed (a barrier wait, an effect command or an Art-Net route). Each client's
connect line names the protocol it asked for (`none` for a client too old to ask),
its address and its user agent.

The existing Docker log collector can query these records without another
endpoint or credential. For example, in Loki:

```logql
{container_name="lightshow"} | json | component="performance"
```

The UI shows server refusals as toasts and blocks controls while disconnected.
An access-token prompt requires a valid token; ordinary disconnects reconnect
automatically. Use the logs and pending-restart list before changing settings.

## Keyboard shortcuts

Press **?** in the app for this list.

| Key | Action |
|-----|--------|
| **Space** | Tap tempo — also right after clicking a button; a control reached with Tab keeps Space for itself |
| **1** / **2** / **3** | Show / Effect settings / Perform view |
| **4** / **5** / **6** | Rig view, Room / Music view, Auto show / Sequence view |
| **7** / **8** / **9** / **0** | Rig / Music / Settings view / Settings view, Check |
| **←** **→**, **Home** / **End** on the view tabs | Show / Perform |
| **Enter**, **Space** or **↓** on Setup; **↑** **↓**, **Home** / **End**, **Esc** in its menu | Open the menu; move in it; close it |
| **←** **→** / **↑** **↓** on a colour point (**Shift** for 10) | Turn its hue / change its saturation on the wheel |
| **↑** **↓** on a colour's move handle | Move the colour one place in the order |
| **Space** or **Enter** on a pad reached with Tab | Hold: play until released; once: play one phrase; loop: start or stop on each press |
| **←** **→** **↑** **↓** (**Shift** for bigger steps) | Nudge the focused fixture on the stage plot (on the Rig view's plan, the whole selection) |
| **[** **]**, **-** **=**, **0** on a bar | Turn it, change its length, back to its default line |
| **Esc** on the plan | Stop drawing bars; else clear the selection |
| **←** **→** **↑** **↓**, **+** / **−** on the 3D stage | Turn and tilt the view, move closer / further |
| Double-click on the 3D stage | Turn the view around that point |
| **?** / **Esc** | Show / close the shortcuts overlay |

## Development

```bash
npm run build:client       # build the browser assets
npm run watch:client       # rebuild browser assets on changes
npm run dev                # watch the server, without supervisor
npm run lint
npm run typecheck
node --test --test-concurrency=3 tests/unit/*.test.js
npm run test:performance   # serial render budgets, after other tests finish
npm run test:e2e
```

Server TypeScript runs directly through Node's type stripping. Browser sources
are in `public-src/`; generated `public/app.bundle.js` and chunks are not
committed. Playwright uses a temporary server/config with output disabled;
install its Chromium with `npx playwright install chromium` when needed.

`npm run typecheck` invokes TypeScript 7's native compiler explicitly. ESLint
uses the TypeScript 6 API compatibility package: TypeScript 7.0 has no compiler
API, and the compatibility package's dependency also exports a `tsc` command.

`npm run check` and both Node CI jobs run performance tests separately from the
parallel correctness tests. The render benchmark measures first frames and every
batch of whole-process user and system CPU. It exercises real output guards, DDP,
OpenRGB and Hue capabilities on a 3,000-unit rig with synthetic audio and picture
inputs. Each Spatial preset must produce visible RGB bytes.

CI compares the candidate with the commit it is based on, on the same machine:
for a pull request the first parent of GitHub's test merge (the base it merges
into), on main the commit before the merge. A slowdown therefore fails the pull
request that causes it. It allocates eight reference/candidate pairs before
measuring and randomizes their order within each pair. Each process measures the
cold 20-frame startup and the nine warm bar patterns in sequence so the
crossfade has its preceding look. Every Spatial preset, plus four costly fixed
cases, constructs its own renderer, clock and universe store, and every pair
measures every one of them for 36 frames, from the first frame it lights; a case
that does not light within 288 frames (the frames all pairs measure together)
fails. A slowdown of any preset therefore moves all eight pairs, which the
relative check needs: it rejects only when every pair agrees. Each case gets 288
frames per source; with the current 82 cases that is 52,576 frames per source
and 105,152 per Node job.

Every case has an 8 ms normalized mean CPU target. Startup and warm bar costs
are averaged over their eight measurements. Each Spatial case uses its 288
frames. Machine scales use the reference observations and fixed historical
anchors; `tests/unit/render-budget.test.js` holds the job readings they come
from. A preset only the candidate has meets the same target. A separate relative
check compares total CPU for startup, warm bars and the Spatial cases both
sources have. It rejects an increase above sqrt(1.3) when the exact one-sided
probability is at most 0.005. It counts all 256 possible swaps of the matched
process pairs, including ties, keeping each block's three totals together. The
conditional false-rejection bound for this relative check across the two Node
jobs is 2/256 under source-label exchangeability. It excludes the per-case 8 ms
checks. A change confined to one cheap preset can fit both limits.

In CI the render budget runs whenever the change can alter its verdict.
`tests/helpers/render-budget-scope.js` reads, from the imports of the measuring
entry points, every file the measured processes load and adds the dependencies,
the workflow and itself; when the change touches none of them the render budget
is skipped with the reason in the job summary, and whatever it cannot read for
certain runs the full check. The other performance budgets always run.

Render workers use `--no-concurrent-recompilation`. The default-VM and worker
arithmetic diagnostics are recorded separately from the verdict. Mean CPU with
controlled optimization does not measure production frame deadlines or compiler
tail latency. For local performance checks, check out the commit your change is
based on (for example `git merge-base origin/main HEAD`) in a separate clean
directory, install its locked dependencies with `npm ci`, and set
`LIGHTSHOW_RENDER_REFERENCE` to that directory. CI prepares it automatically.

**Render budget qualification** runs in CI whenever a change touches the
benchmark: its workflow and script, the render budget helpers, the bench and
their unit tests (`tests/helpers/render-budget-qualification-scope.js`; a
change it cannot read runs it too). `gate` waits for it, so a failed
qualification holds the merge back. It also runs on request.
Four hosted jobs exercise Node 24 and 26 twice each, each against a second
checkout of the same commit. Within each of the eight blocks they randomize the
order of the reference, unchanged candidate and candidate with at least 30% real
CPU added after every measured batch. Qualification requires the unchanged
control to pass and the slowdown to fail.
The saved allocation, source/profile hashes, machine details, worker timings and
per-batch CPU counters let the results be checked independently.

For a longer trace, run `node scripts/bench-effects-runtime.js --seconds=32`
(`--all` includes every spatial preset). It reports every frame, the first second
and later frames separately, with p50/p95/p99, maximum time and counts exceeding
the 22.7 ms frame budget. `--switches` changes effects in one persistent renderer;
`--only=v2.scatterFade` isolates one preset in a fresh process. It includes maximum
particle counts/trails at two radii and accepts fresh cloned control snapshots.
The inputs advance at 44 Hz in simulated show time; frames run without pacing.
Timing covers rendering into memory, including hardware policy, but excludes
snapshot cloning, process startup, network delivery and physical lamp response.
No frames are discarded.

```mermaid
flowchart LR
  Correctness[Parallel correctness tests] --> Budget[Serial render budget tests]
  Budget --> Build[Client build]
  Inputs[Synthetic geometry and audio] --> Budget
  Budget --> Bytes[Visible output bytes and frame timings]
```

For browser timings, open the app with `?performance=1` (for example
`/?performance=1#stage`). That page then records DMX frame decoding and arrival,
stage frame work, light derivation, render submission and picture conversion, and
observes long tasks, long animation frames and slow input events where the browser
supports them. `window.__lightshowPerformance.snapshot()` returns counts, means and
maxima over the whole capture and p95/p99 over the last 2,048 samples per metric;
`reset()` starts a new capture. Render timing is CPU submission, not GPU completion
or presentation. Without the parameter nothing is recorded or observed.

Preserve repository hooks and CI checks.

The live input's Python tests run in a Python with the packages in `requirements.txt`:
`python -m unittest discover -s tests/python -v`. Tests that need numpy, librosa or
soundfile skip without them; report skips alongside results.
Repository contribution rules and comment-limit approvals live in [AGENTS.md](AGENTS.md).

## Hardware capability and admission

Rig → Outputs → Hardware limits defines defaults for DMX, DDP, OpenRGB and Hue,
plus named product limits. In Rig, select a fixture to choose its product,
override its flash rate or minimum transition time, and choose its admission
policy. Profile limits sit above technology defaults; a product overrides
those, and an individual fixture overrides the product. Show export, import
and fixture undo retain these fields.

Effects have the same admission choice. When a fixture cannot follow an effect,
**Play at device maximum** slows its clock while preserving the room geometry;
**Hold a value** keeps the first lit value; **Exclude** leaves lower voices or
clips visible (an excluded base is dark). The more restrictive fixture or preset
policy wins. Classic patterns also obey fixture limits; their hold policy uses
a fixed point in the pattern. Existing acknowledgement and photosensitivity
limits remain in force. Perform and the effect inspector show hardware fit;
Preflight reports unverified limits.

Capabilities include the profile's colour channels, pixel count and hardware
strobe range. RGB outputs approximate missing white, amber and UV with visible
RGB. White-only cells continue to respond to their white channels. A profile's
`strobeHz` gives its physical strobe range; without one the
unverified 1–20 Hz fallback applies. Software strobes cannot exceed half the render
frame rate. They use whole render-frame periods with timing headroom so rate
guards do not periodically drop flashes. Slower fixtures join an integer subset
of the requested pulse grid: at full speed the default 20 Hz RGB cap runs at
about 14.7 Hz, and the 5 Hz Hue cap joins every fourth flash, about 3.7 Hz.
The global flash limit still bounds that shared grid. Hardware channels use
their profile mapping and their own oscillator; their physical phase cannot
be locked to software pulses.

Native strobe previews estimate visible pulses from the quantized profile frequency;
their phase is a model prediction, not an optical measurement of the fixture.
Defaults are policy limits, not measurements. A limit is marked measured only
when both measurement evidence and a verified flash rate covering the configured
maximum are supplied at the same override level. The 2026-10-07 curtain census
confirmed full-panel DDP coverage, but its roughly 10 Hz live-view capture cannot
verify visible flashing at 10–20 Hz. Physical optical calibration remains separate.


## Licence

MIT — see [LICENSE](LICENSE).

### Explicit cell positions

A fixture may explicitly set `geometry.points`, one `{x, y, height?}` entry per
profile unit in its existing channel order. `x` and `y` are plot percentage
offsets from `fixture.position`, rotated by `geometry.angle`; `height` is a
floor-to-ceiling percentage offset from the fixture height (50 when unset).
Offsets must be finite and within −100 to 100. Moving or rotating the fixture
moves its map. The map replaces the generated line/grid positions for spatial
effects, picture sampling and previews; it preserves profile channels and grid
addressing. `length` retains the fallback line size. Clear or replace the map
before changing the profile's unit count. A map edit revokes stale picture
leases. Fixtures without a map keep their existing layout. Stage room imports
remain preview-only; applying a measured map to the fixture patch is explicit.
