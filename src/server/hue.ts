import { messageOf } from '../errors.ts';
import {
  REST_TIMEOUT_MS, bridgeRequest, faultOf, readAreas, setStreaming, isForeign, occupantOf, occupiedProblem,
  ownership, isConfigured,
} from './hue-clip.ts';
import type { HueBridgeConfig, HueFault, HueState, HueStreamConfig, HueOccupant, ClipList, ClipChannel, ClipEntertainmentConfig } from './hue-clip.ts';
import { hueBridgeState, hueFaultState } from './hue-state.ts';
import type { HueBridgeState, HueWatch } from './hue-state.ts';
import type { HueLight } from '../types/rig.ts';
import type { HueStreamStatus } from './hue-stream.ts';
import { isArmed, onArmedChange } from './armed.ts';

export type { HueBridgeConfig, HueState, HueOccupant, HueStreamStatus, HueBridgeState };

/** A bridge for whoever asks: `state`, `reason` and `fix` are the one truth (hue-state.ts), `status` and `error` the stream's own. */
export interface HueStatus extends HueBridgeState {
  id: string;
  label: string;
  status: HueState;
  enabled: boolean;
  configured: boolean;
  host: string;
  entertainmentId: string;
  error: string | null;
  occupiedBy: HueOccupant | null;
}

/** What /api/state carries per enabled, set-up bridge, for the header and Home Assistant; `problem` is set while held. */
export interface HueLiveStatus extends HueBridgeState {
  id: string;
  label: string;
  status: HueState;
  occupiedBy: HueOccupant | null;
  problem: string | null;
}

export type LampKind = 'color' | 'ambiance' | 'white';
/** Which end of a gradient light shows segment 1, as set in the Hue app: `content_configuration.order`. */
export type HueContentOrder = 'forward' | 'reversed';
export interface HueChannelMember {
  deviceId: string | null;
  serviceId: string;
  /** The lamp's name in the Hue app; empty when the bridge did not say. */
  name: string;
  segmentIndex: number | null;
  segmentLength: number | null;
  segmentCount: number | null;
  /** Null when the light carries no settled order. */
  contentOrder: HueContentOrder | null;
}

export interface AreaChannel {
  id: number;
  name: string;
  position: unknown;
  devices: string[];
  product: string;
  archetype: string;
  kind: LampKind | null;
  members?: HueChannelMember[];
}

export interface EntertainmentArea {
  id: string;
  name: string;
  status: string;
  channels: AreaChannel[];
  lamps: AreaLamp[];
}

export type PairResult =
  | { ok: true; username: string; clientKey: string; applicationId: string }
  | { ok: false; error: string; pressLink: boolean };

interface ClipDevice {
  id: string;
  metadata?: { name?: string; archetype?: unknown };
  product_data?: { product_name?: string };
}

interface ClipService {
  id: string;
  owner?: { rid?: string };
  renderer_reference?: { rid?: string; rtype?: string };
  segments?: { segments?: { length: number }[] };
}

interface ClipLight {
  id: string;
  owner?: { rid?: string };

  color?: { gamut_type?: unknown } | null;

  color_temperature?: { mirek_schema?: { mirek_minimum?: unknown; mirek_maximum?: unknown } } | null;

  metadata?: { fixed_mired?: unknown; archetype?: unknown };

  content_configuration?: { order?: { order?: unknown; status?: unknown } };
}

type PairReply = {
  success?: { username?: string; clientkey?: string };
  error?: { type?: number; description?: string };
}[];

interface Lamp {
  name: string;
  product: string;
  archetype: string | null;
  device: string;
  kind: LampKind | null;
  capabilities: LampCapabilities | null;
  contentOrder: HueContentOrder | null;
  segmentLengths?: number[];
}

const DISCOVERY_URL = 'https://discovery.meethue.com/';

const DEVICE_TYPE = 'tycstation-lightshow';
const DEVICE_NAME_MAX = 19;

function deviceType(label: string): string {
  const first = String(label || '').split('.')[0];
  const plain = first.replace(/[^A-Za-z0-9 _-]+/g, '').trim().slice(0, DEVICE_NAME_MAX).trim();
  const address = /^[0-9a-f-]+$/i.test(first) && /\d/.test(first);
  return `${DEVICE_TYPE}#${plain && !address ? plain : 'lightshow'}`;
}

async function discoverBridges(): Promise<{ bridges: { id: string; host: string }[]; error: string | null }> {
  try {
    const res = await fetch(DISCOVERY_URL, { signal: AbortSignal.timeout(REST_TIMEOUT_MS) });
    if (!res.ok) return { bridges: [], error: `discovery service returned HTTP ${res.status}` };
    const list: unknown = await res.json();
    if (!Array.isArray(list)) return { bridges: [], error: 'discovery service returned an unexpected body' };
    return {
      bridges: list
        .filter((b): b is { id?: string; internalipaddress: string } => b && b.internalipaddress)
        .map((b) => ({ id: b.id || '', host: b.internalipaddress })),
      error: null,
    };
  } catch (err) {
    return { bridges: [], error: messageOf(err) };
  }
}

