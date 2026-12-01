# Validation and Nix troubleshooting

Read for this topic; paths below are relative to the repository root unless stated otherwise.

Run `npm run check` and `npm run build:client` for JavaScript/TypeScript changes.
For browser behavior, run `npm run test:e2e` with Playwright Chromium installed.
For Python changes, run `python -m unittest discover -s tests/python -v` in a Python
with the packages in `requirements.txt`; report missing dependencies, skipped tests and failures.
Validate comment edits with parser/AST comparisons as well as relevant tests.
Do not update golden outputs merely to make a failing check pass.

- Without WebGL (Playwright's headless shell from Nix has none) Stage falls back
  and every motion test reads zero. Run e2e with a config whose desktop project
  sets `channel: 'chromium'` and `launchOptions.args` `--use-gl=angle
  --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`, after
  `npm i --no-save @playwright/test@<version of the installed browsers>`. Some
  Chromium builds give no WebGL with those SwiftShader flags; `--use-gl=angle
  --use-angle=vulkan --enable-features=Vulkan` does. Check that the configured
  browser creates a `webgl2` context before trusting a motion test.
- Stage motion is `stageMotion` in `tests/e2e/stage-image.js`. A stage draws the
  server's feed, armed or disarmed, so a stopped show does not move; only an audition
  and the effect editor's stage draw in the browser, on the demo beat. The zero
  control is stopped with Background off and no Freeze, voices or fixture
  overrides; every darkness or zero-motion test clears those first, since a stopped
  show still renders Background (`src/server/renderer.ts`) and a frozen picture.
- A page times a frame of the engine's feed when it draws it, not when the engine
  made it: the server samples the feed on its own timer, the page paints on its
  next animation frame and a test reads the plot one frame later. Against the
  engine's stamp that delay moves by 30 to 75 ms from frame to frame (measured on
  2 and 4 CPUs). A rate per second of the engine's output is counted in the
  engine (`/api/health` `engine.roomChanges` for the flash limit); what the page
  drew shows that the light changes, or changes more often than a bound.
- On Nix, `npm run check` fails the MIDI tests with libasound `ERR_DLOPEN_FAILED`
  unless `LD_LIBRARY_PATH` holds
  `$(nix build --no-link --print-out-paths nixpkgs#alsa-lib)/lib`.
- `npm audit fix --omit=dev` prunes dev dependencies; run `npm install` after it.
- `package.json` overrides `ws` under `engine.io-client` to `^8.23.0` (2026-12-01): engine.io-client 6.6.8
  pins `~8.21.0`, which GHSA-37g9-w4hg-h9qr covers (ws 8.0.0 to 8.22.2), and `npm audit --omit=dev` is part
  of the gate. Drop the override once engine.io-client's own range reaches 8.22.3. A changed override
  reaches the lockfile only after the nested entry is removed from it and `npm install` runs.
- A flaky test is a race until proven otherwise. Reproduce it on `main`
  deterministically (`page.clock.install()` with `pauseAt` between action and
  reload, `page.routeWebSocket` delaying server frames, `kill -STOP` with the code's
  own accounting) and `git blame` the cause before touching assertions; repeated
  runs prove nothing. Tests that mock timers inject `now`. Timings inflate under
  the parallel suite and on a saturated host: measure rates on an idle one.
