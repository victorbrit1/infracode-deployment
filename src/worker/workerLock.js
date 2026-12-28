'use strict';
async function acquireWorkerLock(sequelize, fatal = () => process.exit(1)) {
  const connection = await sequelize.connectionManager.getConnection({ type: 'WRITE' });
  const query = (sql) => connection.promise().query(sql);
  const [rows] = await query("SELECT GET_LOCK('infracode-worker-v1', 0) AS acquired");
  if (Number(rows[0].acquired) !== 1) {
    await sequelize.connectionManager.releaseConnection(connection);
    throw new Error('Outro worker já está ativo.');
  }
  const lost = () => { console.error('Posse do worker perdida; execução interrompida.'); fatal(); };
  connection.on('error', lost);
  const heartbeat = setInterval(() => { query('SELECT 1').catch(lost); }, 10000);
  return async () => {
    clearInterval(heartbeat);
    connection.removeListener('error', lost);
    try { await query("SELECT RELEASE_LOCK('infracode-worker-v1')"); }
    finally { await sequelize.connectionManager.releaseConnection(connection); }
  };
}
module.exports = { acquireWorkerLock };
