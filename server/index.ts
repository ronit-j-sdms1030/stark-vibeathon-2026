import './env.ts';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { seedDemo } from './seed.ts';
import { SeatFlowService } from './service.ts';

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? '127.0.0.1';
const DB_FILE = process.env.DB_FILE ?? 'data/seatflow.db';
// Demo mode (simulated clock + reset) is on for local development unless explicitly disabled.
const DEMO_MODE = (process.env.DEMO_MODE ?? (process.env.NODE_ENV === 'production' ? '0' : '1')) === '1';

const db = openDb(DB_FILE);
if (!db.prepare('SELECT 1 FROM settings WHERE id = 1').get()) {
  seedDemo(db);
  console.log('Empty database: seeded the demo service.');
}

const service = new SeatFlowService(db, { demoMode: DEMO_MODE });
const server = createApp(service).listen(PORT, HOST, () => {
  console.log(`SeatFlow API on http://${HOST}:${PORT}/api  (db: ${DB_FILE}, demo mode: ${DEMO_MODE ? 'on' : 'off'})`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
