import https from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { messageOf } from '../errors.ts';

// The bridge's REST side that every holder of an Entertainment session needs: the main thread for pairing,
// discovery and the area watch, and whichever thread streams for starting and releasing its session.

export interface HueBridgeConfig {
  id: string;
  label: string;
  enabled: boolean;
  host: string;
  username: string;
  clientKey: string;
  applicationId: string;
  entertainmentId: string;
}

export type HueState = 'idle' | 'connecting' | 'streaming' | 'failed';

/** Why the lightshow cannot use a bridge: each is one of the bridge's states (hue-state.ts). */
export type HueFault = 'unreachable' | 'key-refused' | 'bridge-error' | 'area-missing' | 'held' | 'identity-unknown'
  | 'duplicate-host' | 'handshake-failed' | 'stream-lost' | 'release-failed';

/** A failure that knows its fault, so no reader has to tell one from the other by the words. */
export class HueError extends Error {
  readonly fault: HueFault;
  constructor(fault: HueFault, message: string, options?: ErrorOptions) {
    super(message, options);
    this.fault = fault;
  }
}

/** The fault of a failure or of what caused it; null when none of them says. */
export function faultOf(err: unknown): HueFault | null {
  for (let at = err; at instanceof Error; at = at.cause) if (at instanceof HueError) return at.fault;
  return null;
}

/** A bridge as a sender is given it; `retry` moves when the area watch saw what the stream was refused for end. */
export type HueStreamConfig = HueBridgeConfig & { retry?: number };

/** An entertainment area another app streams on the bridge; `streamer` is that app's id. */
export interface HueOccupant {
  areaId: string;
  area: string;
  streamer: string | null;
}

interface BridgeRequest {
  method?: string;
  path: string;
  key?: string;
  body?: unknown;
  withHeaders?: boolean;
}

interface ClipList<T> {
  data?: T[];
}

interface ClipChannel {
  channel_id: number;
  position?: unknown;
  members?: { service?: { rid?: string }; index?: number }[];
}

interface ClipEntertainmentConfig {
  id: string;
  metadata?: { name?: string };
  status?: string;
  active_streamer?: { rid?: string };
  channels?: ClipChannel[];
}

const REST_TIMEOUT_MS = 5000;

function bridgeRequest(host: string, options: BridgeRequest & { withHeaders: true }):
  Promise<{ body: unknown; headers: IncomingHttpHeaders }>;
function bridgeRequest(host: string, options: BridgeRequest): Promise<unknown>;
function bridgeRequest(host: string, { method = 'GET', path, key, body, withHeaders = false }: BridgeRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) reject(error); else resolve(value);
    };
    // No complete answer: the bridge is off, elsewhere or cut off.
    const silent = (message: string, cause?: Error) => finish(new HueError('unreachable', message, { cause }));
    // An answer that is an error: 401 and 403 refuse the key, anything else is the bridge's own trouble.
    const refused = (status: number, message: string) => finish(new HueError(status === 401 || status === 403 ? 'key-refused' : 'bridge-error', message));
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host, port: 443, path, method, rejectUnauthorized: false,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...(key ? { 'hue-application-key': key } : {}),
      },
      timeout: REST_TIMEOUT_MS,
    }, (res) => {
      const chunks: Buffer[] = [];
      let ended = false;
      res.on('error', (err: Error) => silent(err.message, err));
      res.on('aborted', () => silent('bridge response was aborted'));
      res.on('close', () => { if (!ended) silent('bridge response closed before completion'); });
      res.on('data', (chunk: Buffer) => { if (!settled) chunks.push(chunk); });
      res.on('end', () => {
        ended = true;
        if (settled) return;
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed;
        const status = res.statusCode ?? 0;
        try { parsed = text ? JSON.parse(text) : null; }
        catch (_) { refused(status, `bridge returned ${status} with a non-JSON body`); return; }
        if (status >= 400) {
          refused(status, describeClipError(parsed) || `bridge returned HTTP ${status}`);
          return;
        }
        finish(null, withHeaders ? { body: parsed, headers: res.headers } : parsed);
      });
    });
    const timeout = () => {
      const error = new HueError('unreachable', `no complete answer from ${host} within ${REST_TIMEOUT_MS}ms`);
      finish(error);
      req.destroy(error);
    };
    req.on('timeout', timeout);
    req.on('error', (err: Error) => silent(err.message, err));
    if (!settled) {
      deadline = setTimeout(timeout, REST_TIMEOUT_MS);
      deadline.unref?.();
    }
    if (payload) req.write(payload);
    req.end();
  });
}