// Request a client key during pairing because DTLS cannot start with the application key alone.
async function pair(host: string, { label = 'lightshow' } = {}): Promise<PairResult> {
  let parsed: unknown;
  try {
    parsed = await bridgeRequest(host, {
      method: 'POST',
      path: '/api',
      body: { devicetype: deviceType(label), generateclientkey: true },
    });
  } catch (err) {
    return { ok: false, error: messageOf(err), pressLink: false };
  }

  const first = Array.isArray(parsed) ? (parsed as PairReply)[0] : null;
  if (first && first.success && first.success.username) {
    const clientKey = first.success.clientkey || '';
    if (!clientKey) {
      return {
        ok: false,
        pressLink: false,
        error: 'The bridge paired but issued no client key, so the entertainment stream '
          + 'cannot be encrypted. This bridge is too old for the Entertainment API.',
      };
    }
    const applicationId = await fetchApplicationId(host, first.success.username);
    return { ok: true, username: first.success.username, clientKey, applicationId: applicationId || '' };
  }

  const error = first && first.error ? first.error : null;
  if (error && error.type === 101) {
    return {
      ok: false,
      pressLink: true,
      error: 'Press the round button on the bridge, then try again within 30 seconds.',
    };
  }
  return {
    ok: false,
    pressLink: false,
    error: (error && error.description) || 'The bridge refused the pairing request.',
  };
}

async function fetchApplicationId(host: string, key: string): Promise<string | null> {
  try {
    const { headers } = await bridgeRequest(host, { path: '/auth/v1', key, withHeaders: true });
    const id = headers['hue-application-id'];
    return (Array.isArray(id) ? id[0] : id) || null;
  } catch (_) {
    return null;
  }
}

async function fetchLampNames(host: string, key: string): Promise<Map<string, Lamp>> {
  const names = new Map<string, Lamp>();
  try {
    const [services, devices, lights] = await Promise.all([
      bridgeRequest(host, { path: '/clip/v2/resource/entertainment', key }) as Promise<ClipList<ClipService> | null>,
      bridgeRequest(host, { path: '/clip/v2/resource/device', key }) as Promise<ClipList<ClipDevice> | null>,
      bridgeRequest(host, { path: '/clip/v2/resource/light', key }) as Promise<ClipList<ClipLight> | null>,
    ]);

    const deviceById = new Map<string, Omit<Lamp, 'kind' | 'capabilities' | 'contentOrder'>>();
    for (const device of (devices && devices.data) || []) {
      deviceById.set(device.id, {
        name: (device.metadata && device.metadata.name) || '',
        product: (device.product_data && device.product_data.product_name) || '',
        archetype: archetypeOf(device.metadata?.archetype),
        device: device.id,
      });
    }
    const lightById = new Map<string, ClipLight>();
    const lightByDevice = new Map<string, ClipLight>();
    for (const light of (lights && lights.data) || []) {
      lightById.set(light.id, light);
      const owner = light.owner && light.owner.rid;
      if (owner && !lightByDevice.has(owner)) lightByDevice.set(owner, light);
    }

    for (const service of (services && services.data) || []) {
      const owner = service.owner && service.owner.rid;
      const device = owner ? deviceById.get(owner) : null;
      if (!device || !device.name) continue;
      const ref = service.renderer_reference && service.renderer_reference.rid;
      const light = (ref && lightById.get(ref)) || (owner && lightByDevice.get(owner)) || null;
      // CLIP v2 deprecates a light's archetype for its device's, so the light's only fills a gap.
      names.set(service.id, { ...device, archetype: device.archetype ?? archetypeOf(light?.metadata?.archetype),
        kind: light ? kindOf(light) : null, capabilities: light ? capabilitiesOf(light) : null,
        contentOrder: light ? contentOrderOf(light) : null,
        segmentLengths: service.segments?.segments?.map((segment) => segment.length) });
    }
  } catch (_) {
    return new Map();
  }
  return names;
}

// The fitting chosen in the Hue app; the bridge's catch-all value says nothing.
function archetypeOf(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value) && value !== 'unknown_archetype' ? value : null;
}

// An order the bridge is still writing to the light is not yet the one it shows.
function contentOrderOf(light: Pick<ClipLight, 'content_configuration'>): HueContentOrder | null {
  const order = light.content_configuration?.order;
  if (!order || order.status !== 'set') return null;
  return order.order === 'forward' || order.order === 'reversed' ? order.order : null;
}

function kindOf(light: Pick<ClipLight, 'color' | 'color_temperature'>): LampKind {
  if (light.color && typeof light.color === 'object') return 'color';
  if (light.color_temperature && typeof light.color_temperature === 'object') return 'ambiance';
  return 'white';
}

const KIND_RANK: Record<LampKind, number> = { white: 0, ambiance: 1, color: 2 };

function kindOfChannel(channel: ClipChannel, lamps: Map<string, Lamp>): LampKind | null {
  let best: LampKind | null = null;
  for (const member of channel.members || []) {
    const kind = lamps.get((member.service && member.service.rid) || '')?.kind;
    if (kind && (best === null || KIND_RANK[kind] > KIND_RANK[best])) best = kind;
  }
  return best;
}

