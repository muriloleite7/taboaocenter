// Regras compartilhadas de criação e atualização de cobranças.
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { asaasConfigurado } from "../env.js";
import { diasEntre, hoje, referenciaDe, vencimentoNoMes } from "../lib/datas.js";
import { atualizarNoAsaas, gerarNoAsaas } from "./asaas.js";
import { despesasPendentes, statusCalculado, valorInicialDespesa } from "./calculo.js";
import { regras, type Configuracoes } from "./configuracoes.js";

type Contrato = typeof schema.contratos.$inferSelect;
type Inquilino = typeof schema.inquilinos.$inferSelect;
type Cobranca = typeof schema.cobrancas.$inferSelect;

export const STATUS_EM_ABERTO = ["Pendente", "Atrasada", "Despesas pendentes"];

/** Contrato ativo mais recente do inquilino (ou undefined). */
export async function contratoAtivoDo(inquilinoId: string) {
  const lista = await db
    .select()
    .from(schema.contratos)
    .where(and(eq(schema.contratos.inquilinoId, inquilinoId), eq(schema.contratos.status, "Ativo")));
  return lista.sort((a, b) => (a.dataInicio < b.dataInicio ? 1 : -1))[0];
}

/**
 * Cria a cobrança do mês, se ainda não existir. Idempotente graças ao índice único
 * (inquilino + competência): rodar duas vezes nunca gera duas cobranças.
 */
export async function criarCobrancaDoMes(inq: Inquilino, competencia: string, contrato?: Contrato | null, plataforma = "Asaas") {
  const dia = contrato?.diaVencimento ?? inq.diaVencimento;
  const base = {
    agua: valorInicialDespesa(inq.aguaTipo, inq.aguaValor),
    luz: valorInicialDespesa(inq.luzTipo, inq.luzValor),
    iptu: valorInicialDespesa(inq.iptuTipo, inq.iptuValor),
  };
  const [criada] = await db
    .insert(schema.cobrancas)
    .values({
      inquilinoId: inq.id,
      contratoId: contrato?.id ?? null,
      referencia: referenciaDe(competencia),
      competencia,
      aluguel: contrato?.valorAluguel ?? inq.aluguel,
      condominio: contrato?.valorCondominio ?? 0,
      ...base,
      vencimento: vencimentoNoMes(competencia, dia),
      status: despesasPendentes(base, inq).length ? "Despesas pendentes" : "Pendente",
      plataformaPagamento: plataforma,
      statusAsaas: plataforma === "Asaas" ? "Aguardando geração" : "Não utilizado",
    })
    .onConflictDoNothing()
    .returning();
  return criada; // undefined = já existia
}

/** Salva no banco o status calculado (ex.: Pendente -> Atrasada). */
export async function sincronizarStatus(cob: Cobranca, inq: Inquilino, c: Configuracoes, dataRef = hoje()) {
  const novo = statusCalculado(cob, inq, regras(c), dataRef);
  if (novo !== cob.status) {
    await db.update(schema.cobrancas).set({ status: novo }).where(eq(schema.cobrancas.id, cob.id));
    return { ...cob, status: novo };
  }
  return cob;
}

/** A cobrança pode ser enviada ao Asaas agora? */
export function prontaParaAsaas(cob: Cobranca, inq: Inquilino, c: Configuracoes, dataRef = hoje()) {
  if (c.plataformaPagamento !== "Asaas" || !asaasConfigurado()) return false;
  if (cob.plataformaPagamento !== "Asaas" || cob.asaasPaymentId) return false;
  if (!STATUS_EM_ABERTO.includes(cob.status)) return false;
  if (c.bloquearEnvioDespesasPendentes && despesasPendentes(cob, inq).length > 0) return false;
  return diasEntre(dataRef, cob.vencimento) <= regras(c).diasGerarAntes;
}

/** Depois de editar uma cobrança: atualiza status e mantém o Asaas em dia. Retorna aviso, se houver. */
export async function aposAlterarCobranca(cobrancaId: string, c: Configuracoes): Promise<string | undefined> {
  const [cob] = await db.select().from(schema.cobrancas).where(eq(schema.cobrancas.id, cobrancaId));
  const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, cob.inquilinoId));
  const atual = await sincronizarStatus(cob, inq, c);
  if (!STATUS_EM_ABERTO.includes(atual.status)) return;
  if (atual.asaasPaymentId) {
    await atualizarNoAsaas(atual, c);
    return;
  }
  if (prontaParaAsaas(atual, inq, c)) {
    try {
      await gerarNoAsaas(atual, inq, c);
    } catch (e) {
      return `Cobrança salva, mas não foi possível gerar no Asaas: ${(e as Error).message}`;
    }
  }
}

export async function cobrancasEmAberto() {
  return db.select().from(schema.cobrancas).where(inArray(schema.cobrancas.status, STATUS_EM_ABERTO));
}
