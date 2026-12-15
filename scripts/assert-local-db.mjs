// Guard for commands that write to the database (`prisma migrate dev`, seed): they only run against a local
// Postgres. `prisma migrate dev` may offer to RESET the schema; pointed at production that loses everything.
// Deliberate exception (e.g. creating the first admin of a new deploy): ALLOW_REMOTE_DB=1 npm run seed
import 'dotenv/config';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const raw = process.env.DATABASE_URL;
let host;
try {
  host = new URL(raw ?? '').hostname;
} catch {
  console.error('DATABASE_URL is missing or invalid.');
  process.exit(1);
}
if (!LOCAL.has(host) && process.env.ALLOW_REMOTE_DB !== '1') {
  // Only the host is printed, never the URL (it carries the password)
  console.error(
    `Refusing to run against a non-local database (${host}). Use the local Postgres (docker compose up -d), ` +
      'or set ALLOW_REMOTE_DB=1 if this is really intended.',
  );
  process.exit(1);
}
