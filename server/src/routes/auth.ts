import { eq } from "drizzle-orm";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import {
  autenticado,
  conferirSenha,
  criarSessao,
  encerrarSessao,
  encerrarSessoesDoUsuario,
  hashSenha,
  permissoesDe,
} from "../lib/auth.js";
import { ErroHttp, conflito, invalido, validar } from "../lib/erros.js";
import { auditar } from "../lib/registro.js";
import { obterConfiguracoes } from "../services/configuracoes.js";

export const rotasAuth = Router();

// Limita tentativas de login para dificultar ataques de força bruta
const limiteLogin = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

let hashFalsoCache: Promise<string> | undefined;
const hashFalso = () => (hashFalsoCache ??= hashSenha("senha-inexistente"));

const senhaForte = z.string().min(8, "a senha precisa ter pelo menos 8 caracteres").max(200);

rotasAuth.post("/login", limiteLogin, async (req, res) => {
  const { email, senha } = validar(
    z.object({ email: z.string().trim().toLowerCase().email("e-mail inválido"), senha: z.string().min(1) }),
    req.body
  );
  const [usuario] = await db.select().from(schema.usuarios).where(eq(schema.usuarios.email, email));
  // Mesmo tempo de resposta para usuário inexistente
  const senhaOk = await conferirSenha(senha, usuario?.senhaHash ?? (await hashFalso()));
  if (!usuario || !senhaOk) throw new ErroHttp(401, "E-mail ou senha inválidos.");
  if (usuario.status === "Pendente") throw new ErroHttp(403, "Seu acesso ainda está em análise pelo administrador.");
  if (usuario.status !== "Ativo") throw new ErroHttp(403, "Seu acesso está desativado. Fale com o administrador.");

  await criarSessao(res, usuario.id);
  await db.update(schema.usuarios).set({ ultimoLogin: new Date() }).where(eq(schema.usuarios.id, usuario.id));
  const cargo = usuario.cargo === "admin" ? "admin" : "funcionario";
  const u = { id: usuario.id, nome: usuario.nome, email: usuario.email, cargo } as const;
  res.json({ usuario: u, permissoes: permissoesDe(u, await obterConfiguracoes()) });
});

rotasAuth.post("/logout", async (req, res) => {
  await encerrarSessao(req, res);
  res.json({ ok: true });
});

rotasAuth.get("/me", autenticado, async (req, res) => {
  const c = await obterConfiguracoes();
  res.json({
    usuario: req.usuario,
    permissoes: permissoesDe(req.usuario!, c),
    imobiliaria: { nome: c.nomeImobiliaria, exibirNotificacoesInternas: c.exibirNotificacoesInternas },
  });
});

// Novo colaborador solicita acesso: a conta nasce "Pendente" até o administrador aprovar.
rotasAuth.post("/solicitar-acesso", limiteLogin, async (req, res) => {
  const dados = validar(
    z.object({
      nome: z.string().trim().min(2, "informe o nome").max(120),
      email: z.string().trim().toLowerCase().email("e-mail inválido"),
      senha: senhaForte,
    }),
    req.body
  );
  const [existente] = await db.select({ id: schema.usuarios.id }).from(schema.usuarios).where(eq(schema.usuarios.email, dados.email));
  if (existente) throw conflito("Já existe uma conta com este e-mail.");
  const [criado] = await db
    .insert(schema.usuarios)
    .values({ nome: dados.nome, email: dados.email, senhaHash: await hashSenha(dados.senha), cargo: "funcionario", status: "Pendente" })
    .returning({ id: schema.usuarios.id });
  await auditar(null, "usuario", criado.id, "solicitou_acesso", { email: dados.email });
  res.status(201).json({ ok: true, mensagem: "Solicitação enviada. Aguarde a aprovação do administrador." });
});

rotasAuth.post("/trocar-senha", autenticado, async (req, res) => {
  const { senhaAtual, novaSenha } = validar(z.object({ senhaAtual: z.string().min(1), novaSenha: senhaForte }), req.body);
  const [usuario] = await db.select().from(schema.usuarios).where(eq(schema.usuarios.id, req.usuario!.id));
  if (!(await conferirSenha(senhaAtual, usuario.senhaHash))) throw invalido("Senha atual incorreta.");
  await db.update(schema.usuarios).set({ senhaHash: await hashSenha(novaSenha) }).where(eq(schema.usuarios.id, usuario.id));
  // Derruba as outras sessões e mantém a atual
  await encerrarSessoesDoUsuario(usuario.id);
  await criarSessao(res, usuario.id);
  await auditar(usuario.id, "usuario", usuario.id, "trocou_senha");
  res.json({ ok: true });
});
