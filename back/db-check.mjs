import { createDatabase } from './db.mjs';
import { getDbConfig, loadEnv } from './env.mjs';

loadEnv();
const config = getDbConfig();

let database;
try {
  database = await createDatabase(config);
  await database.ping();
  console.log(
    `Conexão MySQL OK: ${config.user}@${config.host}:${config.port}/${config.database}`,
  );
  console.log('Tabelas prontas: users, sessions, login_events');
} catch (error) {
  console.error(
    `Falha ao conectar ao MySQL (${config.user || '(sem usuário)'}@${config.host}:${config.port}/${config.database}):`,
    error.message,
  );
  process.exitCode = 1;
} finally {
  if (database) {
    await database.close().catch(() => {});
  }
}
