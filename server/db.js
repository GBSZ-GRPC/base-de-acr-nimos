import mysql from "mysql2/promise";

export const pool = mysql.createPool({
  host: process.env.MARIADB_HOST || "127.0.0.1",
  port: Number(process.env.MARIADB_PORT || 3307),
  database: process.env.MARIADB_DATABASE || "localizador_ccee",
  user: process.env.MARIADB_USER || "localizador",
  password: process.env.MARIADB_PASSWORD,
  waitForConnections: true,
  connectionLimit: 10,
  maxIdle: 5,
  idleTimeout: 60_000,
  charset: "utf8mb4"
});

export const parseJson = (value) => typeof value === "string" ? JSON.parse(value) : value;