function channelMembers(channel: ClipChannel, lamps: Map<string, Lamp>): HueChannelMember[] {
  return (channel.members || []).map((member) => {
    const serviceId = member.service?.rid || '';
    const lamp = lamps.get(serviceId);
    const index = Number.isInteger(member.index) && member.index! >= 0 ? member.index! : null;
    const length = index === null ? undefined : lamp?.segmentLengths?.[index];
    return { serviceId, deviceId: lamp?.device || null, name: lamp?.name || '', segmentIndex: index,
      segmentLength: typeof length === 'number' && Number.isFinite(length) && length > 0 ? length : null,
      segmentCount: lamp?.segmentLengths?.length || null, contentOrder: lamp?.contentOrder ?? null };
  });
}

// Number channels from repeated devices so gradient-strip bindings remain distinguishable.
function nameChannel(channel: ClipChannel, names: Map<string, Lamp>, segmentCounts: Map<string, number>,
  seen: Map<string, number>): string {
  const labels: string[] = [];
  for (const member of channel.members || []) {
    const rid = member.service && member.service.rid;
    const lamp = rid ? names.get(rid) : null;
    if (!rid || !lamp) continue;
    if ((segmentCounts.get(rid) || 0) > 1) {
      const index = (seen.get(rid) || 0) + 1;
      seen.set(rid, index);
      labels.push(`${lamp.name} ${index}`);
    } else {
      labels.push(lamp.name);
    }
  }
  return [...new Set(labels)].join(' + ');
}

// Read areas from Hue because their channel geometry is configured in the Hue app.
async function listEntertainmentConfigs(host: string, key: string): Promise<EntertainmentArea[]> {
  const parsed = await bridgeRequest(host, {
    path: '/clip/v2/resource/entertainment_configuration',
    key,
  }) as ClipList<ClipEntertainmentConfig> | null;
  const data = parsed && Array.isArray(parsed.data) ? parsed.data : [];
  const names = await fetchLampNames(host, key);
  return data.map((cfg) => areaOf(cfg, names));
}

// An area as the bridge lists it. Without `names` it still says which channel lights which lamp and segment.
function areaOf(cfg: ClipEntertainmentConfig, names: Map<string, Lamp>): EntertainmentArea {
  const segmentCounts = new Map<string, number>();
  for (const ch of cfg.channels || []) {
    for (const member of ch.members || []) {
      const rid = member.service && member.service.rid;
      if (rid) segmentCounts.set(rid, (segmentCounts.get(rid) || 0) + 1);
    }
  }
  const seen = new Map<string, number>();

  return {
    id: cfg.id,
    name: (cfg.metadata && cfg.metadata.name) || cfg.id,
    status: cfg.status || 'inactive',
    channels: (cfg.channels || []).map((ch) => {
      const lamps = (ch.members || []).map((m) => names.get((m.service && m.service.rid) || '')).filter((l): l is Lamp => !!l);
      return {
        id: ch.channel_id,
        name: nameChannel(ch, names, segmentCounts, seen),
        position: ch.position || null,
        devices: [...new Set(lamps.map((l) => l.device))],
        product: [...new Set(lamps.map((l) => l.product).filter(Boolean))].join(' + '),
        archetype: [...new Set(lamps.map((l) => l.archetype).filter(Boolean))].join(' + '),
        kind: kindOfChannel(ch, names),
        members: channelMembers(ch, names),
      };
    }),
    lamps: lampsOf(cfg.channels || [], names),
  };
}

async function identifyDevices(host: string, key: string, devices: readonly string[]): Promise<number> {
  let sent = 0;
  for (const id of devices) {
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) continue;
    await bridgeRequest(host, {
      method: 'PUT',
      path: `/clip/v2/resource/device/${encodeURIComponent(id)}`,
      key,
      body: { identify: { action: 'identify' } },
    });
    sent++;
  }
  return sent;
}

const IDLE: HueState = 'idle';
const FAILED: HueState = 'failed';

const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 60000;
// A Sync Box or the Hue app can take an area at any time, armed or not: read every area this often.
const AREA_WATCH_MS = 10_000;

const UNVERIFIED = 'could not verify the application identity; pair this bridge again';

export interface ApplicationIdentity {
  source: Pick<HueBridgeConfig, 'id' | 'host' | 'username' | 'applicationId'>;
  applicationId: string;
}
export type ApplicationIdSink = (identity: ApplicationIdentity) => void;

/**
 * A bridge's selected area as read now; `unread` until it is read again after an arm, a session that ended or a
 * change of the bridge, or while it is gone; `forgotten` once the bridge left the settings. An area comes first
 * without its lamps' names (`named` false), as soon as its grouping is known, and again with them.
 */
export interface HueAreaReport {
  bridge: string;
  label: string;
  area: EntertainmentArea | 'unread' | 'forgotten';
  named: boolean;
}
export type AreaSink = (report: HueAreaReport) => void;

// The channels as numbers and members only: what tells one grouping of an area from another.
function groupingKey(channels: readonly { id: number; members: readonly { serviceId: string; segmentIndex: number | null }[] }[]): string {
  return JSON.stringify(channels.map((ch) => [ch.id, ch.members.map((m) => [m.serviceId, m.segmentIndex])]));
}

