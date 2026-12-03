// Histórico de alterações (auditoria) e logs das integrações.
import { db, schema, type Tx } from "../db/index.js";

export async function auditar(
  usuarioId: string | null | undefined,
  entidade: string,
  entidadeId: string,
  acao: string,
  detalhes?: unknown,
  tx?: Tx
) {
  await (tx ?? db).insert(schema.auditorias).values({
    usuarioId: usuarioId ?? null,
    entidade,
    entidadeId,
    acao,
    detalhes: (detalhes ?? null) as never,
  });
}

export async function logIntegracao(origem: string, acao: string, sucesso: boolean, detalhe?: unknown) {
  try {
    await db.insert(schema.logsIntegracao).values({ origem, acao, sucesso, detalhe: (detalhe ?? null) as never });
  } catch (e) {
    console.error("Falha ao gravar log de integração", e);
  }
}

/** Diferença entre dois objetos, usada no histórico de alterações. */
export function diferencas(antes: Record<string, unknown>, depois: Record<string, unknown>) {
  const mudou: Record<string, { de: unknown; para: unknown }> = {};
  for (const chave of Object.keys(depois)) {
    if (chave === "atualizadoEm") continue;
    const a = antes[chave];
    const d = depois[chave];
    if (JSON.stringify(a) !== JSON.stringify(d)) mudou[chave] = { de: a ?? null, para: d ?? null };
  }
  return mudou;
}
