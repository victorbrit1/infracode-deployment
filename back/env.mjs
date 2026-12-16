import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const defaultEnvPath = fileURLToPath(new URL('../.env', import.meta.url));

export function loadEnv(envPath = defaultEnvPath) {
  if (!existsSync(envPath)) return;

  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) continue;

    const key = line.slice(0, separatorIndex).trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;

    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

function parseBooleanEnv(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

export function getDbConfig(overrides = {}) {
  return {
    host: overrides.host ?? process.env.DB_HOST ?? '127.0.0.1',
    port: Number(overrides.port ?? process.env.DB_PORT ?? 3306),
    database: overrides.database ?? process.env.DB_NAME ?? 'infracode',
    user: overrides.user ?? process.env.DB_USER ?? '',
    password: overrides.password ?? process.env.DB_PASSWORD ?? '',
    ssl: parseBooleanEnv(overrides.ssl ?? process.env.DB_SSL, false),
    allowPublicKeyRetrieval: parseBooleanEnv(
      overrides.allowPublicKeyRetrieval ?? process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL,
      true,
    ),
  };
}