function clipGrouping(channels: readonly ClipChannel[] | undefined): string {
  return groupingKey((channels || []).map((ch) => ({ id: ch.channel_id, members: channelMembers(ch, new Map()) })));
}

const live = (status: HueState): boolean => status === 'connecting' || status === 'streaming';

// A bridge as the main thread knows it: its settings, its application identity, its area watch, and the
// stream status the thread that streams to it last reported.
class HueSession {
  readonly id: string;
  private config: HueBridgeConfig;
  private resolvedApplicationId: string | null = null;
  private resolving = false;
  private identityError: string | null = null;
  private identityRetryAt = 0;
  private identityDelay = RETRY_BASE_MS;
  private stream: { status: HueState; error: string | null; fault: HueFault | null } = { status: IDLE, error: null, fault: null };
  private readonly sink: () => ApplicationIdSink | null;
  private occupant: HueOccupant | null = null;
  private occupantAt = 0;
  private reading: Promise<void> | null = null;
  // What the last read of the area list found, armed or not, and whether it showed the stream's failure to be over.
  private watch: HueWatch = { read: 'pending' };
  private refuted = false;
  private retry = 0;
  private watchFailures = 0;
  private watchNextAt = 0;
  private readonly areaSink: () => AreaSink | null;
  // The selected area as last read, with its lamps' names once those were read, and whether it was handed on
  // since the last arm, ended session or change of the bridge. Armed, the lamps wait for that: a read that
  // fails is the bridge's failure and is retried.
  private area: { grouping: string; value: EntertainmentArea; named: boolean } | null = null;
  private fresh = false;
  private again = false;
  private namesError: string | null = null;
  private areaEpoch = 0;
  private armed = false;
  private areaError: string | null = null;
  private areaRetryAt = 0;
  private areaDelay = RETRY_BASE_MS;

  constructor(config: HueBridgeConfig, sink: () => ApplicationIdSink | null = () => null, areaSink: () => AreaSink | null = () => null) {
    this.id = config.id;
    this.config = { ...config };
    this.sink = sink;
    this.areaSink = areaSink;
  }

  private get name(): string { return this.config.label || this.id; }

  getConfig(): HueBridgeConfig { return { ...this.config }; }

  isConfigured(): boolean { return isConfigured(this.config); }

  private state(): { status: HueState; error: string | null } {
    if (this.identityError && this.stream.status === IDLE) return { status: FAILED, error: this.identityError };
    if (this.areaError && this.stream.status === IDLE) return { status: FAILED, error: this.areaError };
    return this.stream;
  }

  /** The one state every reader shows. */
  private bridgeState(): HueBridgeState {
    return hueBridgeState({
      label: this.name, enabled: !!this.config.enabled, configured: this.isConfigured(), armed: this.armed,
      watch: this.watch, occupant: this.occupant, unverified: !!this.identityError, stream: this.stream,
      refuted: this.refuted, unresolved: darkLamps(this.id),
    });
  }

  getStatus(): HueStatus {
    const { status, error } = this.state();
    return {
      id: this.id,
      label: this.config.label,
      status,
      enabled: !!this.config.enabled,
      configured: this.isConfigured(),
      host: this.config.host,
      entertainmentId: this.config.entertainmentId,
      error,
      occupiedBy: this.occupant ? { ...this.occupant } : null,
      ...this.bridgeState(),
    };
  }

  liveStatus(): HueLiveStatus {
    return {
      id: this.id,
      label: this.config.label,
      status: this.state().status,
      occupiedBy: this.occupant ? { ...this.occupant } : null,
      problem: this.occupant ? occupiedProblem(this.name, this.occupant) : null,
      ...this.bridgeState(),
    };
  }

  private noteOccupant(next: HueOccupant | null, at = Date.now()): void {
    const was = this.occupant;
    this.occupant = next;
    this.occupantAt = at;
    if (next && (was?.areaId !== next.areaId || was?.streamer !== next.streamer)) {
      console.warn(`[hue] ${occupiedProblem(this.name, next)} (app ${next.streamer || 'unknown'})`);
    } else if (!next && was) {
      console.log(`[hue] ${this.name}: area "${was.area}" is no longer streamed by another app`);
    }
  }

  // Read-only: reports another app's stream and never stops it. The selected area goes to the area sink when it
  // was not handed on since the last arm, ended session or change of the bridge, and whenever its grouping differs.
  checkArea(force = false): Promise<void> {
    if (!this.config.enabled || !this.isConfigured()) {
      this.occupant = null;
      return Promise.resolve();
    }
    if (this.reading) {
      // The read under way may have left before what asks for this one: it is read again right after.
      if (force) this.again = true;
      return this.reading;
    }
    if (!force && Date.now() < this.watchNextAt) return Promise.resolve();
    const reading = this.readArea().finally(() => {
      this.reading = null;
      if (this.again) {
        this.again = false;
        void this.checkArea(true);
      }
    });
    this.reading = reading;
    return reading;
  }

  /** The read under way, or one now whatever the back-off says: the pre-show check asks before it answers. */
  read(): Promise<void> { return this.reading ?? this.checkArea(true); }

