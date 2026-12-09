import { StrobesOff } from './Photosensitivity.jsx';
import { StageView } from './StageView.jsx';
import { PlayingVoices } from './NowPlaying.jsx';
import { Bands } from './Bands.jsx';
import { Background } from './Background.jsx';
import { ShowEffects, pictureForm } from './ShowEffects.jsx';
import { ShowCues } from './ShowCues.jsx';
import { pictureSourceSig } from '../picture-source.js';

/** Show: the first screen holds the strobe notice and the room; the effects follow, then the cue row over the colour controls, stacked on a phone. */
export function Show() {
  const picture = pictureForm(pictureSourceSig.value);
  return (
    <div class="show-view">
      <div class={`show-body${picture ? ' picture' : ''}`}>
        <div class="show-first">
          <StrobesOff perform />
          <div class="show-room"><StageView compact /><PlayingVoices stopAll /></div>
        </div>
        <div class="show-main">
          <ShowEffects />
        </div>
        <div class="show-side">
          <ShowCues />
          <div class="show-colours"><Bands /></div>
          <Background />
        </div>
      </div>
    </div>
  );
}
