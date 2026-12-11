import express, { type NextFunction, type Request, type Response } from 'express';
import { createAuthService } from './auth/service.ts';
import { seedDemo } from './seed.ts';
import { ApiError, type SeatFlowService } from './service.ts';

function body(req: Request): Record<string, unknown> {
  const b: unknown = req.body;
  if (b === undefined) return {};
  if (typeof b !== 'object' || b === null || Array.isArray(b)) {
    throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
  }
  return b as Record<string, unknown>;
}

const param = (req: Request, name: string) => String(req.params[name]);

/** node:sqlite reports SQLite result codes on err.errcode (low byte = primary code). */
function sqliteCode(err: unknown): number | undefined {
  const e = err as { code?: string; errcode?: number };
  return e?.code === 'ERR_SQLITE_ERROR' && typeof e.errcode === 'number' ? e.errcode & 0xff : undefined;
}

export function createApp(service: SeatFlowService) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20kb' }));

  const auth = createAuthService(service.db, { demoMode: service.demoMode });
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin) {
      try {
        if (new URL(origin).host !== req.get('host')) { res.status(403).json({ error: { code: 'INVALID_ORIGIN', message: 'Request origin is not allowed.' } }); return; }
      } catch { res.status(403).json({ error: { code: 'INVALID_ORIGIN', message: 'Invalid origin.' } }); return; }
    }
    next();
  });
  app.use('/api/auth', auth.router);
  const publicApi = express.Router();
  publicApi.get('/settings', (_req, res) => { res.json(service.publicSettings()); });
  publicApi.get('/tables', (_req, res) => { res.json({ tables: service.publicTables() }); });
  publicApi.get('/availability', (req, res) => { res.json(service.publicAvailability(req.query as Record<string, unknown>)); });
  publicApi.post('/reservations', (req, res, next) => {
    try {
      const r = service.createReservation(body(req), { publicBooking: true }).reservation;
      res.status(201).json({ reservation: { bookingReference: r.bookingReference, guestName: r.guestName,
        tableId: r.tableId, startAt: r.startAt, partySize: r.partySize, durationMinutes: r.durationMinutes,
        status: r.status, floor: service.publicTables().find(t=>t.id===r.tableId)?.floor ?? 'ground', restaurantName: service.settings().name } });
    } catch (error) {
      if (error instanceof ApiError && ['TABLE_UNAVAILABLE', 'NO_TABLE_AVAILABLE'].includes(error.code)) {
        next(new ApiError(409, error.code, 'This table is no longer available for your visit. Please choose another table or time.', 'tableId'));
      } else next(error);
    }
  });
  publicApi.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'No such public endpoint.')));
  app.use('/api/public', publicApi);
  const api = express.Router();

  api.get('/health', (_req, res) => {
    service.db.prepare('SELECT 1').get();
    res.json({ ok: true, demoMode: service.demoMode });
  });

  // All restaurant data and staff actions below this point require an admin session.
  api.use(auth.requireAdmin);

  api.get('/settings', (_req, res) => {
    res.json(service.settings());
  });

  /** Everything the host dashboard needs, read in one transaction. */
  api.get('/state', (_req, res) => {
    res.json(service.snapshot());
  });

  api.put('/layout', (req, res) => { res.json(service.updateLayout(body(req))); });

  api.get('/tables', (_req, res) => {
    res.json({ tables: service.listTables() });
  });

  api.post('/tables/:id/ready', (req, res) => {
    res.json(service.markReady(param(req, 'id')));
  });

  api.get('/reservations', (req, res) => {
    res.json({ reservations: service.listReservations(req.query.date) });
  });

  api.post('/reservations', (req, res) => {
    res.status(201).json(service.createReservation(body(req)));
  });

  api.post('/reservations/:id/transition', (req, res) => {
    res.json(service.transition(param(req, 'id'), body(req)));
  });

  api.get('/availability', (req, res) => {
    res.json(service.availability(req.query as Record<string, unknown>));
  });

  api.get('/waitlist', (_req, res) => {
    res.json({ entries: service.listWaitlist() });
  });

  api.post('/waitlist', (req, res) => {
    res.status(201).json(service.addToWaitlist(body(req)));
  });

  api.post('/waitlist/:id/seat', (req, res) => {
    res.status(201).json(service.seatFromWaitlist(param(req, 'id'), body(req)));
  });

  api.post('/waitlist/:id/cancel', (req, res) => {
    res.json(service.cancelWaitlist(param(req, 'id')));
  });

  /* Development-only: simulated service clock and data reset. 403 unless DEMO_MODE=1. */
  api.put('/demo/clock', (req, res) => {
    res.json(service.setDemoClock(body(req)));
  });

  api.post('/demo/reset', (_req, res) => {
    service.ensureDemo();
    seedDemo(service.db);
    res.json({ message: 'Demo data reset to the 7:00 PM dinner service.' });
  });

  api.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'No such API endpoint.')));

  app.use('/api', api);

  // Errors: structured JSON, never a stack trace.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) } });
      return;
    }
    const e = err as { type?: string };
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON.' } });
      return;
    }
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'BODY_TOO_LARGE', message: 'Request body is too large.' } });
      return;
    }
    const code = sqliteCode(err);
    if (code === 5 || code === 6) {
      res.set('Retry-After', '1');
      res.status(503).json({ error: { code: 'DATABASE_BUSY', message: 'The database is busy. Please try again in a moment.' } });
      return;
    }
    if (code === 19) {
      res.status(409).json({ error: { code: 'STATE_CONFLICT', message: 'That change conflicts with the current state. Refresh and try again.' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' } });
  });

  return app;
}
