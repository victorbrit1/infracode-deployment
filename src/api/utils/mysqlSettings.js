'use strict';
const DEFAULT_MAPPING = Object.freeze({ host: 'DB_HOST', port: 'DB_PORT', database: 'DB_NAME', user: 'DB_USER', password: 'DB_PASSWORD' });
function mysqlSettings(input) {
  if (!input) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('Configuração MySQL inválida.');
  const database = input.database || 'app';
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(database)) throw new Error('Nome MySQL inválido.');
  const mapping = { ...DEFAULT_MAPPING, ...(input.mapping || {}) };
  if (Object.keys(mapping).length !== 5 || Object.values(mapping).some((v) => typeof v !== 'string' || !/^[A-Z_][A-Z0-9_]{0,127}$/.test(v))
    || new Set(Object.values(mapping)).size !== 5) throw new Error('Mapeamento de variáveis MySQL inválido.');
  const migrationCommand = input.migrationCommand || [];
  if (!Array.isArray(migrationCommand) || migrationCommand.length > 20 || migrationCommand.some((v) => typeof v !== 'string' || !v || v.length > 500 || /[\r\n\0]/.test(v))) throw new Error('Migração deve ser um array JSON de argumentos.');
  return { database, mapping, migrationCommand };
}
function mysqlEnvironment(settings, credentials) {
  const values = { host: 'mysql', port: '3306', database: credentials.MYSQL_DATABASE, user: credentials.MYSQL_USER, password: credentials.MYSQL_PASSWORD };
  return Object.fromEntries(Object.entries(settings.mapping).map(([key, name]) => [name, values[key]]));
}
module.exports = { mysqlSettings, mysqlEnvironment };
