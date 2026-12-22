'use strict';

const { randomUUID } = require('node:crypto');
const { DEMO_USER, hashPassword } = require('../utils/auth');

module.exports = {
  async up(queryInterface) {
    const existing = await queryInterface.rawSelect(
      'users',
      { where: { email: DEMO_USER.email } },
      ['id'],
    );
    if (existing) return;

    const now = new Date();
    const passwordHash = await hashPassword(DEMO_USER.password);

    await queryInterface.bulkInsert('users', [
      {
        id: randomUUID(),
        name: DEMO_USER.name,
        email: DEMO_USER.email,
        password_hash: passwordHash,
        created_at: now,
        updated_at: now,
        last_login_at: null,
      },
    ]);
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('users', { email: DEMO_USER.email });
  },
};