  // Never throws. What it finds is the bridge's state for every reader, armed or not.
  private async readArea(): Promise<void> {
    const config = { ...this.config };
    const epoch = this.areaEpoch;
    const identity = config.applicationId || this.resolvedApplicationId;
    const same = () => this.config.host === config.host && this.config.username === config.username
      && this.config.entertainmentId === config.entertainmentId && !!this.config.enabled;
    const current = () => same() && epoch === this.areaEpoch;
    try {
      const parsed = await readAreas(config.host, config.username);
      this.watchFailures = 0;
      this.watchNextAt = 0;
      const area = parsed.data.find((a) => a && typeof a.id === 'string' && isForeign(a, config, identity));
      const selected = parsed.data.find((a) => a && a.id === config.entertainmentId);
      if (same()) {
        this.noteOccupant(area ? occupantOf(area) : null);
        this.noteWatch(selected ? { read: 'ok', own: selected.status === 'active' && selected.active_streamer?.rid === identity }
          : { read: 'area-missing' });
        this.refute();
      }
      if (current()) await this.followSelected(config, selected || null, current);
    } catch (err) {
      this.watchFailures++;
      this.watchNextAt = Date.now() + Math.min(RETRY_MAX_MS, AREA_WATCH_MS * 2 ** this.watchFailures);
      // An unreadable bridge is not a held one; the stream reports its own failure.
      if (same()) {
        this.noteOccupant(null);
        this.noteWatch({ read: 'failed', fault: faultOf(err) ?? 'bridge-error', error: messageOf(err) });
      }
      if (current()) this.areaFailed(`could not read the entertainment area: ${messageOf(err)}`);
    }
  }

  // Logged once when a read starts to fail and once when it is fine again. Armed with the area not handed on,
  // areaFailed says the failure, so it is not said twice.
  private noteWatch(next: HueWatch): void {
    const was = this.watch;
    this.watch = next;
    const kind = (watch: HueWatch) => (watch.read === 'failed' ? watch.fault : watch.read);
    if (kind(was) === kind(next)) return;
    if (next.read === 'failed' || next.read === 'area-missing') {
      const said = next.read === 'failed' ? hueFaultState(this.name, next.fault, next.error) : hueFaultState(this.name, 'area-missing');
      if (this.fresh || !this.armed) console.warn(`[hue] ${said.reason}`);
    } else if (was.read === 'failed') console.log(`[hue] ${this.name}: the bridge answers again`);
    else if (was.read === 'area-missing') console.log(`[hue] ${this.name}: the bridge has the picked entertainment area again`);
  }

  // A stream refused for another app's hold, or left with a release it could not make, waits on its retry timer
  // (2 s to 60 s). When this read shows the hold or the session gone, that failure is over: it is no longer said,
  // and armed the sender tries again at its next frame.
  private refute(): void {
    if (this.stream.status !== FAILED || this.refuted || this.watch.read !== 'ok') return;
    const over = this.stream.fault === 'held' ? !this.occupant : this.stream.fault === 'release-failed' && !this.watch.own;
    if (!over) return;
    this.refuted = true;
    if (this.armed) this.retry++;
  }

  // Never throws: the list was read, so a failure here says nothing about who holds the bridge.
  private async followSelected(config: HueBridgeConfig, selected: ClipEntertainmentConfig | null, current: () => boolean): Promise<void> {
    if (!this.areaSink()) return;
    const gone = `the bridge has no entertainment area ${config.entertainmentId}; pick one again`;
    if (!selected) { this.lose(gone); return; }
    const grouping = clipGrouping(selected.channels);
    if (this.area?.grouping !== grouping) {
      // Grouped otherwise: the list answer says which number lights what, so the lamps follow it at once and a
      // running stream goes on. The lamps' names, for the log and the patch, are read next.
      this.area = { grouping, value: areaOf(selected, new Map()), named: false };
      this.handOn();
    } else if (!this.fresh) this.handOn();
    if (this.area.named) return;
    let value: EntertainmentArea | undefined;
    try {
      value = (await listEntertainmentConfigs(config.host, config.username)).find((a) => a.id === config.entertainmentId);
    } catch (err) {
      if (current()) this.namesFailed(messageOf(err));
      return;
    }
    if (!current()) return;
    if (!value) { this.lose(gone); return; }
    this.namesError = null;
    this.area = { grouping: groupingKey(value.channels.map((ch) => ({ id: ch.id, members: ch.members || [] }))), value, named: true };
    this.handOn();
  }

  // The area is gone: what was read before lights other lamps now, so its lamps stop.
  private lose(message: string): void {
    this.area = null;
    if (this.fresh) {
      this.fresh = false;
      this.handArea('unread');
    }
    this.areaFailed(message);
  }

  // The lamps stream by the grouping already handed on; the patch and the log wait for the names (next watch read).
  private namesFailed(message: string): void {
    const line = `could not read the lamps of the entertainment area: ${message}; its lamps stream, the patch is updated once they are read`;
    if (this.namesError !== line) console.warn(`[hue] ${this.name}: ${line}`);
    this.namesError = line;
  }

