# TycStation Lightshow

Lighting controller for Art-Net, sACN, WLED/DDP, OpenRGB and Philips Hue
Entertainment. Control it from the browser, MIDI or REST. Effects play without
Python; the live input, which the auto show and reactive effects follow, runs a
Python with the packages in `requirements.txt`.

```mermaid
flowchart LR
  Controls[Browser / MIDI / REST] --> Server
  Audio[Live audio] --> Server
  Pictures[Picture input] --> Server
  Server --> Renderer
  Renderer --> Preview[Browser preview]
  Renderer --> Arming[Output arming]
  Arming --> Outputs[Lighting outputs]
```

## Start

Use Node.js 26 or newer.

```bash
npm ci
npm start
```

Open **http://localhost:3000**. `npm start` builds the browser client and starts
the server under its supervisor. Set the rig up under Setup, in Rig, Music and
Settings.

The server always starts **disarmed**, including after a crash or restart,
with the programme stopped and Blackout off. Use **Arm** in the header or the versioned
`/api/control` endpoint when the rig should transmit. Arming does not start the programme.

A fresh patch has four Cameo ROOT PAR 6 fixtures in 12-channel mode, on
Art-Net universe 0 at addresses 1, 13, 25 and 37.

For an external service manager that owns restarts:

```bash
node server.js --no-supervisor
```

## Live input

