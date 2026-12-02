# TycStation Lightshow

Lighting controller for Art-Net, sACN, WLED/DDP, OpenRGB and Philips Hue
Entertainment. Control it from the browser, MIDI or REST.
Effects play without Python; the live input,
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
  Analysis -->|Samples, while a client subscribes| Samples[Read-only samples topic]
  Canvas[Browser visualizer canvas, read by tools/browser-visuals] --> Pixels[Authenticated pixel input and room picture leases]
  Pixels --> Engine
  Clock --> Engine[Engine renderer / blackout / flash limits]
  Server --> Engine
  Show --> Engine
  Engine --> Preview[Browser preview]
  Room[Authenticated Stage room import] --> Preview
  Room --> Space[Unit space: metres per light / plot fallback]
  Space --> Engine
  Space --> Preview
  Engine --> Guard[Output arming / transport gates]
  Guard --> Outputs[Art-Net / sACN / DDP / OpenRGB / Hue]
```

## Setup and deployment

### Source checkout

Use Node.js 24 or newer.

```bash
npm ci
npm start
```

Open **http://localhost:3000**. `npm start` builds the browser client and starts
the server under its supervisor. Set the rig up in Rig, Music and Settings.

The server always starts **disarmed**, including after a crash or restart,
with the programme stopped and Blackout off. Use **Arm** in the header or the versioned
`/api/control` endpoint when the rig should transmit. Arming does not start the programme.

`--no-supervisor` disables the built-in process supervisor.
`LIGHTSHOW_DATA_DIR` overrides the data location.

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

### Upgrade and rollback

Stop the service and copy the **entire config directory** before upgrading.
For the default source-checkout location:

```bash
cp -a config config.backup
```

Use the actual `LIGHTSHOW_CONFIG_DIR` or `LIGHTSHOW_DATA_DIR` when it differs.
Preserve the matching application revision as well. Update through
the installation's normal release/service path; for a checkout, install the
locked dependencies with `npm ci` and rebuild with `npm run build:client`.
Restart, run preflight, check `/api/health`, and verify the preview while
outputs remain disarmed.

**Before rolling back, stop the server and restore the matching copy of
`config/`.** Newer builds migrate or write versioned data; older builds must
not be pointed at those changed files. Keep the newer config separately if
returning to the newer build later.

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

## Configuration

Use Rig, Music and Settings, then **Apply**. `GET /api/settings` reports
settings with secrets blanked, per-secret presence flags and pending restart
keys; `PUT /api/settings` changes selected fields.

| Section | Fields and defaults |
|---------|---------------------|
| `server` | `host: '127.0.0.1'`, `port: 3000`, `token: ''`, `publicUrl: ''` |
| `artnet` | `enabled: true`, `host: '2.255.255.255'`, `port: 6454`, `universe: 0`, `discovery: true`, `sync: false` |
| `sacn` | `enabled: false`, `host: ''` for multicast, `priority: 100`, `sourceName: 'TycStation Lightshow'`, `universeOffset: 1`, `interface: ''`; stable generated `cid` |
| `hue` | `bridges: []`, `latencyMs: 0`, `strobe: 'flash'`; each paired bridge has an id, address, enabled flag, area and write-only credentials |
| `picture` | `source: 'effects'`, `'visualizer'` or `'squid'`; `blackPoint: 0.12`, the peak under which a picture unit stays dark; `decode: true`, sRGB to linear light; `grade`: the picture's optional colour grade, off by default, `{ enabled: false, whiteLimit: 0, saturation: 1, ceiling: 1, hueCeiling: 1 }`; see [Room picture](#room-picture) |
| `outputs` | `armed: false`; always reset to false at startup. `idleDisarmMin: 15`: minutes armed with nothing playing before the outputs disarm themselves; `0` never. `idleStopMin: 60`: minutes disarmed without a control action or page input before a show is stopped as Stop does and an idle page pauses its preview; `0` never |
| `live` | `enabled: false`, `source: 'loopback'` or `'input'`, `device: ''`, `latencyMs: 0`, `pythonPath: ''` (blank detects an interpreter that can run the live input) |
| `autoShow` | `effects: true`, `colours: true`, `accents: true`: what the auto show changes on the rig |
| `clock` | `tempoMode: 'auto'` or `'manual'` |
| `audio` | `mode: 'tempo'`, `'off'` or `'reactive'`; `master`, the audio response controls; `ldjTrigger: 0.3` |
| `safety` | `photosensitivityAcknowledged: false` (ends at each disarm and start), `strobeMaxLatchSec: 60`, `hdFlashIntervalMs: 350`, `flashLimit: false`; see [Safety](#safety) |
| `strobe` | The manual strobe's palette, rate, clock, background behaviour and brightness |
| `hardware` | `technologies: {}`, `products: {}`: flash-rate and transition limits per output technology and per named product; see [Safety](#safety) |
| `midi` | `input: ''`, `output: ''`, `clockOutput: ''`, `controlFeedback: true` |
| `engine` | `thread: 'worker'`; `'main'` is available for diagnosis |

`server.host`, `server.port`, `server.token` and the engine thread require a restart.
Other settings apply immediately. The UI lists pending restart keys.

### Files and environment

| Location | Contents |
|----------|----------|
| `config/settings.json` | Settings and credentials; gitignored, mode 0600 |
| `config/show.json` | Art-Net routing, fixture patch and custom profiles |
| `config/cues.json` | Saved looks |
| `config/midi-map.json` | Custom MIDI map |
| `config/effects.json`, `palettes.json`, `pads.json` | Effect library, palettes, pad deck |
| `config/look.json` | Saved look content; playback restarts stopped, Blackout off |
| `config/stage-room.json` | Optional private Stage geometry and light bindings; mode 0600 |
| `logs/` | Structured logs |
| `.venv/` | Optional Python environment; with `live.pythonPath` blank the live input tries it first |

The checkout is the default data directory. `LIGHTSHOW_DATA_DIR` moves the
whole data tree; `LIGHTSHOW_CONFIG_DIR` and `LIGHTSHOW_LOG_DIR` override
individual directories. A JSON store file that cannot be parsed or fails
validation is moved aside as `.invalid-<timestamp>` and defaults load; a settings
or rig file with an unknown format version is left intact.
Stored secrets are never returned by the settings API.

A `.env` in the startup directory is loaded, but output and source
configuration is not read from it: use the settings API or UI. Supported environment controls are listed in
[.env.example](.env.example), including `DEBUG_MIDI`, log settings and data
paths.

## Rig and outputs

### Patch and placement

A fresh patch has four Cameo ROOT PAR 6 fixtures in 12-channel mode, on
Art-Net universe 0 at addresses 1, 13, 25 and 37.

Rig → Plan & patch adds fixtures, assigns profiles/addresses and places them
on the room plan. Rig → Profiles lists the profiles and builds an LED bar's from its manual; any
other DMX profile is added as JSON with `POST /api/profiles`. Profiles in use cannot be
deleted. A patch holds up to 64 fixtures on up to 64 universes.

Identify on a patched fixture goes through the show's outputs and reaches the
rig only while they are armed. Identify of a device that is not in the patch (a
WLED or OpenRGB device by its host, a Hue lamp through its bridge, an Art-Net
node's locate) is sent to that device armed or not.

### Explicit cell positions

A fixture may explicitly set `geometry.points`, one `{x, y, height?}` entry per
profile unit in its existing channel order. `x` and `y` are plot percentage
offsets from `fixture.position`, rotated by `geometry.angle`; `height` is a
floor-to-ceiling percentage offset from the fixture height (50 when unset).
Offsets must be finite and within −100 to 100. The map replaces the generated
line/grid positions for spatial effects, picture sampling and previews; it
preserves profile channels and grid addressing.

### Output protocols

| Output | Addressing | Setup |
|--------|------------|-------|
| Art-Net | UDP 6454, universes from 0 | Broadcast, unicast, or discovered-node routing; optional ArtSync |
| sACN/E1.31 | UDP 5568, universes from 1 | Multicast or unicast; default offset +1 from the patch |
| WLED/DDP | Device host, optional port and LED offset | Discover by mDNS or add by address; no DMX address |
| Other DDP pixel device | Device host, columns × rows | Add by address and size; no DMX address, never asked over HTTP |
| OpenRGB | TCP SDK server, default port 6742 | Enable the SDK server, discover devices and add those with direct LED control |
| Hue Entertainment | Bridge and entertainment-area channel | Pair bridge, select area, add its lamps |

Art-Net and sACN can run together. Universe mappings and the selected network
interface are configured under Rig → Outputs. Hue, WLED, other DDP and OpenRGB
fixtures have no DMX address: the server places them on internal universes from
60000, which are never transmitted over Art-Net or sACN.

Disarm sends a dark frame, terminates
sACN streams, stops DDP updates, closes OpenRGB connections and releases Hue
Entertainment sessions. Master blackout keeps the outputs owned and streaming.

### WLED

Find WLEDs on the local network or add a host directly. Adding reads its LED
count, RGB/RGBW layout and panel dimensions; patched pixel by pixel, up to 4096 LEDs form one fixture.

**Add each segment** creates separate fixtures. Patched pixel by pixel, a matrix
also reads the ledmap WLED has loaded: a ledmap that leaves some grid cells
without an LED leaves only the cells with one. **Read again** beside a patched
WLED in Rig → Outputs → WLED (`POST /api/wled/refresh` with `{ fixtureId }`) reads
its LEDs, its segment and its ledmap again and rebuilds its profile under the
same id. A read that would change the fixture's cell count or its grid changes
nothing until it is confirmed.

Removing a fixture or disarming sends darkness and stops updates; what the
board shows afterwards is its own configuration.

DDP has no reply, so a board that drops the stream is silent. While the outputs
are armed, the server reads each patched WLED's `/json/si` every 10 s. A board
in live override (`lor` 1 or 2) keeps its own effect and ignores the show; one
that answers with `live: false` twice in a row is not taking the stream either,
and two missed polls in a row report it as `unreachable`. Each appears in the
live state's `wled` list and in `/api/health` (`outputs.wled`, and a problem
that makes the status `degraded`). The server never changes `lor`.

### Other DDP pixel devices

A DDP receiver that is not a WLED, such as an LED matrix running its own
firmware, has no API to say what it is. Rig → Outputs → Other DDP pixel devices,
or `POST /api/ddp/add`, adds one from its address, a label and its
size in columns and rows. Its profile is one RGB cell per pixel, numbered row by
row from the top left (a grid when both sizes are above 1, a strip otherwise),
and DDP sends the pixels in that order to port 4048. A panel wired
in a serpentine or from another corner remaps on the device. The server
never sends such a device an HTTP request.

### Screen pictures on an LED panel

An external RGB picture can replace the base picture of one patched DDP panel.
The lighting server remains its only sender. A sender claims the panel over the
authenticated Socket.IO connection, with `auth: { token, protocol: 2 }`; each
request uses an acknowledgement callback:

| Event | Payload | Successful acknowledgement |
| --- | --- | --- |
| `pixel-input:claim` | `{ fixtureId, width, height }` | `{ ok: true, leaseId, ttlMs: 2000, maxFps: 60, format: 'rgb24', order: 'row-major' }` |
| `pixel-input:frame` | `{ fixtureId, leaseId, data }` | `{ ok: true }` |
| `pixel-input:release` | `{ fixtureId, leaseId }` | `{ ok: true }` |

`data` is a binary `Uint8Array` or Buffer of exactly `width * height * 3` RGB
bytes. A target must be a full, non-zoned RGB DDP grid with at most 4096 cells.
Outputs must already be armed, with photosensitivity acknowledged.
Accepted frames renew the two-second timeout; rejected frames do not. Claims
belong to one socket and cannot survive disconnection or disarm. Rate-limit and
validation errors return `{ ok: false, code, error }`; repeated message flooding
disconnects the sender. Authenticated `GET /api/pixel-input` reports active input
dimensions and remaining time, without exposing ownership keys or pixel data.

The optional `tools/browser-visuals` helper is such a sender. It drives a
visualizer page in a dedicated Chrome profile, one of two pages that
`--visualizer-url` chooses: a Music Assistant now-playing player page
(`http://<music-assistant>:8095/#/now-playing?player=<player-id>&frameless=1`), or
the Party Visuals live-audio page
(`http://127.0.0.1:9090/bundles/party-visuals/graphics/milkdrop.html`, on the
same origin as `--controls-url`).