  private handOn(): void {
    this.fresh = true;
    this.areaError = null;
    this.areaRetryAt = 0;
    this.areaDelay = RETRY_BASE_MS;
    if (this.area) this.handArea(this.area.value, this.area.named);
  }

  private areaFailed(message: string): void {
    if (this.fresh || !this.armed) return;
    if (this.areaError !== message) console.warn(`[hue] ${this.name}: ${message}`);
    this.areaError = message;
    this.areaRetryAt = Date.now() + this.areaDelay;
    this.areaDelay = Math.min(RETRY_MAX_MS, this.areaDelay * 2);
  }

  private handArea(area: HueAreaReport['area'], named = true): void {
    const sink = this.areaSink();
    if (!sink) return;
    try { sink({ bridge: this.id, label: this.name, area, named }); }
    catch (err) { console.warn(`[hue] ${this.name}: ${messageOf(err)}`); }
  }

  /** The lamps wait until the area is read again, which starts now. */
  private unread(): void {
    this.areaEpoch++;
    this.fresh = false;
    this.areaError = null;
    this.areaRetryAt = 0;
    this.areaDelay = RETRY_BASE_MS;
    this.handArea('unread');
    if (this.areaSink()) void this.checkArea(true);
  }

  /** Arming opens a session: its lamps stream only once the area was read since. */
  noteArmed(armed: boolean): void {
    if (armed === this.armed) return;
    this.armed = armed;
    if (armed) this.unread();
    else this.areaError = null;
  }

  /** Armed with the area not handed on yet: read it, backing off from 2 s to 60 s while that fails. */
  awaitArea(): void {
    if (!this.armed || this.fresh || this.reading || !this.config.enabled || !this.isConfigured()) return;
    if (Date.now() < this.areaRetryAt || !this.areaSink()) return;
    void this.checkArea(true);
  }

  /** The bridge left the settings: its area is unknown from now. */
  forgetArea(): void {
    this.areaEpoch++;
    this.area = null;
    this.fresh = false;
    this.handArea('forgotten');
  }

  configure(next: Partial<HueBridgeConfig> | null | undefined): HueBridgeConfig {
    const previous = this.config;
    this.config = { ...this.config, ...next, id: this.id };

    const moved = (['host', 'username', 'clientKey', 'applicationId', 'entertainmentId'] as const)
      .some((k) => previous[k] !== this.config[k]);

    if (previous.host !== this.config.host || previous.username !== this.config.username) {
      this.resolvedApplicationId = null;
    }
    if (moved) this.forgetIdentityFailure();
    if (moved || !this.config.enabled) {
      this.occupant = null;
      this.occupantAt = Date.now();
      this.watchFailures = 0;
      this.watchNextAt = 0;
    }
    if (moved || previous.enabled !== this.config.enabled) {
      this.area = null;
      this.watch = { read: 'pending' };
      this.refuted = false;
      this.unread();
    }
    return { ...this.config };
  }

  /** What a sender streams with, once the bridge is on, set up and its application identity is known. */
  streamConfig(): HueStreamConfig | null {
    const identity = this.config.applicationId || this.resolvedApplicationId;
    if (!this.config.enabled || !this.isConfigured() || !identity) return null;
    return { ...this.config, applicationId: identity, retry: this.retry };
  }

  // DTLS needs the application id; one paired before it was stored is looked up here, never by a sender.
  async resolveIdentity(): Promise<void> {
    if (this.resolving || Date.now() < this.identityRetryAt || this.streamConfig() || !this.config.enabled || !this.isConfigured()) return;
    this.resolving = true;
    const config = { ...this.config };
    const same = () => this.config.host === config.host && this.config.username === config.username
      && this.config.applicationId === config.applicationId;
    try {
      const identity = await fetchApplicationId(config.host, config.username);
      if (!same()) return;
      if (!identity) {
        this.identityError = UNVERIFIED;
        console.warn(`[hue] ${this.name}: ${UNVERIFIED}`);
        this.identityRetryAt = Date.now() + this.identityDelay;
        this.identityDelay = Math.min(RETRY_MAX_MS, this.identityDelay * 2);
        return;
      }
      this.resolvedApplicationId = identity;
      this.forgetIdentityFailure();
      const sink = this.sink();
      if (sink) {
        try { sink({ source: { id: this.id, host: config.host, username: config.username, applicationId: config.applicationId }, applicationId: identity }); }
        catch (_) { /* persistence does not own the attempt */ }
      }
    } finally {
      this.resolving = false;
    }
  }

  // Disarmed, as a stopped stream does, a failed lookup is no longer reported and the next arm retries at once.
  forgetIdentityFailure(): void {
    this.identityError = null;
    this.identityRetryAt = 0;
    this.identityDelay = RETRY_BASE_MS;
  }

  /** The streaming thread's report: its status stands; its occupant only if it saw it after the area watch did. */
  applyStream(report: HueStreamStatus): void {
    const was = this.stream.status;
    const ended = live(was) && (!live(report.status) || (was === 'streaming' && report.status === 'connecting'));
    const fault = report.fault ?? null;
    // The sender reports every bridge whenever one of them changes: only a report that differs is news of this one.
    if (was !== report.status || this.stream.error !== report.error || this.stream.fault !== fault) this.refuted = false;
    this.stream = { status: report.status, error: report.error, fault };
    if (ended) this.sessionEnded();
    if (report.at > this.occupantAt) this.noteOccupant(report.occupiedBy, report.at);
  }

