// Registro de pagamentos (manual ou via Asaas) sem contabilizar o mesmo pagamento duas vezes.
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { hoje } from "../lib/datas.js";
import { arredondar } from "../lib/dinheiro.js";
import { auditar, logIntegracao } from "../lib/registro.js";

type DadosPagamento = {
  cobrancaId: string;
  valor: number;
  dataPagamento?: string | null;
  forma: string;
  origem: "Manual" | "Asaas";
  chave: string;
  asaasPaymentId?: string | null;
  usuarioId?: string | null;
  observacao?: string;
};

export type ResultadoPagamento = { registrado: boolean; duplicado: boolean; jaEstavaPaga: boolean };

export async function registrarPagamento(d: DadosPagamento): Promise<ResultadoPagamento> {
  return db.transaction(async (tx) => {
    // Trava a linha da cobrança para evitar duas baixas simultâneas
    const [cob] = await tx.select().from(schema.cobrancas).where(eq(schema.cobrancas.id, d.cobrancaId)).for("update");
    if (!cob) throw new Error("Cobrança não encontrada");

    const jaEstavaPaga = cob.status === "Paga";
    const data = d.dataPagamento || hoje();

    const inseridos = await tx
      .insert(schema.pagamentos)
      .values({
        cobrancaId: d.cobrancaId,
        valor: arredondar(d.valor),
        dataPagamento: data,
        forma: d.forma,
        origem: d.origem,
        chave: d.chave,
        asaasPaymentId: d.asaasPaymentId ?? null,
        registradoPorId: d.usuarioId ?? null,
        observacao: jaEstavaPaga
          ? `${d.observacao ?? ""} ATENÇÃO: cobrança já estava paga — verificar duplicidade/estorno.`.trim()
          : (d.observacao ?? ""),
      })
      .onConflictDoNothing({ target: schema.pagamentos.chave })
      .returning({ id: schema.pagamentos.id });

    if (inseridos.length === 0) return { registrado: false, duplicado: true, jaEstavaPaga };

    if (jaEstavaPaga) {
      await logIntegracao("pagamentos", "pagamento_em_duplicidade", false, {
        cobrancaId: d.cobrancaId,
        chave: d.chave,
        valor: d.valor,
      });
      return { registrado: true, duplicado: false, jaEstavaPaga };
    }

    await tx
      .update(schema.cobrancas)
      .set({
        status: "Paga",
        dataPagamento: data,
        valorPago: arredondar(d.valor),
        formaPagamento: d.forma,
        origemPagamento: d.origem === "Manual" ? "Manual" : "Automático",
      })
      .where(eq(schema.cobrancas.id, d.cobrancaId));

    await auditar(
      d.usuarioId,
      "cobranca",
      d.cobrancaId,
      d.origem === "Manual" ? "pagamento_manual" : "pagamento_asaas",
      { valor: d.valor, data, forma: d.forma },
      tx
    );
    return { registrado: true, duplicado: false, jaEstavaPaga };
  });
}

/** Marca pagamentos como estornados e reabre a cobrança. */
export async function estornarPagamentoAsaas(cobrancaId: string, asaasPaymentId: string) {
  await db.transaction(async (tx) => {
    await tx
      .update(schema.pagamentos)
      .set({ estornado: true })
      .where(and(eq(schema.pagamentos.cobrancaId, cobrancaId), eq(schema.pagamentos.asaasPaymentId, asaasPaymentId)));
    await tx
      .update(schema.cobrancas)
      .set({ status: "Pendente", dataPagamento: null, valorPago: null, formaPagamento: "Aguardando pagamento" })
      .where(and(eq(schema.cobrancas.id, cobrancaId), eq(schema.cobrancas.status, "Paga")));
    await auditar(null, "cobranca", cobrancaId, "pagamento_estornado", { asaasPaymentId }, tx);
  });
}