The default mode only manages the display: it does not read the Lightshow token,
connect to the lighting server or claim a fixture. Add `--curtain` to stream the
canvas to one patched panel, `--panels 38:20x6,39:20x6` for additional
full-grid fixtures and `--room` for the [room picture](#room-picture). The helper
defaults to 44 frames per second; `--fps 1` through `--fps 60` selects a requested
rate, capped by the server's advertised `maxFps`. `--help` lists all options.

The pixel modes read the Party Visuals lightshow URL and token-file
reference only in the helper's process; the Lightshow credential never reaches the
browser. The helper claims only while the outputs are armed, photosensitivity is
acknowledged and **Visualizer** is the picture source, and it never arms outputs.
With pixel or room output on Windows it keeps the displays awake while the outputs are armed.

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
image and never connects to the Lightshow.

### Room picture

The same canvas can paint the whole rig. The header's picture source (or `POST /api/picture/source` with
`{ "source": "effects" | "visualizer" | "squid" }`) chooses what the base layer paints
from. With **Visualizer** selected, a sender claims the room picture over the
authenticated socket and sends one RGB colour per rig unit, sampled from the
picture at the unit's plan position. The sender asks the server for the unit
list and claims against its signature; a re-patched or re-placed rig answers
`STALE`, and the sender fetches the units again and claims anew.

