require('dotenv').config();

function parseBooleanEnv(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

const ssl = parseBooleanEnv(process.env.DB_SSL, false);
const allowPublicKeyRetrieval = parseBooleanEnv(process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL, true);
const logging = parseBooleanEnv(process.env.DB_LOGGING, false) ? console.log : false;

const base = {
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'infracode',
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  dialect: 'mysql',
  timezone: '+00:00',
  logging,
  dialectOptions: {
    allowPublicKeyRetrieval,
    ...(ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  },
};

module.exports = {
  development: { ...base },
  test: { ...base },
  production: { ...base },
};
