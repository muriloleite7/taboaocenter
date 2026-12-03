// Gerenciamento de administradores e funcionários (somente administradores).
import { and, asc, eq, ne } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { encerrarSessoesDoUsuario, hashSenha, somenteAdmin } from "../lib/auth.js";
import { conflito, invalido, naoEncontrado, validar } from "../lib/erros.js";
import { auditar } from "../lib/registro.js";

export const rotasUsuarios = Router();
rotasUsuarios.use(somenteAdmin);

const publico = (u: typeof schema.usuarios.$inferSelect) => ({
  id: u.id,
  nome: u.nome,
  email: u.email,
  cargo: u.cargo,
  status: u.status,
  ultimoLogin: u.ultimoLogin,
  criadoEm: u.criadoEm,
});

const cargo = z.enum(["admin", "funcionario"]);
const status = z.enum(["Pendente", "Ativo", "Inativo"]);

rotasUsuarios.get("/", async (_req, res) => {
  const lista = await db.select().from(schema.usuarios).orderBy(asc(schema.usuarios.nome));
  res.json(lista.map(publico));
});

rotasUsuarios.post("/", async (req, res) => {
  const d = validar(
    z.object({
      nome: z.string().trim().min(2).max(120),
      email: z.string().trim().toLowerCase().email("e-mail inválido"),
      senha: z.string().min(8, "a senha precisa ter pelo menos 8 caracteres").max(200),
      cargo,
    }),
    req.body
  );
  const [existe] = await db.select({ id: schema.usuarios.id }).from(schema.usuarios).where(eq(schema.usuarios.email, d.email));
  if (existe) throw conflito("Já existe um usuário com este e-mail.");
  const [u] = await db
    .insert(schema.usuarios)
    .values({ nome: d.nome, email: d.email, cargo: d.cargo, status: "Ativo", senhaHash: await hashSenha(d.senha) })
    .returning();
  await auditar(req.usuario!.id, "usuario", u.id, "criou_usuario", { email: u.email, cargo: u.cargo });
  res.status(201).json(publico(u));
});

async function contarAdminsAtivos(excetoId: string) {
  const lista = await db
    .select({ id: schema.usuarios.id })
    .from(schema.usuarios)
    .where(and(eq(schema.usuarios.cargo, "admin"), eq(schema.usuarios.status, "Ativo"), ne(schema.usuarios.id, excetoId)));
  return lista.length;
}

rotasUsuarios.patch("/:id", async (req, res) => {
  const d = validar(
    z.object({
      nome: z.string().trim().min(2).max(120).optional(),
      email: z.string().trim().toLowerCase().email("e-mail inválido").optional(),
      cargo: cargo.optional(),
      status: status.optional(),
      novaSenha: z.string().min(8, "a senha precisa ter pelo menos 8 caracteres").max(200).optional(),
    }),
    req.body
  );
  const id = String(req.params.id);
  const [atual] = await db.select().from(schema.usuarios).where(eq(schema.usuarios.id, id));
  if (!atual) throw naoEncontrado("Usuário");

  const perdeAdmin =
    atual.cargo === "admin" && atual.status === "Ativo" && ((d.cargo && d.cargo !== "admin") || (d.status && d.status !== "Ativo"));
  if (perdeAdmin && (await contarAdminsAtivos(id)) === 0) {
    throw invalido("O sistema precisa ter pelo menos um administrador ativo.");
  }
  if (d.email && d.email !== atual.email) {
    const [existe] = await db.select({ id: schema.usuarios.id }).from(schema.usuarios).where(eq(schema.usuarios.email, d.email));
    if (existe) throw conflito("Já existe um usuário com este e-mail.");
  }

  const alteracoes: Partial<typeof schema.usuarios.$inferInsert> = {};
  if (d.nome) alteracoes.nome = d.nome;
  if (d.email) alteracoes.email = d.email;
  if (d.cargo) alteracoes.cargo = d.cargo;
  if (d.status) alteracoes.status = d.status;
  if (d.novaSenha) alteracoes.senhaHash = await hashSenha(d.novaSenha);

  const [u] = await db.update(schema.usuarios).set(alteracoes).where(eq(schema.usuarios.id, id)).returning();
  // Usuário desativado ou com senha redefinida perde as sessões abertas
  if ((d.status && d.status !== "Ativo") || d.novaSenha || d.cargo) await encerrarSessoesDoUsuario(id);

  const { senhaHash: _omit, ...semSenha } = alteracoes;
  await auditar(req.usuario!.id, "usuario", id, "editou_usuario", { ...semSenha, senhaRedefinida: Boolean(d.novaSenha) });
  res.json(publico(u));
});
