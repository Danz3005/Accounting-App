#!/bin/bash
# Creates the test database and grants the app user access to it.
set -e
mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME_TEST}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON \`${DB_NAME_TEST}\`.* TO '${MARIADB_USER}'@'%';
FLUSH PRIVILEGES;
SQL