| Event | Payload | Successful acknowledgement |
| --- | --- | --- |
| `picture:units` | none | `{ ok: true, signature, units, list: [{ fixture, cell, x, y, grid }] }` |
| `picture:claim` | `{ signature }` | `{ ok: true, leaseId, units, ttlMs: 2000, maxFps: 60, format: 'rgb24', order: 'units' }` |
| `picture:frame` | `{ leaseId, data, image? }` | `{ ok: true }` — `data` is `units * 3` RGB bytes; `image` is the picture itself, `{ width, height, data }` up to 128 × 128 RGB, for the Stage |
| `picture:release` | `{ leaseId }` | `{ ok: true }` |

```powershell
node cli.js --browser-profile $profile --visualizer-url $url --room
node cli.js --browser-profile $profile --visualizer-url $url --curtain --fixture 53 --width 68 --height 42 --room
```

`--room` captures a 64 × 36 cover-fitted copy (`--room-width`/`--room-height`).
One sender holds the picture at a time; `GET /api/picture` reports the selected
source, the black point, the decode, the grade, the live lease without pixel
data and `unmet`.

**Black point** (`picture.blackPoint`, 0.12 of full by default, 0.5 at most)
is the level of the screen picture at and below which a picture unit stays
dark, read at its peak channel. **sRGB decode** (`picture.decode`, on by default)
turns each byte into the light it stands for. Switch the decode off only for
an output that decodes by itself. An optional colour grade (`picture.grade`, off
by default) then works on the lifted colour: `POST /api/picture/grade` takes any
of `{ enabled, whiteLimit, saturation, ceiling, hueCeiling }` and keeps the fields
it is not sent; the black point and the decode are settings fields
(`PUT /api/settings` with `{ picture: { blackPoint, decode } }`).

