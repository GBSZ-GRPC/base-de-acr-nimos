import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { pool } from "../server/db.js";
import { hashPassword } from "../server/auth.js";

const rl = createInterface({ input: stdin, output: stdout });
function hiddenQuestion(prompt) {
  stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let value = "";
    const rawMode = typeof stdin.setRawMode === "function";
    if (rawMode) stdin.setRawMode(true);
    stdin.resume();
    const onData = (buffer) => {
      for (const char of buffer.toString("utf8")) {
        if (char === "\u0003") { cleanup(); reject(new Error("Operação cancelada.")); return; }
        if (char === "\r" || char === "\n") { cleanup(); stdout.write("\n"); resolve(value); return; }
        if (char === "\u007f" || char === "\b") { value = value.slice(0, -1); continue; }
        if (char >= " ") value += char;
      }
    };
    function cleanup() { stdin.off("data", onData); if (rawMode) stdin.setRawMode(false); stdin.pause(); }
    stdin.on("data", onData);
  });
}
try {
  const email = (await rl.question("E-mail do administrador: ")).trim().toLowerCase();
  const password = await hiddenQuestion("Senha inicial (12+ caracteres; não será exibida): ");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("E-mail inválido.");
  const passwordHash = await hashPassword(password);
  await pool.execute(
    "INSERT INTO usuarios(id,email,senha_hash,papel,ativo) VALUES(?,?,?,'admin',TRUE)",
    [randomUUID(), email, passwordHash]
  );
  process.stdout.write("Administrador criado. Guarde a senha em um gerenciador seguro.\n");
} finally {
  rl.close();
  await pool.end();
}
