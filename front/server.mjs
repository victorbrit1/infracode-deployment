import { startServer } from '../back/server.mjs';

startServer().catch((error) => {
  console.error('Falha ao iniciar o servidor InfraCode:', error);
  process.exit(1);
});
