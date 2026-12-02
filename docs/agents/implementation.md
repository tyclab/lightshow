# Implementation contracts

Read for this topic; paths below are relative to the repository root unless stated otherwise.

- A Hue section streams to the area channel whose members equal the ones it
  recorded (`src/server/hue-sections.ts`), never to a stored number the bridge may
  have given other members; a section without exactly one such channel stays dark.
  Whatever reasons about which fixture lights which lamp (routes, preflight,
  identify, add, refresh) resolves a bridge's lamps as one patch with `followArea`.
- An arm, a session that ended while armed and a change of the bridge make its
  area unread: its lamps have no route until the area is read again. Do not add a
  path that opens a session on numbers read before the one before it ended.
- In `show.json` the recorded members sit beside `show` (`hueMembers`), never in a
  Hue output: the build before them refuses an output key it does not know and
  would start on the default patch after a rollback.
- Releasing a Hue Entertainment session restores nothing: the server sends each
  lamp a dark frame and releases the area. Whatever disarms outside the party flow
  must restore or switch the lamps off afterwards.
- A Hue lamp streams the levels the renderer keeps beside its bytes (`getFine` in
  `src/server/universes.ts`), read only where they round to the final byte and never
  for a protective frame. A stage that changes a lamp's bytes after rendering holds
  without touching the levels; one that writes a lamp's channels itself (not through
  `writeDimmer` or `writeEmitters`) leaves them at zero, which streams the bytes.
- Hue application keys are revoked only at account.meethue.com; bridges refuse a
  local DELETE since API 1.31. Check which integration a key backs first.
- The live input's stdout (`src/live_input.py`, `src/analysis/live.py`) is NDJSON
  that `src/live-input.ts` reads line by line. Keep library logs on stderr.
