// A Hue bridge's state is the server's (src/server/hue-state.ts), with the sentence that says why the show
// cannot reach its lamps and what to do. The page only words the state and sums the bridges up for the chip.

export const HUE_STATE_WORDS = {
  off: 'off',
  'not-set-up': 'not set up',
  checking: 'checking',
  ready: 'ready',
  connecting: 'joining',
  streaming: 'joined',
  unreachable: 'unreachable',
  'key-refused': 'key refused',
  'bridge-error': 'bridge error',
  'area-missing': 'area missing',
  held: 'held',
  'identity-unknown': 'not verified',
  'duplicate-host': 'listed twice',
  'handshake-failed': 'handshake failed',
  'stream-lost': 'stream lost',
  'release-failed': 'release failed',
  'lamps-unresolved': 'lamps regrouped',
};

export const hueStateWords = (state) => HUE_STATE_WORDS[state] || state || '—';

const FINE = {
  checking: 'the bridges are being read',
  joining: 'a session is being opened',
  joined: 'the show streams to the bridges',
  ready: 'every bridge answers, has its area and streams for no other app',
};

/**
 * The bridges that are on and set up, in one line: null with none; `warned` those the show cannot reach, each with
 * its reason, and `words` what the line reads after "Hue". The state leads and the bridge follows, so a narrow
 * chip cuts a name short, never the reason. "ready" is said only when every bridge is.
 */
export function hueSummary(bridges) {
  const list = Array.isArray(bridges) ? bridges : [];
  if (!list.length) return null;
  const warned = list.filter((b) => b.reason);
  if (warned.length) {
    const byState = new Map();
    for (const b of warned) byState.set(b.state, [...(byState.get(b.state) || []), b.label || b.id]);
    const words = [...byState].map(([state, labels]) => `${hueStateWords(state)}: ${labels.join(', ')}`).join(' · ');
    return { warned, words, title: warned.map((b) => [b.reason, b.fix].filter(Boolean).join(' ')).join('\n') };
  }
  const count = (state) => list.filter((b) => b.state === state).length;
  const joined = count('streaming');
  const key = count('checking') ? 'checking' : count('connecting') ? 'joining' : joined ? 'joined' : 'ready';
  const words = key === 'joined' && joined < list.length ? `joined ${joined} of ${list.length}` : key;
  return { warned, words, title: `Hue ${words}: ${FINE[key]}` };
}