  // The bridge may number an area's channels again between two sessions, and closes a stream when its area
  // changes: a session that ended leaves the lamps waiting for a read, so the next one opens on what is read then.
  private sessionEnded(): void {
    if (this.armed && this.fresh) this.unread();
  }

  resetStream(): void {
    const ended = live(this.stream.status);
    this.stream = { status: IDLE, error: null, fault: null };
    this.refuted = false;
    if (ended) this.sessionEnded();
  }
}

const sessions = new Map<string, HueSession>();

let onApplicationId: ApplicationIdSink | null = null;
function setApplicationIdSink(fn: ApplicationIdSink | null): void { onApplicationId = fn; }

let onArea: AreaSink | null = null;
function setAreaSink(fn: AreaSink | null): void { onArea = fn; }

/** Which of a bridge's lamps in the patch its area resolves to no channel, by label: the patch's side says (hue-sections.ts). */
export type DarkLampSource = (bridge: string) => readonly string[];
let darkLamps: DarkLampSource = () => [];
function setDarkLampSource(fn: DarkLampSource | null): void { darkLamps = fn || (() => []); }

// Every arm passes each bridge's area through a fresh read before its lamps stream.
onArmedChange(() => { for (const session of sessions.values()) session.noteArmed(isArmed()); });

function configureBridges(list: readonly HueBridgeConfig[]): void {
  const keep = new Set(list.map((b) => b.id));
  for (const [id, session] of sessions) {
    if (keep.has(id)) continue;
    session.forgetArea();
    sessions.delete(id);
  }
  for (const bridge of list) {
    const session = sessions.get(bridge.id);
    if (session) session.configure(bridge);
    else {
      const created = new HueSession(bridge, () => onApplicationId, () => onArea);
      sessions.set(bridge.id, created);
      created.noteArmed(isArmed());
      // Paired or switched on between two rounds of the watch: read now, not up to 10 s later.
      if (areaWatch) void created.checkArea();
    }
  }
}

function getSession(id: string): HueSession | null { return sessions.get(id) || null; }

function listSessions(): HueSession[] { return [...sessions.values()]; }

function getConfigs(): HueBridgeConfig[] { return listSessions().map((s) => s.getConfig()); }

function getStatusAll(): HueStatus[] { return listSessions().map((s) => s.getStatus()); }

function liveStatusAll(): HueLiveStatus[] {
  return listSessions().filter((s) => s.getConfig().enabled && s.isConfigured()).map((s) => s.liveStatus());
}

/** A bridge's status after a fresh read of it. */
async function readBridge(id: string): Promise<HueStatus | null> {
  const session = sessions.get(id);
  if (!session) return null;
  await session.read();
  return session.getStatus();
}

/**
 * The bridges a sender may stream to. With `resolve` (armed), an enabled, set-up bridge whose application id is
 * not known yet is looked up, with backoff, and joins once it is; disarmed, a failed lookup is forgotten.
 * Armed, a bridge whose area was not read since the arm is read, with backoff as well.
 */
function streamConfigs({ resolve = false }: { resolve?: boolean } = {}): HueStreamConfig[] {
  const out: HueStreamConfig[] = [];
  for (const session of sessions.values()) {
    if (resolve) session.awaitArea();
    const config = session.streamConfig();
    if (config) out.push(config);
    else if (resolve) void session.resolveIdentity();
    else session.forgetIdentityFailure();
  }
  return out;
}

function applyStreamStatus(reports: readonly HueStreamStatus[]): void {
  for (const report of reports) sessions.get(report.id)?.applyStream(report);
}

/** The thread that streamed is gone: nothing streams until a sender reports again. */
function resetStreamStatus(): void {
  for (const session of sessions.values()) session.resetStream();
}

/**
 * Bridges issued to an engine thread: what it may have left streaming if it dies. The main thread releases
 * them by CLIP alone (ownership, then stop for a session that is still this application's) before any sender
 * may connect again; a bridge released, or confirmed closed by its thread, leaves the ledger.
 */
class HueLedger {
  private readonly entries = new Map<string, HueBridgeConfig>();

  get size(): number { return this.entries.size; }

  issue(bridges: readonly HueBridgeConfig[]): void {
    for (const bridge of bridges) {
      const key = [bridge.host, bridge.username, bridge.entertainmentId, bridge.applicationId].join('\n');
      if (!this.entries.has(key)) this.entries.set(key, { ...bridge });
    }
  }

  outstanding(): HueBridgeConfig[] { return [...this.entries.values()].map((b) => ({ ...b })); }

  clear(): void { this.entries.clear(); }

  async release(): Promise<boolean> {
    const results = await Promise.allSettled([...this.entries].map(async ([key, config]) => {
      try {
        const holder = await ownership(config, config.applicationId);
        if (holder.kind === 'owned') await setStreaming(config.host, config.username, config.entertainmentId, false);
        this.entries.delete(key);
      } catch (err) {
        console.warn(`[hue] ${config.label || config.id}: could not release the session a lost engine thread held: ${messageOf(err)}`);
        throw err;
      }
    }));
    return results.every((result) => result.status === 'fulfilled');
  }
}

