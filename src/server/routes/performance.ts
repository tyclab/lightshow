import type { Express } from 'express';
import type { RouteContext } from './common.ts';
import { z } from 'zod';
import { validate } from '../validation.ts';

const automationRequest = z.object({ axis: z.enum(['tempo', 'brightness']), settings: z.unknown() }).strict();

export function attachPerformanceRoutes(app: Express, ctx: RouteContext): void {
  app.get('/api/performance/automation', (_req, res) => res.json({ ok: true, automation: ctx.integrations.liveAutomation.status() }));
  app.put('/api/performance/automation', (req, res) => {
    const body = validate(automationRequest, req.body, 'live automation');
    ctx.integrations.liveAutomation.start(body.axis, body.settings);
    ctx.integrations.broadcast();
    res.json({ ok: true, automation: ctx.integrations.liveAutomation.status() });
  });
  app.delete('/api/performance/automation', (_req, res) => {
    ctx.integrations.liveAutomation.stop();
    ctx.integrations.broadcast();
    res.json({ ok: true, automation: ctx.integrations.liveAutomation.status() });
  });
  app.get('/api/performance/input', (_req, res) => {
    res.json({ ok: true, ...ctx.integrations.audio.captureInput() });
  });
}
