# Header (top bar), view strip and Show rulings

What the operator removed or settled, with his words. `AGENTS.md` says what the Lightshow is for
and stands above this page: a ruling below says what he wanted for one control on one day, and it
is no reason to keep a part. How the page behaves today is in the code and its tests; the briefs
these rulings came from (#108, #113, #126, #204 to #210) are in git history.

- 2026-10-28, the global controls keep one place on every tab, are not duplicated and nothing
  changes Freeze or Blackout as a side effect: "the main controls should stay same place all the
  time, so we dont need to search for them. also they should not be duplicated elsewhere? nor be
  indirectly used" (12:31); "make sure blackout and freeze are not activated unwanted" (11:33);
  "much simpler doesnt mean better" (11:32).
- 2026-11-05, nothing is shown that does nothing in the current state: "i hate lightshow
  webfrontend design. where is my visualizer to select? also what sense has programme on top?";
  "visualizer colour and effect should be part of top bar? the whole new top bar design don't
  really like"; "why do we show colours if we dont have the option? like visualizer or we follow
  visualizer colour?"
- From the 2026-11-05 brief (#108), a failure even if it works: Blackout or Disarm behind a menu;
  a second play button elsewhere; a colour picker that changes nothing; a header that wraps to
  three rows on a laptop.
- 2026-11-07, Armed is shown by the Arm button itself, not by a status pill: "armed we see on the
  button itself right?"
- 2026-11-08 and 2026-11-15, the header's effect picker is gone and the picture source control
  only chooses the source; effects are chosen in Show's list: "the visualizer button doesnt make
  sense for me. why does it has effects to select?"; "also why on the top effects open the list?
  also when going to cm and visuilizer and squid?"
- 2026-11-09, Visualizer names only the picture source. The effect family `ldj.visualizer.*` is
  called Audio-reactive; its ids stay, because saved shows and cues name them.
- 2026-11-14, one Auto show switch and one Play/Stop; no Look button, no programme menu, and
  switching the programme never starts or stops playback: "why do i need to stop playback for the
  change from look to auto? any technical reson at all?=" (02:30); "why do we have look an auto
  show? shoudlnt we not only need a toggle for auto show on off? look is bascially the are called
  picture?" (03:11); "the removal of look dropdown button. thats for sure"; "the rest seem
  alright" (03:11), on the draft that showed Show, Perform and Setup in the strip, with the
  sequence shelf and Stop pads on Perform and one Play/Stop in the header.
- 2026-11-14, no view has a Preview look button: "also what is the reasdon to have the preview
  look bnutton and the look play button?"
- 2026-11-14, a disarmed show nobody attends stops by itself (`outputs.idleStopMin`, 60, 0
  never): "if not we should make sure it stops automatically, lets say 60min or somethign?? i
  mean if show is not arm and page is idel or closed".
- 2026-11-14 (02:29), Show's layout: "the hole color wheel inclusive colour orcder should collapse
  and just leave the colour pallets, which then could be 2 nex to each other?, but i think would be
  better to move color pallets to the rtight top and the colour wheel below backround stays and we
  have effects behind preview 3d window 1-5 next to each other scaling with page width?" Show
  scales with the window, "we scale dynamic" and "we donnt do hardoced shit".
- 2026-11-14 (02:39), the utility effects (the catalogue's `own.energy` family) are not offered
  on Show: "uv wash is brocken effect? dop we need it at all? we have button for that right?"
- 2026-12-04, replacing the top-right palette placement above: "also reduce Palettes down so home
  3d viiew gets bigger and more space Palettes moves down?" The room spans the view, with effects
  and the palettes below it.
- 2026-12-07, on the two-row palette box the change of 2026-12-04 had built from that sentence:
  "also look whjy so mane colouirs schemas got removed? didnt ask for it?" No palette is hidden
  beside the effects: the list shows every palette, as many side by side as their names allow.
  In one column of cards it shows seven rows and scrolls past them. Replaced the same day by one
  row of palettes under the room (2026-12-07, below).
- 2026-12-05, the room gives way to the effects list: shown that the full-width room left no row
  of effects on the first screen of a laptop window, the operator chose "Limit height". Beside
  the palettes the stage takes the height the window leaves above four rows of effects, between
  15rem and the height it has by itself. Replaced on 2026-12-07 by the room on the first screen
  (below).
- 2026-12-07, the room as big as the first screen, the palettes in one row and fewer of them:
  "why is the windows of 3d model so small. and why is it so hard to just reduce colours? it was
  too little now too much?"; "i already decided this? single row and reduce number. make a
  suggestion what to remove first."; "why do we have fixed pixel here? double the size of 3d
  view"; "read full git history to make sure not to introduce regression or bring back what was
  removed and rejected by me". On a page that showed every palette as Show draws it, the operator
  kept six looks and the mark's: Solar Punch, Volcanic, Aurora, Strobe Lab, Ice & Fire, Midnight
  and TycStation. The other twenty looks left the catalogue; saved palettes stay. The room fills
  the window under the header and the view strip; under it the palettes stand in one row, as many
  as fit, and the row scrolls sideways past them; effects and the colour cards follow.
- 2026-12-08, the room is judged in the window a browser has, not at a screen's resolution:
  "resolution matters"; "make sure foundation of the code is good". The first screen is the window
  under the bars inside the page's padding, so its last row stands clear of the shortcuts button.
  The strobe notice and the room share it, and the stage, 3D or 2D, takes what is left, down to
  15rem. Layout tests run at window sizes (a 1920×1080 screen at 125 % leaves about 1536×640 to
  700).
- 2026-12-08, the order under the room, replacing the palettes' row across the view of
  2026-12-07: "effects before colour". Shown three renders of a wide window, the operator chose
  the effects under the room with the colour cards beside them, in the page's order (palettes,
  colour editor, background), the palettes still in one row that scrolls sideways, and no search
  field in Show's palettes.
- 2026-11-14 (15:17), the open colour editor makes the page longer and does not take the
  palettes' room: "the colour wheel should move or resize the panel not go over it"; asked which,
  the operator chose "Push down".
- 2026-11-15, the header has no Freeze button; Resume shows there only while the picture is
  frozen: "also why do we have plkay and freese? both very close connected?" `freeze` and
  `resume` stay in `/api/control`.
- 2026-11-15, a picture source whose preconditions are not met is shown dark with its reason,
  never the main effect as a stand-in: "also i dont like the defauilt that the scene just playing
  until conditions for the visulaisizter or shquid are matched. that is bullshit and confusion
  way to basically say precondidtions not met." Squid without an LED panel is refused (409);
  every other source is accepted while unmet.
- 2026-11-15 (02:19), "Build all": his answer to building, among the other fixes, the header's
  effect picker removed so effects are chosen only in Show's list, the Freeze button out of the
  header with Resume shown only while frozen, and Visualizer and Squid with unmet preconditions
  dark with a yellow reason instead of playing the scene.
- 2026-11-15, Colour + motion is gone, with the effect kind only it fed and its looks Visualizer
  Flow and Visualizer Drift. Asked what it plays when the chosen look ignores the picture, the
  operator answered: "this never was correctly implemented. that is the real issue. the idea was to
  have the colour and the effect matched to visualizer output without having directly mirro the
  output. so this means at least colour should follow the visualizer colour. open is here if aferage
  max or whatever. how much code/compleity is only for this feature? if it is not much and easily
  repromted. i would suggest to just drop it. if it is a lot of code and not easly removed, we should
  investigate what is needed to imlement propper and build it and rollout". Stored
  `inspired` sources load as Effects; the API refuses `inspired`.
- 2026-11-17, a stage moves only while the show plays (replacing "a stage previews by itself" of
  2026-11-14): "the stage shows start on side load, so it runs without play beeing active,
  toglleing play turns it of. exspected would be to not start stage show on side load, except
  play is active?"
- 2026-11-17, Show's effects are one list ("One list"): the quick deck leads it, then the rest A
  to Z, each effect once.
- 2026-12-01, a palette picked on Show is the show's, not the playing effect's: asked whether it
  should stay "for every effect and for Auto show, until you pick another", the operator answered
  "1", stay for all; before, "i tried changeing clours and was a mess".
- 2026-11-15 and 2026-12-01, nothing moves when a value or a state changes: "fix all bugs"
  (2026-11-15, on the milestone review's list); "why does the layout jitter?" (2026-12-01).
- 2026-12-02, an effect's settings open from its tile on Show: asked whether every effect tile on
  Show should get its settings, the editor that until then opened only under Setup → Effect
  settings, the operator answered "Settings on Show". A tile whose effect has no settings offers
  none.
- 2026-12-02, the ported effects no picker offers (the catalogue's `retired` rows that are no
  variant of a listed effect) are listed under Setup → Effect settings, by family, to be judged
  on the lamps: asked whether to show them again for judging or to delete them now, the operator
  answered "Show for judging". Nothing else changes for them: Show's list and the other pickers
  leave out a `retired` row as before, and Show's Audio-reactive group still offers that family's
  seven looks while one of them is selected. He says per family what stays; no control records a
  verdict.
- 2026-12-02, no stage has a Pause preview or a Resume preview button; the preview pauses only by
  idleness (replacing "A preview can be paused" of 2026-11-15). On the button beside the
  header's Play and Stop the operator asked "doubled controlls?"; asked whether the manual button
  should go, the automatic idle pause stay and a click on the stage resume it, he answered "yes
  remove button manual".
- 2026-12-02, the Sequence view and its sequencer are gone: asked whether the view should go
  together with Perform, the operator answered "Delete Sequence".
