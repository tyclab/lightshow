# Implementation contracts

- Colour calculations interpret RGB levels directly (`src/shared/color.ts`). Picture input uses
  `picture.decode` and `picture.blackPoint`; Stage uses a preview model. Firmware behaviour and observed
  settings are recorded in [tycwled's colour contract](https://github.com/tyclab/tycwled/blob/main/fleet/colour-contract.md);
  read it at the installed firmware revision alongside the device GET.
- After the area is read, each recorded member set must match exactly one channel
  (`src/server/hue-sections.ts`). A bridge marked unread has no route.
  Routes, preflight, identify, add and refresh resolve a bridge's lamps as one patch.
- Arming, an armed session ending and a bridge change invalidate its area. Its lamps have no
  route until that area is read again.
- `show.json` stores `hueMembers` beside `show`; legacy output schemas reject unknown keys.
- Closing an active Hue stream attempts a dark frame for its last channels, then stops the owned
  area. Restore or switch off the lamps after disarming outside the party flow.
- Hue streams the renderer's fine levels (`getFine` in `src/server/universes.ts`) only where they
  round to the final byte, never for a protective frame. Direct channel writes leave levels zero,
  so the byte is streamed; byte changes after rendering invalidate mismatched fine levels.
- Hue API 1.31 removed local whitelist deletion. Revoke application access through Hue account
  permissions after identifying the integration that uses the key.
- The live input's stdout (`src/live_input.py`, `src/analysis/live.py`) is NDJSON read line by line
  by `src/live-input.ts`. Library logs belong on stderr.
