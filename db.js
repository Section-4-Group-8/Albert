const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { logServerError } = require('./request-errors');

let pool;

function getPool() {
  if (pool) return pool;

  const {
    PGHOST: host,
    PGDATABASE: database,
    PGUSER: user,
    SRCA_DB_CA_FILE: caFile,
    SRCA_DB_TLS_SERVERNAME: tlsServerName,
  } = process.env;

  if (!host || !database || !user) {
    throw new Error('Set PGHOST, PGDATABASE, and PGUSER before connecting.');
  }
  if ((/\.rds\.amazonaws\.com(?:\.cn)?$/i.test(host) || tlsServerName) && !caFile) {
    throw new Error('Set SRCA_DB_CA_FILE to the Amazon RDS CA bundle.');
  }

  // pg reads the host, port, database, username, and password from PG* variables.
  const config = { max: 5, connectionTimeoutMillis: 5000 };
  if (caFile) {
    config.ssl = {
      ca: readFileSync(caFile, 'utf8'),
      rejectUnauthorized: true,
    };
    // With an SSM tunnel, PGHOST is 127.0.0.1 but the certificate uses the RDS hostname.
    if (tlsServerName) config.ssl.servername = tlsServerName;
  }

  pool = new Pool(config);
  pool.on('error', error => {
    logServerError(error, 'Idle database connection failed:');
  });
  return pool;
}

async function checkConnection() {
  try {
    const { rows } = await getPool().query('SELECT current_database() AS database');
    console.log('Connected to PostgreSQL database:', rows[0].database);
  } catch (error) {
    logServerError(error, 'Database connection failed:');
    process.exitCode = 1;
  } finally {
    if (pool) await pool.end();
  }
}

module.exports = { getPool };

if (require.main === module) {
  checkConnection();
}
