import { control } from './control.ts';
import type { Programme } from './control.ts';
import { state, voices } from './state.ts';
import { applyPatch } from './patch.ts';
import { settings } from './settings.ts';
import { isArmed } from './armed.ts';
import { reservations } from './arm-reservation.ts';
import { awaitFrameApplied, identify, isEngineReady } from './engine.ts';
import { HttpError } from '../errors.ts';
import { showStore } from './show-store.ts';
import type { RouteDeps } from './routes/common.ts';
import type { ArmOrigin } from './apply.ts';

export function configureControls({ integrations, applier }: Pick<RouteDeps, 'integrations' | 'applier'>,
  save: () => void): void {
  const start = (programme: Programme): void => {
    if (programme === 'auto') integrations.startAutoShow();
    applyPatch({ running: true });
  };
  const rigReady = (): void => {
    const rig = showStore.status();
    if (rig.pending || rig.error) throw new HttpError(409, 'Resolve the rig settings and wait for the renderer before arming outputs');
  };
  // Every arm, from any page, remote or Home Assistant itself, waits here for Home Assistant's reservation.
  const armOutputs = async (origin: ArmOrigin): Promise<void> => {
    rigReady();
    if (isArmed()) return;
    const arm = await reservations.reserve();
    try {
      rigReady();
      applier.applyChanged(settings.update({ outputs: { armed: true } }), origin);
    } finally {
      if (arm) void (isArmed() ? reservations.running(arm) : reservations.dropped(arm));
    }
    if (!isArmed()) throw new HttpError(503, 'The output state could not be applied');
  };
  control.configure({
    ready: isEngineReady,
    armed: isArmed,
    blackout: () => state.masterBlackout,
    layers: () => voices.size > 0 || state.heldEnergy !== null || state.energyOverride !== null || !!identify.request()?.ids.length,
    arm(on, origin) {
      if (on) return armOutputs(origin ?? { via: 'control' });
      applier.applyChanged(settings.update({ outputs: { armed: false } }), origin ?? { via: 'control' });
      applier.disarmed();
      // After the outputs are off: Home Assistant hears that the stream stopped.
      void reservations.ended();
      if (isArmed()) throw new HttpError(503, 'The output state could not be applied');
    },
    setBlackout(on) { applyPatch({ masterBlackout: on }); save(); },
    validateStart(programme) {
      // The auto show is the live director: it plays what the live input hears.
      if (programme === 'auto' && !integrations.liveListening()) {
        throw new HttpError(409, 'Turn on the live input and wait until it listens before starting the auto show');
      }
    },
    start,
    // A switch ends what the programme drives; the pads, a held energy effect and Identify are the operator's own
    // layers and play on: only Stop clears them.
    switchTo(programme) {
      integrations.stopAutoShow();
      start(programme);
    },
    stop() {
      integrations.stopAutoShow();
      voices.stopAll();
      identify.stop();
      state.heldEnergy = null;
      applyPatch({ running: false, energyOverride: null });
    },
    changed: () => integrations.broadcast(),
    frame: awaitFrameApplied,
  });
}
