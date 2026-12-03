// Autenticação por sessão: token aleatório em cookie httpOnly, guardado no banco como hash.
// O logout apaga a sessão no banco, então o token deixa de valer imediatamente.
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, gt, lt } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { db, schema } from "../db/index.js";
import { env } from "../env.js";
import { obterConfiguracoes, type Configuracoes } from "../services/configuracoes.js";
import { ErroHttp, proibido } from "./erros.js";

export const COOKIE_SESSAO = "tc_sessao";
const DURACAO_SESSAO_MS = 1000 * 60 * 60 * 12; // 12 horas

export type UsuarioLogado = {
  id: string;
  nome: string;
  email: string;
  cargo: "admin" | "funcionario";
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      usuario?: UsuarioLogado;
      sessaoId?: string;
    }
  }
}

export const hashSenha = (senha: string) => bcrypt.hash(senha, 12);
export const conferirSenha = (senha: string, hash: string) => bcrypt.compare(senha, hash);
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function criarSessao(res: Response, usuarioId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiraEm = new Date(Date.now() + DURACAO_SESSAO_MS);
  await db.insert(schema.sessoes).values({ tokenHash: hashToken(token), usuarioId, expiraEm });
  // Limpa sessões vencidas de vez em quando
  await db.delete(schema.sessoes).where(lt(schema.sessoes.expiraEm, new Date()));
  res.cookie(COOKIE_SESSAO, token, {
    httpOnly: true,
    secure: env.producao,
    sameSite: "lax",
    expires: expiraEm,
    path: "/",
  });
}

export async function encerrarSessao(req: Request, res: Response) {
  const token = req.cookies?.[COOKIE_SESSAO];
  if (token) await db.delete(schema.sessoes).where(eq(schema.sessoes.tokenHash, hashToken(token)));
  res.clearCookie(COOKIE_SESSAO, { path: "/" });
}

export async function encerrarSessoesDoUsuario(usuarioId: string) {
  await db.delete(schema.sessoes).where(eq(schema.sessoes.usuarioId, usuarioId));
}

/** Exige usuário autenticado e ativo. */
export const autenticado: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[COOKIE_SESSAO];
  if (!token) throw new ErroHttp(401, "Faça login para continuar.");

  const [linha] = await db
    .select({
      sessaoId: schema.sessoes.id,
      id: schema.usuarios.id,
      nome: schema.usuarios.nome,
      email: schema.usuarios.email,
      cargo: schema.usuarios.cargo,
      status: schema.usuarios.status,
    })
    .from(schema.sessoes)
    .innerJoin(schema.usuarios, eq(schema.usuarios.id, schema.sessoes.usuarioId))
    .where(and(eq(schema.sessoes.tokenHash, hashToken(token)), gt(schema.sessoes.expiraEm, new Date())));

  if (!linha || linha.status !== "Ativo") throw new ErroHttp(401, "Sessão expirada. Faça login novamente.");

  req.usuario = {
    id: linha.id,
    nome: linha.nome,
    email: linha.email,
    cargo: linha.cargo === "admin" ? "admin" : "funcionario",
  };
  req.sessaoId = linha.sessaoId;
  next();
};

export const somenteAdmin: RequestHandler = (req, _res, next) => {
  if (req.usuario?.cargo !== "admin") throw proibido("Apenas administradores podem fazer isso.");
  next();
};

export type Permissao =
  | "registrarPagamentoManual"
  | "cancelarCobranca"
  | "exportarRelatorios"
  | "gerenciarContratos"
  | "editarCobrancaCompleta"
  | "verFinanceiro";

/** Permissões efetivas do usuário, considerando as configurações da imobiliária. */
export function permissoesDe(usuario: UsuarioLogado, c: Configuracoes): Record<Permissao, boolean> {
  const admin = usuario.cargo === "admin";
  return {
    registrarPagamentoManual: admin || c.funcionarioPodeRegistrarPagamentoManual,
    cancelarCobranca: admin || c.funcionarioPodeCancelarCobranca,
    exportarRelatorios: admin || c.permitirExportacaoRelatorios,
    gerenciarContratos: admin,
    editarCobrancaCompleta: admin,
    verFinanceiro: admin,
  };
}

export async function exigirPermissao(req: Request, permissao: Permissao) {
  const c = await obterConfiguracoes();
  if (!req.usuario || !permissoesDe(req.usuario, c)[permissao]) throw proibido();
  return c;
}

export const permitir =
  (permissao: Permissao): RequestHandler =>
  async (req: Request, _res: Response, next: NextFunction) => {
    await exigirPermissao(req, permissao);
    next();
  };