let areaWatch: ReturnType<typeof setInterval> | null = null;

async function checkAreas(): Promise<void> {
  await Promise.all(listSessions().map((s) => s.checkArea()));
}

function startAreaWatch(intervalMs = AREA_WATCH_MS): void {
  if (areaWatch) return;
  void checkAreas();
  areaWatch = setInterval(() => { void checkAreas(); }, intervalMs);
  areaWatch.unref?.();
}

function stopAreaWatch(): void {
  if (areaWatch) clearInterval(areaWatch);
  areaWatch = null;
}

function anyEnabled(): boolean { return listSessions().some((s) => s.getConfig().enabled); }

function _reset(): void {
  stopAreaWatch();
  for (const session of sessions.values()) session.forgetArea();
  sessions.clear();
  onApplicationId = null;
}

export {
  DISCOVERY_URL,
  discoverBridges,
  identifyDevices,
  deviceType,
  pair,
  fetchApplicationId,
  setApplicationIdSink,
  setAreaSink,
  setDarkLampSource,
  listEntertainmentConfigs,
  fetchLampNames,
  nameChannel,
  archetypeOf,
  kindOf,
  contentOrderOf,
  kindOfChannel,
  capabilitiesOf,
  lampsOf,
  channelMembers,
  setStreaming,
  isConfigured,
  HueSession,
  HueLedger,
  configureBridges,
  getSession,
  listSessions,
  getConfigs,
  getStatusAll,
  liveStatusAll,
  readBridge,
  streamConfigs,
  applyStreamStatus,
  resetStreamStatus,
  checkAreas,
  startAreaWatch,
  anyEnabled,
  _reset,
};

export type HueGamut = 'A' | 'B' | 'C' | 'other';

export interface LampCapabilities {

  gamut: HueGamut | null;

  whites: { warm: number; cool: number } | null;

  fixedWhite: number | null;
}

export interface AreaLight extends HueLight {
  contentOrder: HueContentOrder | null;
}

export interface AreaLamp {

  id: string;
  name: string;

  product: string;
  archetype?: string | null;
  /** Every light the lamp drives, lead first; a channel combining several lights is still one lamp. */
  lights?: AreaLight[];

  devices: string[];

  channels: number[];

  kind: LampKind | null;
  capabilities: LampCapabilities | null;
}

const GAMUTS: readonly HueGamut[] = ['A', 'B', 'C', 'other'];

function kelvinOf(mirek: unknown): number | null {
  const m = Number(mirek);
  if (!Number.isFinite(m) || m < 50 || m > 1000) return null;
  return Math.round(1e6 / m);
}

function capabilitiesOf(light: Pick<ClipLight, 'color' | 'color_temperature' | 'metadata'>): LampCapabilities {
  const color = light.color && typeof light.color === 'object' ? light.color : null;
  const gamut = color ? (GAMUTS.find((g) => g === color.gamut_type) || 'other') : null;
  const schema = light.color_temperature && typeof light.color_temperature === 'object'
    ? light.color_temperature.mirek_schema : undefined;
  const warm = kelvinOf(schema && schema.mirek_maximum);
  const cool = kelvinOf(schema && schema.mirek_minimum);
  return {
    gamut,
    whites: warm !== null && cool !== null && warm <= cool ? { warm, cool } : null,
    fixedWhite: color || schema ? null : kelvinOf(light.metadata && light.metadata.fixed_mired),
  };
}

function lampsOf(channels: readonly ClipChannel[], names: Map<string, Lamp>): AreaLamp[] {
  const groups = new Map<string, { channels: { id: number; index: number; order: number }[]; services: Set<string> }>();
  channels.forEach((ch, order) => {
    const members = (ch.members || []).filter((m) => m.service && m.service.rid);
    const lead = members[0];
    const key = lead ? lead.service!.rid! : `channel-${ch.channel_id}`;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { channels: [], services: new Set() });
    const index = lead && Number.isInteger(lead.index) ? lead.index as number : order;
    group.channels.push({ id: ch.channel_id, index, order });
    for (const m of members) group.services.add(m.service!.rid!);
  });
  return [...groups].map(([key, group]) => {
    group.channels.sort((a, b) => a.index - b.index || a.order - b.order);
    const lead = names.get(key);
    const lamps = [...group.services].map((rid) => names.get(rid)).filter((l): l is Lamp => !!l);
    return {
      id: key,

      name: [...new Set(lamps.map((l) => l.name).filter(Boolean))].join(' + '),
      product: lead ? lead.product : '',
      archetype: lead?.archetype ?? null,
      lights: lamps.map((l) => ({ product: l.product || '', archetype: l.archetype ?? null, contentOrder: l.contentOrder ?? null })),
      devices: [...new Set(lamps.map((l) => l.device))],
      channels: group.channels.map((c) => c.id),
      kind: lead ? lead.kind : null,
      capabilities: lead ? lead.capabilities : null,
    };
  });
}
