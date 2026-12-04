# AGENTS.md — Lightshow

A home party rig that its host operates as little as possible. The operator, 2026-12-02:

> "i want to operate lightshow, but as little as possible. at the moment that is not there yet, but
> goal is to improve it until i basically dont need. details what means exactly are operator only.
> we try to match the feel of the music with the room, or go all out unicorn rainbow barf. since the
> feel is not technically detecable, we need controll for user to guide automation to what is wanted"

This outranks the README, `docs/` and what the code happens to hold.

- The automation plays the show; the page's controls guide it. A touch the operator needs during
  a party is a gap in the automation to close. Which controls that takes, and what "as little as
  possible" means in detail, is the operator's alone: ask, never decide it in either direction.
- One place per action: two controls that do the same thing are a defect on any view. Nothing is
  shown that does nothing in the current state.
- Fix what you find: a doubled control, a control that does nothing, dead code or a false sentence
  in the files a change touches is fixed in that change, without asking. What a change leaves
  undone it names with the reason it could not be built; its scope is no reason.
- The code and the saved data are the facts. A document, a comment, a commit or pull request text
  and another agent's report are claims: check them in the code before you state them or build on
  them, and delete the sentence that turns out false.
- Less: before improving a view, feature or route, check that it is used (saved data, callers, the
  party start). If it is not, do not tidy it: put its removal to the operator as one question with
  that evidence. A recorded decision is no reason to keep a part; the newest word wins.
- The party is in one room: the page shows where the rig stands, not the building around it.
- Sizes follow the font and the window, never fixed pixels, in whatever a change writes or moves;
  nothing moves when a value changes.
- The tabs are Show and Perform; the target is Show, Auto and Setup.
  Add nothing to Perform. MIDI and sACN stay.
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
- Target this fork explicitly with `gh ... --repo tyclab/lightshow`; verify the
  PR URL before sharing it. Do not open upstream PRs. Preserve configured merge
  defaults and hooks; use the repo-local identity or GitHub noreply email.
- Node 24+ runs TypeScript directly: erasable syntax, explicit .ts imports and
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

## Read before the task

- TypeScript, Python, live input, colour values, Hue or outputs:
  [implementation contracts](docs/agents/implementation.md).
- Tests, browser motion, Nix or dependency work:
  [validation and traps](docs/agents/validation.md).
- Display capture or a dark visualizer: [visualizer troubleshooting](docs/agents/visualizer.md).
- The header (top bar), play/stop, Freeze, Blackout, Arm or the master, the view
  strip or the Show view: [header, strip and Show rulings](docs/agents/header.md).
- Deployment, external ports or integration changes:
  [deployment and show safety](docs/agents/deployment.md).

Keep repository-wide instructions here; put task-specific guidance in `docs/agents/`
and link it from this file. README owns human setup and architecture; plans hold open work only.
