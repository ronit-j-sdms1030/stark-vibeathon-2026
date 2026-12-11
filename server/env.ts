import { existsSync } from 'node:fs';

// Optional local overrides (see .env.example). Loaded here rather than with
// --env-file so `node --watch` works when no .env exists.
if (existsSync('.env')) process.loadEnvFile('.env');
