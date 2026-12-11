// Local development reset: recreates the schema and loads the demo service.
import './env.ts';
import { dropAll, openDb } from './db.ts';
import { seedDemo } from './seed.ts';

const file = process.env.DB_FILE ?? 'data/seatflow.db';
const db = openDb(file);
dropAll(db);
seedDemo(db);
db.close();
console.log(`Reset ${file}: schema recreated and demo service seeded.`);
