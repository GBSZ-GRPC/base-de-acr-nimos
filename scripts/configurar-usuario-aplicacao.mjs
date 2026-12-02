import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import mysql from "mysql2/promise";

const root = resolve(import.meta.dirname, "..");
const envFile = resolve(root, ".env");
const username = process.env.MARIADB_USER || "localizador";
const host = "127.0.0.1";
const database = process.env.MARIADB_DATABASE || "localizador_ccee";
const password = randomBytes(36).toString("base64url");
const connection = await mysql.createConnection({
  host: process.env.MARIADB_HOST || host,
  port: Number(process.env.MARIADB_PORT || 3306),
  user: "root",
  password: process.env.MARIADB_ROOT_PASSWORD,
  charset: "utf8mb4"
});

try {
  await connection.query(`CREATE USER IF NOT EXISTS '${username}'@'${host}' IDENTIFIED BY '${password}'`);
  await connection.query(`ALTER USER '${username}'@'${host}' IDENTIFIED BY '${password}'`);
  await connection.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${database}\`.* TO '${username}'@'${host}'`);
  const existing = await readFile(envFile, "utf8");
  const updated = existing.replace(/^MARIADB_PASSWORD=.*$/m, `MARIADB_PASSWORD=${password}`);
  if (updated === existing) throw new Error("Não encontrei MARIADB_PASSWORD no .env.");
  await writeFile(envFile, updated, "utf8");
  process.stdout.write("Conta de aplicação criada/atualizada com acesso restrito ao banco localizador_ccee.\n");
} finally {
  await connection.end();
}
