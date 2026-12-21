// Home Assistant's word before an arm: its light engine reserves the stream's lamps for this server's session and
// that arm (tyc_lightdesk.reserve), and hears whether the stream runs or stopped (tyc_lightdesk.released).
// Without homeAssistant.url the outputs arm as before.
import { randomUUID } from 'node:crypto';
import { HttpError, messageOf } from '../errors.ts';
import { control } from './control.ts';
import { logger } from './log.ts';
import { settings } from './settings.ts';
import type { HaReservation, Settings } from './settings.ts';

const TIMEOUT_MS = 5000;

export interface Arm {
  readonly id: string;
  readonly session: string;
  readonly url: string;
  readonly token: string;
  readonly reservations: readonly HaReservation[];
}

export interface ReservationDeps {
  config: () => Settings['homeAssistant'];
  session: () => string;
  fetch?: typeof fetch;
  newId?: () => string;
  timeoutMs?: number;
}

/** A request Home Assistant answered with a refusal (`answered`), or did not answer. */
class HaError extends Error {
  readonly answered: boolean;
  constructor(answered: boolean, message: string) {
    super(message);
    this.answered = answered;
  }
}

function notArmed(why: string): HttpError {
  return new HttpError(409, `Not armed: ${why}. The outputs stay disarmed.`);
}

function brief(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** Why a request got no answer, without its address or headers. */
function unanswered(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `no answer within ${timeoutMs / 1000} s`;
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? `unreachable (${cause.code})` : messageOf(err);
}

const resultOf = (answer: unknown): unknown => (answer as { result?: unknown } | null | undefined)?.result;

export function createReservations({ config, session, fetch: send = (input, init) => globalThis.fetch(input, init),
  newId = randomUUID, timeoutMs = TIMEOUT_MS }: ReservationDeps) {
  const log = logger('reservations');
  let queue: Promise<unknown> = Promise.resolve();
  let generation = 0;
  let current: Arm | null = null;

  // One request at a time, in order: an arm's reserves reach Home Assistant before its answers.
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  async function call(arm: Arm, service: 'reserve' | 'released', data: Record<string, unknown>): Promise<unknown> {
    let res: Response;
    try {
      res = await send(`${arm.url.replace(/\/+$/, '')}/api/services/tyc_lightdesk/${service}?return_response`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${arm.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, session: arm.session, arm: arm.id }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new HaError(false, unanswered(err, timeoutMs));
    }
    const text = await res.text().catch(() => '');
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* an answer that is no JSON is said as text */ }
    if (!res.ok) {
      const message = (body as { message?: unknown } | null)?.message;
      const detail = brief(typeof message === 'string' ? message : text);
      throw new HaError(true, `${detail ? `${detail} ` : ''}(HTTP ${res.status})`);
    }
    return (body as { service_response?: unknown } | null)?.service_response;
  }

  async function ask(arm: Arm, { source, address, darken, keep }: HaReservation): Promise<void> {
    let answer: unknown;
    try {
      answer = await call(arm, 'reserve', { source, address, darken, keep });
    } catch (err) {
      const answered = err instanceof HaError && err.answered;
      throw new Error(`Home Assistant ${answered ? 'refused' : 'did not answer'} the reservation of ${source}: ${messageOf(err)}`, { cause: err });
    }
    if (resultOf(answer) !== 'reserved') {
      throw new Error(`Home Assistant did not reserve the lamps of ${source}: it answered ${brief(JSON.stringify(answer) ?? 'nothing')}`);
    }
  }

  function settle(arm: Arm, armed: boolean): Promise<void> {
    return enqueue(async () => {
      for (const { source } of arm.reservations) {
        try {
          const answer = await call(arm, 'released', { source, armed });
          log.info({ source, arm: arm.id, armed, result: resultOf(answer) }, 'Home Assistant has the answer for the stream');
        } catch (err) {
          log.warn({ source, arm: arm.id, armed }, `the answer for the stream did not reach Home Assistant: ${messageOf(err)}`);
        }
      }
    });
  }

  return {
    /** Asks Home Assistant to reserve each configured reservation for a new arm; null without Home Assistant. */
    async reserve(): Promise<Arm | null> {
      const { url, token, reservations } = config();
      if (!url) return null;
      if (!token) throw notArmed('Home Assistant\'s address is set without its access token (homeAssistant.token)');
      if (!reservations.length) throw notArmed('Home Assistant\'s address is set without a reservation to ask (homeAssistant.reservations)');
      const arm: Arm = { id: newId(), session: session(), url, token, reservations: structuredClone(reservations) };
      const mine = ++generation;
      let why: string | null = null;
      try {
        await enqueue(async () => { for (const reservation of arm.reservations) await ask(arm, reservation); });
        if (mine !== generation) why = 'a Disarm or a newer Arm came while Home Assistant reserved the lamps';
      } catch (err) {
        why = messageOf(err);
      }
      if (why !== null) {
        log.warn({ arm: arm.id }, `not armed: ${why}`);
        void settle(arm, false);
        throw notArmed(why);
      }
      log.info({ arm: arm.id, session: arm.session, sources: arm.reservations.map((r) => r.source) }, 'Home Assistant reserved the lamps');
      return arm;
    },

    /** The outputs armed on this arm: Home Assistant hears that the stream runs. */
    running(arm: Arm): Promise<void> {
      current = arm;
      return settle(arm, true);
    },

    /** An arm that did not arm the outputs: its lamps come back. */
    dropped(arm: Arm): Promise<void> { return settle(arm, false); },

    /** Every disarm: an arm still waiting is dropped, and the armed one's lamps come back. */
    ended(): Promise<void> {
      generation++;
      const arm = current;
      current = null;
      return arm ? settle(arm, false) : queue.then(() => {});
    },
  };
}

export type Reservations = ReturnType<typeof createReservations>;

export const reservations = createReservations({ config: () => settings.group('homeAssistant'), session: () => control.session });
