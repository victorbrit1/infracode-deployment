'use strict';
const { sequelize } = require('../api/models');
(async () => {
  const [rows] = await sequelize.query("SELECT IS_USED_LOCK('infracode-worker-v1') AS owner");
  await sequelize.close();
  if (!rows[0].owner) process.exitCode = 1;
})().catch(() => process.exit(1));
