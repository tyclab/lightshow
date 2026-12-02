# What the Lightshow is for

Read this before any change. It outranks the README, the other pages under `docs/agents/` and whatever the
code happens to hold: where they disagree with it, they are what is wrong.

## Purpose

A home party rig. The operator is the host and is with the guests, so nobody operates the rig during a party:
the party start arms it (Home Assistant), the Auto show plays to the music the room hears, and it ends by
itself. The page is for setting the rig up before a party and for choosing what plays. It is not a lighting
console: a part only someone at a desk during the show would use does not belong in it.

The operator, 2026-12-02: "do we still should have perfome? i think my use case doesnt really need it? we should
rather have auto mode tab", then "fully replace perform with auto make sure to clean up code it is a mess".

## What follows

- **One place per action.** "the main controls should stay same place all the time, so we dont need to search
  for them. also they should not be duplicated elsewhere? nor be indirectly used" (2026-10-28); "doubled
  controlls?" (2026-12-02). Two controls that do the same thing are a defect, on any view.
- **Nothing is shown that does nothing** in the current state ("why do we show colours if we dont have the
  option?", 2026-11-05).
- **Fix what you find.** A doubled control, a control that does nothing, dead code or a false sentence met in
  the files a change touches is fixed in that change. It needs no decision; these rules are the decision. On a
  report that listed doubled controls as "Noted, not touched. This needs a ruling": "this is aexactly the
  bullshit that leads to issues over and over again" (2026-12-02). What a change leaves undone it names with
  the reason it could not be built, and that reason is never its scope.
- **Less.** Before improving a view, a feature or a route, check that the purpose needs it and that it is used
  (saved data, callers, the party start). If it is not, do not tidy it: put its removal to the operator as one
  question with that evidence. Removing code needs its callers checked (Home Assistant, MIDI, saved files, the
  API contract test) and nothing more.
- **A recorded decision is no reason to keep a part.** `header.md` holds what the operator said about one
  control on one day. The newest word wins, and a part that was only shown in a draft he accepted was not
  ordered by that.
- **The party is in one room.** "why is it again hole flat not only living room where party is happening"
  (2026-12-02): what the page shows of the room is where the rig stands, not the building around it.
- **Sizes follow the font and the window**, never fixed pixels ("we donnt do hardoced shit", "we scale dynamic",
  2026-11-14), in whatever a change writes or moves. Nothing moves when a value changes ("why does the layout
  jitter?", 2026-12-01).

## The page

| Place | For |
| --- | --- |
| Show | choosing what plays and its colours, beside the stage |
| Auto | what the Auto show does, what it hears, the picture, safety |
| Setup | the rig, effect settings, music, settings |

Going, on the operator's word of 2026-12-02: Perform with its pad deck, Matrix board, strobe pad and palette
strip (Auto takes its place), and the Sequence view with its sequencer ("Delete Sequence"). Until they are
gone, add nothing to them and tidy nothing in them. Staying although unused today: MIDI ("want to keep midi for
future") and sACN. Gone before: the planned track show, the first-run wizard, the A/B compare.
