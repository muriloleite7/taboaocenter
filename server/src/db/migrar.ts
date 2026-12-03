// Aplica as migrações SQL da pasta server/drizzle. Executado automaticamente ao iniciar o servidor.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "./index.js";

const pastaMigracoes = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

export async function aplicarMigracoes() {
  await migrate(db, { migrationsFolder: pastaMigracoes });
}

// Permite rodar "npm run db:migrar" diretamente
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  aplicarMigracoes()
    .then(() => console.log("Migrações aplicadas."))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
