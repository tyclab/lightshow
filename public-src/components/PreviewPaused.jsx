import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { idlePause } from '../state.js';
import { pauseNote } from '../utils.js';

// Stage drawings on screen: the DMX monitor (`fallback`) says it only on a view without one.
const stages = signal(0);

/** While a paused page holds no feed (idle-pause.js): why the drawing stopped and what resumes it, laid over the drawing so
 * nothing moves. One button as large as the drawing: a click or a tap on it, or Enter, resumes and starts nothing; a
 * press stays here, so the drawing under it starts no drag. */
export function PreviewPaused({ fallback = false } = {}) {
  useEffect(() => {
    if (fallback) return undefined;
    stages.value++;
    return () => { stages.value--; };
  }, [fallback]);
  const paused = idlePause.paused.value;
  if (paused === null || (fallback && stages.value > 0)) return null;
  return (
    <div class="preview-paused" role="status" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" onClick={() => idlePause.resume()}><span>{pauseNote(paused)}</span></button>
    </div>
  );
}

// Every tag of a stage that draws the feed (stageMode in utils.js).
const FEED_TAGS = ['Preview (disarmed)', 'Preview paused', 'Blackout', 'Live output', 'Offline'];

/** The stage's tag. The feed's tags share one box, so a pause, Blackout and Arm never reflow the toolbar or move the stage. */
export function StageTag({ tag, class: cls }) {
  if (!FEED_TAGS.includes(tag)) return <span class={cls}>{tag}</span>;
  return <span class={`${cls} stage-tag`} data-alt={FEED_TAGS.join('\n')}>{tag}</span>;
}
