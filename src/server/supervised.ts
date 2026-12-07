export const EXIT_RESTART = 75;
export const EXIT_CONFIG = 78;

export interface LastExit {
  code: number | null;
  signal: string | null;
  reason: string;
  at: string;
}

export interface Supervision {
  supervised: boolean;
  restarts: number;
  lastExit: LastExit | null;
  recovering: boolean;
}

export function supervision(env: NodeJS.ProcessEnv = process.env): Supervision {
  let lastExit: LastExit | null = null;
  try {
    const parsed = env.LIGHTSHOW_LAST_EXIT ? JSON.parse(env.LIGHTSHOW_LAST_EXIT) : null;
    if (parsed && typeof parsed === 'object' && typeof parsed.reason === 'string') lastExit = parsed;
  } catch (_) { /* not from the supervisor */ }
  return {
    supervised: env.LIGHTSHOW_SUPERVISED === '1',
    restarts: Math.max(0, Number(env.LIGHTSHOW_RESTARTS) || 0),
    lastExit,
    recovering: env.LIGHTSHOW_RECOVER === '1',
  };
}

type Send = (message: unknown, sent?: (err: Error | null) => void) => unknown;

/** The channel to the supervisor, when the server runs under one. */
function supervisorChannel(): Send | undefined {
  if (!process.send) return undefined;
  return (message, sent) => process.send?.(message, undefined, undefined, sent);
}

/** Say something to the supervisor; false when there is none. A message to a supervisor that has just
 *  gone fails after the call has returned. Without a callback Node raises that as an 'error' event on
 *  the process, which no `try` around the call catches and which ends a process that does not handle
 *  it. Given one, the failure is dropped here, and the channel's 'disconnect' ends the server
 *  (listenToSupervisor). */
export function tellSupervisor(message: unknown, send: Send | undefined = supervisorChannel()): boolean {
  if (!send) return false;
  try { send(message, () => {}); } catch (_) { return false; }
  return true;
}

export function startHeartbeat(send: Send | undefined = supervisorChannel(), everyMs = 1000): () => void {
  if (!send) return () => {};
  tellSupervisor({ type: 'ready' }, send);
  const timer = setInterval(() => tellSupervisor({ type: 'heartbeat' }, send), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

export interface SupervisorHandlers {
  stop: (signal: string) => void;
  gone: () => void;
}

interface Channel {
  on(event: 'message', fn: (message: unknown) => void): unknown;
  on(event: 'disconnect', fn: () => void): unknown;
}

export function listenToSupervisor(handlers: SupervisorHandlers,
  channel: Channel | null = process.send ? process as Channel : null): void {
  if (!channel) return;
  channel.on('message', (message) => {
    const m = (message && typeof message === 'object' ? message : {}) as { type?: unknown; signal?: unknown };
    if (m.type === 'stop') handlers.stop(typeof m.signal === 'string' && m.signal ? m.signal : 'SIGTERM');
  });
  channel.on('disconnect', () => handlers.gone());
}
