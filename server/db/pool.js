const { Pool } = require('pg');
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  // Default is 10; 100+ concurrent users need more headroom.
  max: parseInt(process.env.DB_POOL_MAX, 10) || 30,
});

// An idle client losing its connection (e.g. Postgres restart) must not crash the server.
pool.on('error', (err) => console.error('Postgres pool error:', err.message));

module.exports = pool;
