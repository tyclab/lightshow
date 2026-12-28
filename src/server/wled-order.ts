// The order a WLED takes a frame in. With `if.live.rlm` on, WLED 16.0.1 sends each realtime pixel through its ledmap
// (FX.h:952-954), so a frame goes out in canvas order. With it off, pixel k is LED k: the frame goes out in LED order,
// without the canvas cells that have no LED. The lamp's own setting and ledmap decide; nothing here is saved.

import { isArmed, onArmedChange } from './armed.ts';
import { logger } from './log.ts';
import { wledInfo, wledLedmap, wledRead } from './wled.ts';
import { messageOf } from '../errors.ts';
import type { Logger } from 'pino';

/** The LED behind each canvas cell, -1 for none. Null: the lamp maps the canvas itself. */
export type LedOrder = readonly number[] | null;

export async function readOrder(host: string, { fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}): Promise<LedOrder> {
  const cfg = await wledRead(host, '/json/cfg', { fetchImpl }) as { if?: { live?: { rlm?: unknown } } } | null;
  if (cfg?.if?.live?.rlm !== false) return null;
  const info = await wledInfo(host, { fetchImpl });
  const ledmap = await wledLedmap(host, info, { fetchImpl });
  if (!ledmap) return null;
  // As deserializeMap and show() read it (FX_fcn.cpp:2060-2153, 1716-1726): a cell past the map is its own LED.
  return Array.from({ length: info.leds }, (_, cell) => {
    const led = cell < ledmap.map.length ? ledmap.map[cell] : cell;
    return led < info.leds ? led : -1;
  });
}

export interface WledOrders {
  orderOf(host: string): LedOrder;
  /** Ask the hosts that joined the patch, and those still owed an answer. */
  tick(): Promise<void>;
  /** Ask every host again. */
  follow(): Promise<void>;
}

const same = (a: LedOrder, b: LedOrder) => a === b || (!!a && !!b && a.length === b.length && a.every((led, cell) => led === b[cell]));

export function createWledOrders({ hosts, read = (host) => readOrder(host), changed = () => {}, log = logger('wled') }: {
  hosts: () => string[]; read?: (host: string) => Promise<LedOrder>; changed?: () => void; log?: Pick<Logger, 'info' | 'warn'>;
}): WledOrders {
  const orders = new Map<string, LedOrder>();
  const owed = new Set<string>(), asking = new Set<string>(), silent = new Set<string>();

  async function ask(host: string): Promise<void> {
    owed.delete(host);
    asking.add(host);
    try {
      const order = await read(host), before = orders.get(host);
      silent.delete(host);
      if (before === undefined || same(before, order)) return;
      orders.set(host, order);
      log.info({ host }, order ? `${host}: frames go out in LED order, its realtime ledmap is off` : `${host}: frames go out in canvas order`);
      changed();
    } catch (err) {
      if (!orders.has(host)) return;
      owed.add(host);
      if (silent.has(host)) return;
      silent.add(host);
      log.warn({ host }, `${host}: its LED order could not be read (${messageOf(err)}); frames go out in `
        + `${orders.get(host) ? 'the LED order read before' : 'canvas order'} until it answers`);
    } finally {
      asking.delete(host);
    }
  }

  async function tick(): Promise<void> {
    const wanted = new Set(hosts().map((host) => host.toLowerCase()));
    for (const host of orders.keys()) if (!wanted.has(host)) for (const kept of [orders, owed, silent]) kept.delete(host);
    for (const host of wanted) if (!orders.has(host)) { orders.set(host, null); owed.add(host); }
    await Promise.all([...owed].filter((host) => !asking.has(host)).map(ask));
  }

  return {
    orderOf: (host) => orders.get(host.toLowerCase()) ?? null,
    tick,
    follow() {
      for (const host of orders.keys()) owed.add(host);
      return tick();
    },
  };
}

const TICK_MS = 5000;
let current: WledOrders | null = null;

/** Read each patched WLED's order now, when it joins the patch and at every arm; one that did not answer is asked again. */
export function startWledOrders(deps: Parameters<typeof createWledOrders>[0]): void {
  const orders = createWledOrders(deps);
  current = orders;
  void orders.tick();
  setInterval(() => void orders.tick(), TICK_MS).unref();
  onArmedChange(() => { if (isArmed()) void orders.follow(); });
}

/** The order last read from a patched WLED; null, canvas order, until it has answered. */
export const wledOrderOf = (host: string): LedOrder => current?.orderOf(host) ?? null;
