import type { ErrorRequestHandler } from "express";
import { ZodError, type ZodType } from "zod";

export class ErroHttp extends Error {
  constructor(
    public status: number,
    message: string,
    public detalhes?: unknown
  ) {
    super(message);
  }
}

export const naoEncontrado = (o = "Registro") => new ErroHttp(404, `${o} não encontrado.`);
export const proibido = (msg = "Você não tem permissão para esta ação.") => new ErroHttp(403, msg);
export const invalido = (msg: string, detalhes?: unknown) => new ErroHttp(400, msg, detalhes);
export const conflito = (msg: string) => new ErroHttp(409, msg);

/** Valida o corpo/consulta com zod e devolve os dados tipados. */
export function validar<T>(schema: ZodType<T>, dados: unknown): T {
  const r = schema.safeParse(dados);
  if (!r.success) {
    const primeiro = r.error.issues[0];
    const campo = primeiro?.path?.join(".");
    throw invalido(
      primeiro ? `${campo ? `${campo}: ` : ""}${primeiro.message}` : "Dados inválidos.",
      r.error.issues.map((i) => ({ campo: i.path.join("."), mensagem: i.message }))
    );
  }
  return r.data;
}

export const tratadorDeErros: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ErroHttp) {
    res.status(err.status).json({ erro: err.message, detalhes: err.detalhes });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ erro: "Dados inválidos.", detalhes: err.issues });
    return;
  }
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ erro: "JSON inválido." });
    return;
  }
  // Violação de unicidade no PostgreSQL
  const codigo = err?.code ?? err?.cause?.code;
  if (codigo === "23505") {
    res.status(409).json({ erro: "Registro duplicado." });
    return;
  }
  console.error(err);
  res.status(500).json({ erro: "Erro interno no servidor." });
};
