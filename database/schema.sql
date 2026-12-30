-- ============================================================================
-- InfraCode - Banco de Dados MySQL (MySQL Workbench)
-- ============================================================================
-- Execute este script no MySQL Workbench conectado como administrador (ex.: root).
-- Ele cria:
--   1. O schema/banco `infracode`
--   2. As tabelas `users`, `sessions` e `login_events`
--   3. O usuario dedicado `infracode_app` com login e senha para a aplicacao
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `infracode`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `infracode`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `email` VARCHAR(254) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `last_login_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `sessions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `user_agent` VARCHAR(300) NULL,
  `ip_address` VARCHAR(100) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at` DATETIME(3) NOT NULL,
  `revoked_at` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sessions_token_hash` (`token_hash`),
  KEY `idx_sessions_user_id` (`user_id`),
  KEY `idx_sessions_expires_at` (`expires_at`),
  CONSTRAINT `fk_sessions_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `login_events` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NULL,
  `email` VARCHAR(254) NOT NULL,
  `success` TINYINT(1) NOT NULL,
  `reason` VARCHAR(50) NULL,
  `ip_address` VARCHAR(100) NULL,
  `user_agent` VARCHAR(300) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_login_events_email` (`email`),
  KEY `idx_login_events_user_id` (`user_id`),
  KEY `idx_login_events_created_at` (`created_at`),
  CONSTRAINT `fk_login_events_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Usuario dedicado para conectar a aplicacao ao MySQL (altere a senha se desejar
-- e atualize o mesmo valor em .env -> DB_USER / DB_PASSWORD):
CREATE USER IF NOT EXISTS 'infracode_app'@'localhost' IDENTIFIED BY 'InfraCode@2026';
CREATE USER IF NOT EXISTS 'infracode_app'@'127.0.0.1' IDENTIFIED BY 'InfraCode@2026';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX
  ON `infracode`.*
  TO 'infracode_app'@'localhost';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX
  ON `infracode`.*
  TO 'infracode_app'@'127.0.0.1';

FLUSH PRIVILEGES;

-- Consultas uteis no MySQL Workbench:
-- SELECT id, name, email, created_at, last_login_at FROM infracode.users;
-- SELECT id, user_id, ip_address, created_at, expires_at, revoked_at FROM infracode.sessions;
-- SELECT email, success, reason, ip_address, created_at FROM infracode.login_events ORDER BY created_at DESC;
