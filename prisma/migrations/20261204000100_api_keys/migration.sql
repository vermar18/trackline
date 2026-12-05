CREATE TABLE api_keys (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name VARCHAR(80) NOT NULL,
  hash CHAR(64) NOT NULL,
  prefix VARCHAR(12) NOT NULL,
  scope VARCHAR(8) NOT NULL,
  created CHAR(24) NOT NULL,
  expires BIGINT UNSIGNED NOT NULL,
  revoked_at CHAR(24) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY api_keys_hash (hash),
  INDEX api_keys_user (username, id),
  CONSTRAINT api_keys_user_fk FOREIGN KEY (username) REFERENCES users(username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