function describeClipError(parsed: unknown): string | null {
  const list = parsed && typeof parsed === 'object' ? (parsed as { errors?: unknown }).errors : null;
  const errors: { description?: string }[] = Array.isArray(list) ? list : [];
  if (errors.length) return errors[0]?.description || 'bridge returned a CLIP error';
  return null;
}

async function setStreaming(host: string, key: string, configId: string, active: boolean): Promise<void> {
  const parsed = await bridgeRequest(host, {
    method: 'PUT',
    path: `/clip/v2/resource/entertainment_configuration/${encodeURIComponent(configId)}`,
    key,
    body: { action: active ? 'start' : 'stop' },
  });
  const error = describeClipError(parsed);
  if (error) throw new HueError('bridge-error', error);
}

// Entertainment ownership is bridge-wide, even when the selected area is inactive.
type Ownership = { kind: 'available' | 'owned' } | { kind: 'occupied'; area: ClipEntertainmentConfig };

const AREAS_PATH = '/clip/v2/resource/entertainment_configuration';

function isForeign(area: ClipEntertainmentConfig, config: Pick<HueBridgeConfig, 'entertainmentId'>, identity: string | null): boolean {
  return area.status === 'active' && (area.id !== config.entertainmentId || area.active_streamer?.rid !== identity);
}

function occupantOf(area: ClipEntertainmentConfig): HueOccupant {
  return { areaId: area.id, area: area.metadata?.name || area.id, streamer: area.active_streamer?.rid || null };
}

function occupiedProblem(label: string, occupant: HueOccupant): string {
  return `Hue bridge "${label}": area "${occupant.area}" is streaming from another app (a Sync Box, the Hue app or another controller). `
    + 'The lightshow cannot stream to this bridge until it stops.';
}

/** Every area of the bridge, as the list answers; an answer that is no list is the bridge's error. */
async function readAreas(host: string, key: string): Promise<ClipList<ClipEntertainmentConfig> & { data: ClipEntertainmentConfig[] }> {
  const parsed = await bridgeRequest(host, { path: AREAS_PATH, key }) as ClipList<ClipEntertainmentConfig> | null;
  const error = describeClipError(parsed);
  if (error) throw new HueError('bridge-error', error);
  if (!Array.isArray(parsed?.data)) throw new HueError('bridge-error', 'invalid area list');
  return parsed as ClipList<ClipEntertainmentConfig> & { data: ClipEntertainmentConfig[] };
}

async function ownership(config: HueBridgeConfig, identity: string): Promise<Ownership> {
  let parsed: ClipList<ClipEntertainmentConfig> & { data: ClipEntertainmentConfig[] };
  try {
    parsed = await readAreas(config.host, config.username);
  } catch (err) {
    throw new Error(`could not verify Entertainment ownership: ${messageOf(err)}`, { cause: err });
  }
  for (const area of parsed.data) {
    if (!area || typeof area.id !== 'string' || !['active', 'inactive'].includes(area.status || '')) {
      throw new HueError('bridge-error', 'could not verify Entertainment ownership: invalid area');
    }
    if (isForeign(area, config, identity)) return { kind: 'occupied', area };
  }
  const selected = parsed.data.find(area => area.id === config.entertainmentId);
  if (!selected) throw new HueError('area-missing', 'could not verify Entertainment ownership: selected area is missing');
  return { kind: selected.status === 'active' ? 'owned' : 'available' };
}

/** Another app streams `area`: the start is refused here, and nothing of that app's is touched. */
const busy = (area: ClipEntertainmentConfig): HueError => new HueError('held',
  `Entertainment area "${area.metadata?.name || area.id}" is already in use. Stop its sync in the Hue app, Sync Box or other controller; Lightshow will retry automatically.`);

function isConfigured(c: Pick<HueBridgeConfig, 'host' | 'username' | 'clientKey' | 'entertainmentId'>): boolean {
  return !!(c.host && c.username && c.clientKey && c.entertainmentId);
}

export type { BridgeRequest, ClipList, ClipChannel, ClipEntertainmentConfig, Ownership };
export {
  REST_TIMEOUT_MS,
  bridgeRequest,
  describeClipError,
  readAreas,
  setStreaming,
  isForeign,
  occupantOf,
  occupiedProblem,
  ownership,
  busy,
  isConfigured,
};
