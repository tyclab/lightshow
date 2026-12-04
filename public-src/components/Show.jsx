import { StrobesOff } from './Photosensitivity.jsx';
import { StageView } from './StageView.jsx';
import { PlayingVoices } from './NowPlaying.jsx';
import { Bands } from './Bands.jsx';
import { Background } from './Background.jsx';
import { ShowEffects, pictureForm } from './ShowEffects.jsx';
import { ShowCues } from './ShowCues.jsx';
import { pictureSourceSig } from '../picture-source.js';

/** Show: the room across the top, then the effects and colour controls, stacked on a phone. */
export function Show() {
  const picture = pictureForm(pictureSourceSig.value);
  return (
    <div class="show-view">
      <StrobesOff perform />
      <div class={`show-body${picture ? ' picture' : ''}`}>
        <div class="show-room"><StageView compact /><ShowCues /><PlayingVoices stopAll /></div>
        <div class="show-main">
          <ShowEffects />
        </div>
        <div class="show-side">
          <div class="show-colours"><Bands /></div>
          <Background />
        </div>
      </div>
    </div>
  );
}
