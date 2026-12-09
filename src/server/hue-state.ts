import type { HueFault, HueOccupant, HueState } from './hue-clip.ts';

// Whether the lightshow can use a bridge and why not, armed or not: every reader shows this and derives none of its own.

/**
 * | State | While |
 * |---|---|
 * | off, not-set-up | the bridge is switched off, or lacks its address, pairing or area: not in use |
 * | checking | on and set up, its area list not read yet |
 * | ready | it answers with the lightshow's key, still has the picked area and streams for no other app |
 * | connecting, streaming | armed: a session is being opened, or runs |
 * | unreachable, key-refused, bridge-error | a read or a start got no answer, a 401 or 403, or another error |
 * | area-missing, held | it answers without the picked area; another app streams on it and is never displaced |
 * | identity-unknown, duplicate-host | armed: the key's application is not known; another entry with its address streams |
 * | handshake-failed, stream-lost | the stream never came up, or ended |
 * | release-failed | a session of the lightshow could not be stopped and the bridge still shows it |
 * | lamps-unresolved | the bridge is usable; some of its lamps in the patch are on no channel of the area |
 */
export const HUE_BRIDGE_STATES = ['off', 'not-set-up', 'checking', 'ready', 'connecting', 'streaming', 'unreachable',
  'key-refused', 'bridge-error', 'area-missing', 'held', 'identity-unknown', 'duplicate-host', 'handshake-failed',
  'stream-lost', 'release-failed', 'lamps-unresolved'] as const;
export type HueBridgeStateId = typeof HUE_BRIDGE_STATES[number];

/** `reason` and `fix` are set exactly while the show cannot reach the bridge's lamps, or some of them. */
export interface HueBridgeState {
  state: HueBridgeStateId;
  reason: string | null;
  fix: string | null;
}

/** The area watch's last read of the bridge's area list; `own`: the picked area streams under this application. */
export type HueWatch =
  | { read: 'pending' }
  | { read: 'ok'; own: boolean }
  | { read: 'area-missing' }
  | { read: 'failed'; fault: HueFault; error: string };

export interface HueBridgeFacts {
  label: string;
  enabled: boolean;
  configured: boolean;
  armed: boolean;
  watch: HueWatch;
  occupant: HueOccupant | null;
  /** Armed: the application identity could not be looked up. */
  unverified: boolean;
  stream: { status: HueState; fault: HueFault | null; error: string | null };
  /** The watch read the bridge after the stream failed and found what it failed for over. */
  refuted: boolean;
  /** By label: the bridge's lamps in the patch that its area resolves to no channel. */
  unresolved: readonly string[];
}

const PLACE = 'Rig → Outputs → Philips Hue';

export const REGROUPED_FIX = `The area was changed in the Hue app. Remove those lamps and add them again from ${PLACE}.`;

const FIXES: Record<HueFault, string> = {
  unreachable: 'Check that the bridge has power and is on this network, and that its address has not changed. The lightshow asks it again by itself.',
  'key-refused': `Pair the bridge again in ${PLACE} (Pair again): the key the lightshow holds is not valid on the bridge at this address.`,
  'bridge-error': 'The lightshow asks the bridge again by itself. If the error stays, restart the bridge.',
  'area-missing': `It was probably renamed or rebuilt in the Hue app. Pick the area again in ${PLACE}.`,
  held: 'Stop that sync (a Sync Box\'s light sync, the Hue app or another controller). The lightshow never takes a bridge from another app and joins by itself once it is free.',
  'identity-unknown': `Pair the bridge again in ${PLACE} (Pair again).`,
  'duplicate-host': `Two entries in ${PLACE} name this bridge. Forget one of them.`,
  'handshake-failed': 'The lightshow tries again by itself, 2 s to 60 s apart. If it stays, check that UDP port 2100 reaches the bridge, then pair it again.',
  'stream-lost': 'The lightshow joins again by itself, 2 s to 60 s apart.',
  'release-failed': 'The lightshow releases the session before its next stream. Until the bridge ends it, no other app can stream to the bridge.',
};

function causeOf(fault: HueFault, error: string | null, occupant: HueOccupant | null): string {
  const said = error ? ` (${error.replace(/\.$/, '')})` : '';
  switch (fault) {
    case 'unreachable': return `the bridge does not answer${said}`;
    case 'key-refused': return 'the bridge refuses the lightshow\'s key';
    case 'bridge-error': return `the bridge answered with an error${said}`;
    case 'area-missing': return 'the bridge no longer has the entertainment area picked for it';
    case 'held': {
      if (!occupant) return 'another app streams to it';
      const app = occupant.streamer ? `; app ${occupant.streamer.slice(0, 8)}` : '';
      return `another app streams area "${occupant.area}" on it (a Sync Box, the Hue app or another controller${app})`;
    }
    case 'identity-unknown': return 'the lightshow\'s application identity on the bridge could not be verified';
    case 'duplicate-host': return 'another entry with the same address already streams to this bridge';
    case 'handshake-failed': return `the bridge did not complete the stream handshake${said}`;
    case 'stream-lost': return `the stream to the bridge was lost${said}`;
    case 'release-failed': return `the lightshow's last session on the bridge could not be released${said}`;
  }
}

const quiet = (state: HueBridgeStateId): HueBridgeState => ({ state, reason: null, fix: null });

export function hueFaultState(label: string, fault: HueFault, error: string | null = null, occupant: HueOccupant | null = null): HueBridgeState {
  return { state: fault, reason: `The show cannot reach the lamps of Hue bridge "${label}": ${causeOf(fault, error, occupant)}.`, fix: FIXES[fault] };
}

const NAMED = 3;

function regrouped(label: string, lamps: readonly string[]): HueBridgeState {
  const named = lamps.slice(0, NAMED).map((lamp) => `"${lamp}"`);
  const more = lamps.length - named.length;
  const list = more ? `${named.join(', ')} and ${more} more` : [named.slice(0, -1).join(', '), named.at(-1)].filter(Boolean).join(' and ');
  return { state: 'lamps-unresolved', reason: `The show cannot reach ${list} on Hue bridge "${label}": the area was regrouped in the Hue app.`, fix: REGROUPED_FIX };
}

/** A running stream outranks an older read; then who holds the bridge, what the watch read, what the stream said. */
export function hueBridgeState(facts: HueBridgeFacts): HueBridgeState {
  const { label, watch, stream } = facts;
  if (!facts.enabled) return quiet('off');
  if (!facts.configured) return quiet('not-set-up');
  const lamps = () => (facts.unresolved.length ? regrouped(label, facts.unresolved) : null);
  if (stream.status === 'streaming') return lamps() ?? quiet('streaming');
  if (facts.occupant) return hueFaultState(label, 'held', null, facts.occupant);
  if (watch.read === 'failed') return hueFaultState(label, watch.fault, watch.error);
  if (watch.read === 'area-missing') return hueFaultState(label, 'area-missing');
  if (facts.unverified) return hueFaultState(label, 'identity-unknown');
  if (stream.status === 'failed' && !facts.refuted) return hueFaultState(label, stream.fault ?? 'stream-lost', stream.error);
  // Refuted while armed: the sender tries again at its next frame.
  if (stream.status === 'connecting' || (stream.status === 'failed' && facts.armed)) return quiet('connecting');
  if (watch.read === 'pending') return quiet('checking');
  return lamps() ?? quiet('ready');
}