The live input hears the music as it plays: what this computer plays (WASAPI
loopback on Windows, the output's monitor on Linux) or an input, such as a line-in
off the booth. Enable it in Music → Live input, choose what it listens to and the device, and
check that it says **Listening**. The server runs `src/live_input.py` as a
subprocess under a Python that has the packages in `requirements.txt`:

```bash
python -m pip install -r requirements.txt
```

`live.pythonPath` (Music → Live input → Python) names the interpreter; blank detects one, trying a `.venv` in the
data directory first and preferring an interpreter that has those packages.

## MIDI

Select input/output ports in Settings → MIDI. The built-in map is for a
Behringer X-Touch Compact in **Standard MIDI mode** (Layer A).

Learn binds the next matching control to an action. Reset restores the
built-in X-Touch Compact map. Custom maps live in `config/midi-map.json`.
Flashing actions use the same limits as the browser controls.

Motorised fader feedback defaults on; disable `midi.controlFeedback` for an
echoing loopback.

## Network access

<details>
<summary>Remote browsers and reverse proxies</summary>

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

</details>

## Upgrade and rollback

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

| Location | Contents |
| --- | --- |
| `config/settings.json` | Settings and credentials; gitignored, mode 0600 |
| `config/stage-room.json` | Optional private Stage geometry and light bindings; mode 0600; see [Rooms in Stage](docs/stage-room.md) |
| `config/show.json` | Art-Net routing, fixture patch with device addresses, custom profiles; gitignored |
| `logs/` | Structured logs, including client addresses and user agents; gitignored |

A JSON store file that cannot be parsed or fails
validation is moved aside as `.invalid-<timestamp>` and defaults load; a settings
or rig file with an unknown format version is left intact.

## Outputs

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

Profiles in use cannot be
deleted.

Identify on a patched fixture goes through the show's outputs and reaches the
rig only while they are armed. Identify of a device that is not in the patch (a
WLED or OpenRGB device by its host, a Hue lamp through its bridge, an Art-Net
node's locate) is sent to that device armed or not.

### WLED

Removing a fixture or disarming sends darkness and stops updates; what the
board shows afterwards is its own configuration.

**Read again** beside a patched
WLED in Rig → Outputs → WLED (`POST /api/wled/refresh` with `{ fixtureId }`) reads
its LEDs, its segment and its ledmap again.
A read that would change the fixture's cell count or its grid changes
nothing until it is confirmed.

A board with "Respect LED Maps" (`if.live.rlm`) off takes a stream in the order of
its LEDs. The server reads that setting and the board's ledmap when it starts, when
a WLED joins the patch and at every arm, and sends such a board its LEDs alone, in
that order. A board that does not answer keeps the order read before and is asked
again every 5 s.

A board in WLED live override (`lor` 1 or 2) keeps its own effect and ignores the
show. While the outputs are armed the server reads each patched WLED every 10 s
and names such a board under Settings → Check and in `/api/health`
(`outputs.wled`). The server never changes `lor`.

For other DDP receivers: The server
never sends such a device an HTTP request.

### OpenRGB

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

## Safety

Arming asks nothing: rapid-flash effects and strobes play as soon as the outputs
are armed, within the flash limits below. `GET /api/safety` and the state always
report `photosensitivityAcknowledged: true`; `POST /api/safety/acknowledge` is
still answered for remotes that send it. Disarm stops show streams; direct
identification of unpatched devices remains available.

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
pixel-input or room-picture lease: a claim needs armed outputs. The screen
itself shows the page as it renders; the screen picture is not flash-limited.

Disarm when releasing the rig to the house. Blackout alone does not release
Hue Entertainment, WLED realtime control or OpenRGB ownership. Every restart
is disarmed; an integration must deliberately re-arm. Disarm leaves programme
transport and the picture hold unchanged. Outputs left armed with no programme,
voice or pixel input active for
`outputs.idleDisarmMin` minutes (15), checked every 10 s, are disarmed as `/api/outputs/disarm`
would.

A disarmed show nobody attends is stopped. While disarmed and `control.playing`
or `control.layers` is true, `outputs.idleStopMin` minutes (60, in the live
state as `idleStopMin`) without an accepted control action and without a page's
`activity` event end it with the same `stop` the header sends. Polling, status reports and other requests do
not count, so a remote that leaves a disarmed programme running on purpose sets
`idleStopMin` to `0`. Armed, the show is never stopped this way
and the idle disarm above applies.

After `subscribe: ['samples']` an authenticated Socket.IO client gets the live
input as heard: `samples` events `{ g, end, rate, data, at }`, `data` mono 16-bit
little-endian samples up to the stream's sample count `end` of live input
process `g`, at most 1024 a packet. Each packet waits for the client's
acknowledgement, for at most a second; a slow client gets the newest samples
and never a backlog (`src/server/sample-relay.ts`). The live input sends
samples only while a client subscribes.

## External picture input

<details>
<summary>Connect a picture sender</summary>

The capture helper runs separately from the lighting server. Its options are listed by:

```bash
cd tools/browser-visuals
npm ci --omit=dev
node cli.js --help
```

The default mode only manages the display: it does not read the Lightshow token,
connect to the lighting server or claim a fixture.

Preview writes a local PPM image and never connects to the Lightshow.

For panel streaming, pass your own fixture and grid.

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

Outputs must already be armed.
Accepted frames renew the two-second timeout; rejected frames do not. Claims
belong to one socket and cannot survive disconnection or disarm. Rate-limit and
validation errors return `{ ok: false, code, error }`; repeated message flooding
disconnects the sender. Authenticated `GET /api/pixel-input` reports active input
dimensions and remaining time, without exposing ownership keys or pixel data.

The pixel modes read the lightshow URL and token file named in the Party Visuals
configuration (`--nodecg-config`) only in the helper's process; the Lightshow credential never reaches the
browser. The helper claims only while the outputs are armed and **Visualizer**
is the picture source, and it never arms outputs.
With pixel or room output on Windows it keeps the displays awake while the outputs are armed.

With **Visualizer** selected, a sender claims the room picture over the
authenticated socket and sends one RGB colour per rig unit, sampled from the
picture at the unit's plan position. The sender asks the server for the unit
list and claims against its signature; a re-patched or re-placed rig answers
`STALE`, and the sender fetches the units again and claims anew.

One sender holds the picture at a time; `GET /api/picture` reports the selected
source, the black point, the decode, the grade, the live lease without pixel
data and `unmet`.

**Squid** in the picture source plays the TycStation squid on the rig's largest LED
panel: the DDP grid with the most cells, the first patched on a tie.
A rig without an LED panel cannot be given the Squid: `POST
/api/picture/source` answers 409 `squid_no_panel` and changes nothing.

A chosen source that cannot paint is shown, not masked.

The Stage room import is described in [Rooms in Stage](docs/stage-room.md).

</details>

## Remote control

<details>
<summary>Integrations and control requests</summary>

Use authenticated REST commands and a sensor polling `/api/state/live` (every
live key of `/api/state`, without its catalogues, its DMX snapshot or the rig's `fixtures` and
`profiles`); the server
requires no Home Assistant-specific transport. Supply `X-Lightshow-Token` and
`Content-Type: application/json` for JSON bodies. The page itself can sit in Home Assistant's
sidebar behind its login through a path-stripping ingress proxy that sends the
token header ([Under a path prefix](#under-a-path-prefix)).

`GET /api/control` returns `{ ok, control }`. Send a deliberate action with the
last displayed `version: 1`, `session` and `revision` to `POST /api/control`, plus
`action` and optional `programme` (`look`, `auto`). Actions are
`select`, `start`, `stop`, `freeze`, `resume`, `arm`, `disarm`, `blackout`, `restore`.
`select` or `start` naming another programme while one plays switches to it in one
step. `select` naming another programme while nothing plays starts nothing.
Starting `auto` needs a listening live input (409 otherwise).

`control.layers` is true while a voice (pad), a held energy effect or Identify is on:
the layers Stop clears besides the programme.

A successful response follows the renderer acknowledgement. If none arrives
within 2 seconds the action fails and `control.fault` says so; an acknowledgement
that arrives later clears that fault and marks the revision applied.

A 409 requires a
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

Stored secrets are never returned by the settings API.

Each arm or disarm that changes the state logs one line under `component=outputs`
with `armed` and `via`; one made by a request adds its `route` (method and path,
without the query string), `remote` address and, when sent, `forwardedFor`,
`userAgent` and `client` (the `X-Lightshow-Client` header). Each Socket.IO
connection logs the client's address (the first `X-Forwarded-For` value when set)
and its `User-Agent`.
Tokens, the query string and other headers are never logged.

With `homeAssistant.url` set in `config/settings.json`, every Arm (the page, MIDI,
the API, Home Assistant's own) waits for Home Assistant's light engine: for each
entry of `homeAssistant.reservations` (`source`, `address`, optional `darken` and
`keep`) it calls `tyc_lightdesk.reserve` with this server's `control.session` and a
new arm id, authenticated by `homeAssistant.token` (a long-lived access token,
stored like the access token and never returned by the settings API). The outputs
arm only once every entry answers `reserved`. No answer within 5 seconds, a
refusal or a Disarm meanwhile leaves them disarmed, and the Arm is refused with
the reason (409 and `control.fault`); an Arm while armed changes nothing and asks
nothing. `tyc_lightdesk.released` then hears `armed: true`, and `armed: false` at
every disarm and, within the shutdown's two seconds, at shutdown. Without
`homeAssistant.url` the outputs arm as before.

If Home Assistant manages an OpenRGB Effects plugin, set `homeAssistant.openRgb`
to an object with the patched OpenRGB `host` and the `sensor` entity that polls
the armed state. Arm requests an immediate sensor refresh. Only that
PC waits for the plugin to report its effects stopped before streaming.
Home Assistant restores the profile on its usual poll after Disarm.

</details>

## Pre-show checks and diagnostics

Run `npm run preflight` or use Settings → Check. Checks cover patch/output
configuration, Art-Net nodes, sACN conflicts, Hue, WLED/OpenRGB, MIDI, the Python
the live input runs and the live input's device.

A preflight pass reports the implemented checks, not a lamp measurement. Logs are available under Settings → Check and in `logs/lightshow.log`.

`/healthz` is an unauthenticated liveness probe. `/api/health` reports
`ok`, `degraded` or `failing`, problems, uptime, engine timing, memory, outputs
and supervisor. Disarmed is informational.

## Development

```bash
npm run build:client       # build the browser assets
npm run watch:client       # rebuild browser assets on changes
npm run dev                # watch the server, without supervisor
npm run lint
npm run typecheck
npm test
npm run test:performance   # serial render budgets, after other tests finish
npm run test:e2e
```

Playwright uses a temporary server/config with output disabled;
install its Chromium with `npx playwright install chromium` when needed.

For local performance checks, check out the commit your change is
based on (for example `git merge-base origin/main HEAD`) in a separate clean
directory, install its locked dependencies with `npm ci`, and set
`LIGHTSHOW_RENDER_REFERENCE` to that directory. CI prepares it automatically.

For browser timings, open the app with `?performance=1` (for example
`/?performance=1#rig/room`); `window.__lightshowPerformance.snapshot()` returns the
capture and `reset()` starts a new one. Without the parameter nothing is recorded or observed.

The live input's Python tests run in a Python with the packages in `requirements.txt`:
`python -m unittest discover -s tests/python -v`. Tests that need numpy, librosa or
soundfile skip without them, and fail without them where `CI=true` (the CI job installs all three).
Repository contribution rules live in [AGENTS.md](AGENTS.md).

## Licence

MIT — see [LICENSE](LICENSE).
