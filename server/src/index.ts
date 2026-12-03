import { eq } from "drizzle-orm";
import { criarApp } from "./app.js";
import { db, schema } from "./db/index.js";
import { aplicarMigracoes } from "./db/migrar.js";
import { env } from "./env.js";
import { hashSenha } from "./lib/auth.js";
import { executarRotinaDiaria } from "./services/rotinaDiaria.js";

/** Cria o primeiro administrador a partir de ADMIN_EMAIL / ADMIN_SENHA, se ainda não houver nenhum. */
async function garantirAdministrador() {
  const admins = await db.select({ id: schema.usuarios.id }).from(schema.usuarios).where(eq(schema.usuarios.cargo, "admin"));
  if (admins.length) return;
  if (!env.adminEmail || env.adminSenha.length < 8) {
    console.warn("⚠️  Nenhum administrador cadastrado. Defina ADMIN_EMAIL e ADMIN_SENHA (mín. 8 caracteres) e reinicie.");
    return;
  }
  await db
    .insert(schema.usuarios)
    .values({ nome: env.adminNome, email: env.adminEmail, senhaHash: await hashSenha(env.adminSenha), cargo: "admin", status: "Ativo" })
    .onConflictDoUpdate({ target: schema.usuarios.email, set: { cargo: "admin", status: "Ativo" } });
  console.log(`Administrador inicial criado: ${env.adminEmail}`);
}

async function iniciar() {
  if (!env.databaseUrl) throw new Error("Defina a variável DATABASE_URL.");
  await aplicarMigracoes();
  await garantirAdministrador();

  const app = criarApp();
  app.listen(env.porta, () => console.log(`TaboãoCenter rodando na porta ${env.porta}`));

  // Rotina automática: roda ao iniciar e a cada 6 horas enquanto o servidor estiver acordado.
  // Em hospedagem gratuita que "dorme", o GitHub Actions também chama /api/rotinas/diaria diariamente.
  if (env.rotinaInterna) {
    const rodar = () =>
      executarRotinaDiaria()
        .then((r) => console.log("Rotina diária:", JSON.stringify(r)))
        .catch((e) => console.error("Falha na rotina diária:", e));
    setTimeout(rodar, 15_000);
    setInterval(rodar, 6 * 60 * 60 * 1000).unref();
  }
}

iniciar().catch((e) => {
  console.error(e);
  process.exit(1);
});
