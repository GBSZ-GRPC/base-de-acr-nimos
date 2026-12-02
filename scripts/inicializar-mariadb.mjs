import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import mysql from "mysql2/promise";

if (!process.env.MARIADB_ROOT_PASSWORD) {
  throw new Error("Configure MARIADB_ROOT_PASSWORD no .env para inicializar o banco.");
}

const root = resolve(import.meta.dirname, "..");
const connection = await mysql.createConnection({
  host: process.env.MARIADB_HOST || "127.0.0.1",
  port: Number(process.env.MARIADB_PORT || 3306),
  user: "root",
  password: process.env.MARIADB_ROOT_PASSWORD,
  multipleStatements: true,
  charset: "utf8mb4"
});

try {
  const schema = await readFile(resolve(root, "database/mariadb/schema.sql"), "utf8");
  await connection.query(schema);
  const importSchema = await readFile(resolve(root, "database/mariadb/importacao-pdf.sql"), "utf8");
  await connection.query(importSchema);
  process.stdout.write("Estrutura do MariaDB aplicada.\n");
} finally {
  await connection.end();
}