### Squid picture

**Squid** in the picture source plays the TycStation squid on the rig's largest LED
panel: the DDP grid with the most cells, the first patched on a tie (a grid one cell
high or wide is a strip, not a panel). A rig without an LED panel cannot be given the Squid: `POST
/api/picture/source` answers 409 `squid_no_panel` and changes nothing.

### Unmet picture source

A chosen source that cannot paint is shown, not masked. The state's
`picture.unmet` (in `/api/state/live`, `/api/state` and `GET /api/picture`) lists
what the server observes, one entry per fact, `{ code, since, detail? }`
with `since` in epoch milliseconds, `[]` when the source paints;
`src/server/picture-state.ts` lists the codes.

### OpenRGB

Each device is a fixture, with one RGB cell per LED and no DMX address.
Devices must support a direct LED colour mode; each
device is put in that mode before its first frame.

Disarm or removal sends darkness and closes the connection. The server does
not put a device back in the mode it was in: another client/profile must
restore the desired hardware effect.

### Philips Hue

1. Create an entertainment area in the Hue app.
2. In Rig → Outputs → Philips Hue, discover the bridge or enter its address.
3. Press the bridge link button and pair; choose an area.
4. Add the area's lamps to the patch and place them on the plan.

Multiple bridges can stream simultaneously. Stop another sync client before
connecting: an area another app streams is named in the bridge status
(`occupiedBy` in `/api/hue/status` and in the live state's `hue` list) and left
to its owner. The lightshow never stops another app's stream. Pairing keys
are stored as secrets.

Each physical lamp gets a profile built from its bridge capabilities. Gradient
strips are one fixture with ordered cells, one per entertainment section.
Hue profiles are selected by discovery, not imported or changed manually;
**Refresh lamp profiles** reads the capabilities again.

The bridge numbers an area's channels itself and can number them
again when the area changes in the Hue app, so each
section of a lamp streams to the channel whose members equal the ones recorded
when the lamp was added. A lamp with a section whose members are no longer
exactly one channel stays dark, and the log and preflight name it: remove it
and add it again.

`hue.latencyMs` delays the other outputs relative to Hue; use
`POST /api/hue/sync-test` to compare them. Disconnecting a bridge
(`POST /api/hue/:bridge/disconnect`) is refused while its lamps remain patched
unless `removeFixtures: true` is supplied.

`hue.strobe` chooses how brightness-flash effects show on Hue lamps:
`flash` retains hard cuts; `pulse` falls over 200 ms to a floor of 40/255.

## Safety

The photosensitivity acknowledgement is asked every time the outputs are armed:
the **Arm** button opens the warning, and confirming it acknowledges and then arms.
It holds until the disarm; a disarm and a server start end it, so the next arm
asks again. While the outputs are disarmed nothing reaches the rig and nothing
waits for it: `GET /api/safety` and the state report
`photosensitivityAcknowledged: true`. A remote that arms (MIDI, the
API) gives it with `POST /api/safety/acknowledge` after its arm, or up to 60
seconds before it.
Armed without it, effects that need it (rapid-flash effects and strobes) are refused. REST
returns `409 photosensitivity acknowledgement required`; socket commands
return `error-msg`. Stop/release remains available.

| Control | Scope |
|---------|-------|
| `safety.strobeMaxLatchSec`, default 60 | Maximum manual strobe-kind latch lifetime |
| `safety.hdFlashIntervalMs`, default 350 | Per-lamp interval between bright rises for the Party (`hd.*`, not Disco) and Spatial (`v2.*`) effects |
| `safety.flashLimit`, default false | Limit large-area flashing to three flashes per second |
| Master blackout | Darken the show while retaining output ownership |
| Disarm | Darken/release output streams and clear voices; programme, Freeze and Blackout remain unchanged |

Rig → Outputs → Hardware limits holds flash-rate and transition limits per
output technology and named product, and a fixture can override them: 20 Hz
for DMX, DDP and OpenRGB and 5 Hz for Hue by default.

A browser visualizer's picture reaches the rig only as a
pixel-input or room-picture lease: a claim needs armed outputs and the
acknowledgement. The screen itself shows the page as it renders; the screen
picture is not flash-limited.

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
missing. What the live input reads from the sound, its
events and its tuning are in [Live input analysis](docs/audio-analysis.md).

The auto show (`src/show/live-director.ts`) plays while
Auto is the programme and the live input listens. Three settings choose what it
changes (`autoShow.effects`, `autoShow.colours`, `autoShow.accents`), each on by default.

After `subscribe: ['samples']` an authenticated Socket.IO client gets the live
input as heard: `samples` events `{ g, end, rate, data, at }`, `data` mono 16-bit
little-endian samples up to the stream's sample count `end` of live input
process `g`, at most 1024 a packet. Each packet waits for the client's
acknowledgement, for at most a second; a slow client gets the newest samples
and never a backlog (`src/server/sample-relay.ts`). The live input sends
samples only while a client subscribes.

### Clock and sync

Patterns keep time by the live input's beat while it listens, else by the free
clock (Tap). `clock.tempoMode: 'manual'` stops following the live input and keeps
the free clock; `POST /api/tempo/auto` returns to automatic timing.
BPM accepts 20–300 including fractions.

State `clock` is `{ source, bpm, byHand, beatPos, epoch, at }`, with `source`
`live` or `tap` and wall-clock milliseconds in `at`. Extrapolate as
`beatPos + (now - at) / 60000 * bpm`; reset interpretation on a new `epoch`.

`live.latencyMs` (−500 to 500) accounts for the room's audio path. Hue latency separately
delays the other outputs to align with Hue lamps.

## MIDI

Select input/output ports in Settings → MIDI. The built-in map is for a
Behringer X-Touch Compact in **Standard MIDI mode** (Layer A).

Learn binds the next matching control to an action. Reset restores the
built-in X-Touch Compact map. Custom maps live in `config/midi-map.json`.
Flashing actions use the same acknowledgement and limits as the browser controls.

Motorised fader feedback defaults on; disable `midi.controlFeedback` for an
echoing loopback.
`midi.clockOutput` sends 24 pulses per beat plus start/stop on its own port.
`DEBUG_MIDI=1` logs incoming messages.

## Global control contract

`GET /api/control` returns `{ ok, control }`. Send a deliberate action with the
last displayed `version: 1`, `session` and `revision` to `POST /api/control`, plus
`action` and optional `programme` (`look`, `auto`, `sequence`). Actions are
`select`, `start`, `stop`, `freeze`, `resume`, `arm`, `disarm`, `blackout`, `restore`.
`select` or `start` naming another programme while one plays switches to it in one
step. `select` naming another programme while nothing plays starts nothing.
Starting `auto` needs a listening live input (409 otherwise).
`control.layers` is true while a voice (pad), a held energy effect or Identify is on:
the layers Stop clears besides the programme.
A successful response follows the renderer acknowledgement. If none arrives
within 2 seconds the action fails and `control.fault` says so; an acknowledgement
that arrives later clears that fault and marks the revision applied. A 409 requires a
refresh and a new operator action; never fetch a newer revision and retry silently.
Protective Stop, Disarm and Blackout also accept stale revisions. While the renderer
is starting, enabling or releasing actions return 503 before changing state; the
protective actions remain available.

Freeze does not pause programme time; Resume shows the
current picture and never starts a stopped programme. Pads pressed while frozen
are rejected, not queued. If the render worker loses its held picture, the server
reports that reason and holds dark until Resume.

Content edits and cues cannot start, arm, release Freeze or release
Blackout. `/api/set` transport fields return 409. Global Stop ends the programme
and voices, and leaves the other global controls unchanged.

## Home Assistant integration surface

Use authenticated REST commands and a sensor polling `/api/state/live` (every
live key of `/api/state`, without its catalogues, its DMX snapshot or the rig's `fixtures` and
`profiles`); the server
requires no Home Assistant-specific transport. Supply `X-Lightshow-Token` and
`Content-Type: application/json` for JSON bodies. The page itself can sit in Home Assistant's
sidebar behind its login through a path-stripping ingress proxy that sends the
token header ([Under a path prefix](#under-a-path-prefix)).

| Integration function | API/state |
|----------------------|-----------|
| Ownership switch | `/api/control` actions `arm` / `disarm`; state `control.armed` |
| Programme and picture | `/api/control` actions `select`, `start`, `stop`, `freeze`, `resume`; state `control` |
| Master | `POST /api/master/:value`; `/api/control` actions `blackout` / `restore`; `masterDimmer`, `control.blackout` |
| Palette | `PUT /api/palette-override` with `{ paletteId }`; clear with DELETE; feedback `paletteOverrideId` plus materialised `paletteOverride` |
| Pads | `POST /api/pads/:bank/:slot/toggle` or `/once`; `pads.layout`, `pads.lit` |
| Voices | GET/POST/DELETE `/api/voices`; state `voices` |
| Strobe | PUT `/api/strobe` settings, POST `/api/strobe/on`, `/off`, `/burst/:ms`; state `strobe`; burst 100–30,000 ms |
| Matrix | PUT `/api/matrix` mode and POST `/api/matrix/press`, `/release`; state `matrix` |
| Audio | GET/PUT `/api/audio`; state `audio`; reactive effects need reactive mode |
| Safety | GET `/api/safety`, explicit POST `/api/safety/acknowledge`; state `safety` |
| Availability | `/healthz` for liveness; `/api/health` for diagnostics |

Disarm when releasing the rig to the house. Blackout alone does not release
Hue Entertainment, WLED realtime control or OpenRGB ownership. Every restart
is disarmed; an integration must deliberately re-arm. Disarm leaves programme
transport and the picture hold unchanged. Outputs left armed with no programme,
voice or pixel input active for
`outputs.idleDisarmMin` minutes (15), checked every 10 s, are disarmed as `/api/outputs/disarm`
would. Surface a 409 safety refusal to the operator instead of retrying it as
an acknowledgement.

A disarmed show nobody attends is stopped. While disarmed and `control.playing`
or `control.layers` is true, `outputs.idleStopMin` minutes (60, in the live
state as `idleStopMin`) without an accepted control action and without a page's
`activity` event end it with the same `stop` the header sends. Polling, status reports and other requests do
not count, so a remote that leaves a disarmed programme running on purpose sets
`idleStopMin` to `0`. Armed, the show is never stopped this way
and the idle disarm above applies.

Each arm or disarm that changes the state logs one info line under
`component=outputs` with `armed` and `via`: `rest` (a request to `/api/control`
or `/api/outputs/disarm`), `control` (an arm or disarm without a request: MIDI,
the idle disarm) or `boot` (the forced disarm
at start). A request also gives its `route` (method and path, without the
query string), `remote` address and, when sent, `forwardedFor`, `userAgent`
and `client` (its `X-Lightshow-Client` header). Tokens, the query string and other headers are never logged.

## Pre-show checks and diagnostics

Run `npm run preflight` or use Settings → Check. Checks cover patch/output
configuration, Art-Net nodes, sACN conflicts, Hue, WLED/OpenRGB, MIDI, the Python
the live input runs and the live input's device.

| Result | Meaning |
|--------|---------|
| `ok` | Working |
| `warn` | Degraded or unverified; does not fail the run |
| `FAIL` | Will not work; command exits 1 |
| `--` | No check needed |

`/healthz` is an unauthenticated liveness probe. `/api/health` reports
`ok`, `degraded` or `failing`, problems, uptime, engine timing, memory, outputs
and supervisor. Disarmed is informational.

Logs appear in the terminal, under Settings → Check in the app and in `logs/lightshow.log`.
Files are JSON lines, rotated at 10 MB with three retained rotations.
`LOG_LEVEL` changes verbosity; `LOG_FORMAT=pretty|json` controls terminal
format. `/api/logs` supports sequence, level and limit filters. At info level, the
health monitor writes one `component=performance` JSON record every 30 seconds.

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

For local performance checks, check out the commit your change is
based on (for example `git merge-base origin/main HEAD`) in a separate clean
directory, install its locked dependencies with `npm ci`, and set
`LIGHTSHOW_RENDER_REFERENCE` to that directory. CI prepares it automatically.

For a longer trace, run `node scripts/bench-effects-runtime.js --seconds=32`
(`--all` includes every spatial preset; `--switches` changes effects in one persistent renderer;
`--only=v2.scatterFade` isolates one preset).

For browser timings, open the app with `?performance=1` (for example
`/?performance=1#stage`); `window.__lightshowPerformance.snapshot()` returns the
capture and `reset()` starts a new one. Without the parameter nothing is recorded or observed.

The live input's Python tests run in a Python with the packages in `requirements.txt`:
`python -m unittest discover -s tests/python -v`. Tests that need numpy, librosa or
soundfile skip without them.
Repository contribution rules live in [AGENTS.md](AGENTS.md).

## Licence

MIT — see [LICENSE](LICENSE).
