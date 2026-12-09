# AGENTS.md — Lightshow

A home party rig that its host operates as little as possible. The operator, 2026-12-02:

> "i want to operate lightshow, but as little as possible. at the moment that is not there yet, but
> goal is to improve it until i basically dont need. details what means exactly are operator only.
> we try to match the feel of the music with the room, or go all out unicorn rainbow barf. since the
> feel is not technically detecable, we need controll for user to guide automation to what is wanted"

This outranks the README, `docs/` and what the code happens to hold. A rule below carries his
words where he said them; one without is an agent's reading of the purpose, and his newest word
outranks it.

- The automation plays the show; the page's controls guide it. A touch the operator needs during
  a party is a gap in the automation to close. Which controls that takes, and what "as little as
  possible" means in detail, is the operator's alone: ask, never decide it in either direction.
- One place per action: two controls that do the same thing are a defect on any view ("they
  should not be duplicated elsewhere? nor be indirectly used", 2026-10-28; "doubled controlls?",
  2026-12-02). Nothing is shown that does nothing in the current state ("why do we show colours
  if we dont have the option?", 2026-11-05).
- Fix what you find: a doubled control, a control that does nothing, dead code or a false sentence
  in the files a change touches is fixed in that change, without asking (on a report that left
  doubled controls "Noted, not touched": "this is aexactly the bullshit that leads to issues over
  and over again", 2026-12-02). What a change leaves undone it names with the reason it could not
  be built; its scope is no reason.
- The code and the saved data are the facts. A document, a comment, a commit or pull request text
  and another agent's report are claims: check them in the code before you state them or build on
  them, and delete the sentence that turns out false.
- Less: before improving a view, feature or route, check that it is used (saved data, callers, the
  party start). If it is not, do not tidy it: put its removal to the operator as one question with
  that evidence. A recorded decision is no reason to keep a part; the newest word wins.
- What he removed stays removed: read a view's git history before changing it ("read full git
  history to make sure not to introduce regression or bring back what was removed and rejected
  by me", 2026-12-07). Removed on his word: the header's effect picker, Look button, programme
  menu, Freeze button and Armed pill; a second play button; Preview look; a stage's Pause preview
  button; Colour + motion; the Sequence view; a stand-in effect for a picture source whose
  preconditions are unmet; the search field in Show's palettes.
- The party is in one room ("why is it again hole flat not only living room where party is
  happening", 2026-12-02): the page shows where the rig stands, not the building around it.
- Sizes follow the font and the window, never fixed pixels ("we donnt do hardoced shit", "we scale
  dynamic", 2026-11-14), in whatever a change writes or moves; nothing jumps when a value changes
  ("why does the layout jitter?", 2026-12-01). A view is judged in the window a browser has, not
  at a screen's resolution ("resolution matters", 2026-12-08).
- The tabs are Show and Perform; the target is Show, Auto and Setup ("fully replace perform with
  auto", 2026-12-02). Add nothing to Perform. MIDI stays ("want to keep midi for future",
  2026-12-02). sACN has no word of his: ask before removing or extending it.
- README holds setup, protocols and safety for a person, not the page control by control: where
  it still does, a change deletes the description of what it touches instead of rewriting it.

## Rules

- Name each result's source: code, a test or CI run, a browser capture, the saved rig data, a
  device read or the operator's judgment. Use "exact", "verified" or "measured" only beside the
  raw output that supports it; raw output from an installed rig stays out of this public
  repository.
- Keep this public repo free of private addresses, deployment identities,
  personal/employer details and source-application names. Secrets never enter
  logs, browser state or tracked files.
- Every startup remains disarmed. Preserve blackout, flash limits, photosensitivity
  acknowledgement, output shutdown and preview/output parity. Do not arm physical
  outputs without authorization.
- Fetch and inspect incoming work before editing; preserve concurrent branches
  and use an isolated worktree when changes overlap.
- Verify the PR URL before sharing it. Preserve configured merge defaults and
  hooks; use the repo-local identity or GitHub noreply email.
- Node 26+ runs TypeScript directly: erasable syntax, explicit .ts imports and
  import type. Browser sources are in public-src/; do not commit generated bundles
  or installation data.
- Keep the server as the show orchestrator, with displays as separate clients.
  Scope changes preserve the output safety contract.

Keep code/config comments at or below 20% of nonblank lines; preserve licenses,
tool directives and runtime descriptions. Only the operator may grant a documented,
file-specific exception. See the shared [maintenance policy](https://github.com/tyclab/flakelab/blob/main/docs/agents/maintenance.md)
for exclusions and counting rules. Before removing code, check its callers (Home
Assistant, MIDI, saved files, the API contract test); what nothing uses goes. Keep README
commands and diagrams true.

## Local tests

- Playwright's headless shell from Nix has no WebGL: Stage falls back and every motion test reads
  zero. Run them in full Chromium with `--use-gl=angle --use-angle=swiftshader
  --enable-unsafe-swiftshader --ignore-gpu-blocklist`, under WSLg with `WAYLAND_DISPLAY` unset, and
  check for a `webgl2` context first (tried 2026-12-08).
- On Nix the MIDI tests fail with libasound `ERR_DLOPEN_FAILED` unless `LD_LIBRARY_PATH` holds
  `$(nix build --no-link --print-out-paths nixpkgs#alsa-lib)/lib` (tried 2026-12-08).
- Where the box's own `node` is older than 26, run the server and the tests as
  `nix shell nixpkgs#nodejs_26 -c <command>` (tried 2026-12-09: on Node 24 `node server.js` stops
  with its version message).

Agent instructions live in this file alone: a page behind a link is one an agent may not read.
README owns human setup and architecture; plans hold open work only.
