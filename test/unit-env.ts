// Unit tests (npx jest): fixed fake settings, never the local .env (it may point at a real database).
// No unit test opens a database connection.
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://unit:unit@localhost:1/unit',
  PUBLIC_URL: 'https://api.example.com',
  APP_URL: 'https://painel.example.com',
  LINKS_URL: 'https://painel.example.com/l',
  MENU_URL: 'https://menu.example.com',
  JWT_SECRET: 'unit-test-secret-0123456789abcdefghijklmnopqrstuvwxyz',
  INTERNAL_PROXY_KEY: 'unit-test-internal-proxy-key-0123456789',
});
