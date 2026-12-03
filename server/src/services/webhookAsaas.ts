// Processa os eventos enviados pelo Asaas. Entrega "pelo menos uma vez": deduplicamos pelo id do evento.
import { eq, isNull, ne, or } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { logIntegracao } from "../lib/registro.js";
import { FORMAS_PAGAMENTO, traduzirStatusAsaas } from "./asaas.js";
import { obterConfiguracoes } from "./configuracoes.js";
import { estornarPagamentoAsaas, registrarPagamento } from "./pagamentos.js";

type EventoAsaas = {
  id: string;
  event: string;
  dateCreated?: string;
  payment?: {
    id: string;
    status?: string;
    value?: number;
    billingType?: string;
    paymentDate?: string | null;
    clientPaymentDate?: string | null;
    externalReference?: string | null;
    invoiceUrl?: string;
    bankSlipUrl?: string;
  };
};

/** Salva o evento. Retorna false se ele já tinha sido processado (duplicado). */
export async function salvarEvento(evento: EventoAsaas) {
  await db
    .insert(schema.eventosWebhook)
    .values({ id: evento.id, tipo: evento.event, payload: evento as never })
    .onConflictDoNothing();
  const [salvo] = await db.select().from(schema.eventosWebhook).where(eq(schema.eventosWebhook.id, evento.id));
  return !salvo?.processadoEm;
}

async function acharCobranca(p: NonNullable<EventoAsaas["payment"]>) {
  const [porId] = await db.select().from(schema.cobrancas).where(eq(schema.cobrancas.asaasPaymentId, p.id));
  if (porId) return porId;
  if (p.externalReference) {
    const [porRef] = await db.select().from(schema.cobrancas).where(eq(schema.cobrancas.id, p.externalReference));
    return porRef;
  }
  return undefined;
}

export async function processarEvento(evento: EventoAsaas) {
  const p = evento.payment;
  if (!p?.id) return "ignorado (sem pagamento)";

  const cob = await acharCobranca(p);
  if (!cob) {
    await logIntegracao("webhook", evento.event, false, { motivo: "cobrança não encontrada", paymentId: p.id });
    return "cobrança não encontrada";
  }

  // Mantém os dados de pagamento sincronizados
  await db
    .update(schema.cobrancas)
    .set({
      asaasPaymentId: cob.asaasPaymentId ?? p.id,
      statusAsaas: traduzirStatusAsaas(p.status),
      linkPagamento: p.invoiceUrl ?? cob.linkPagamento,
      boletoUrl: p.bankSlipUrl ?? cob.boletoUrl,
    })
    .where(eq(schema.cobrancas.id, cob.id));

  const config = await obterConfiguracoes();

  switch (evento.event) {
    case "PAYMENT_RECEIVED":
    case "PAYMENT_CONFIRMED": {
      if (!config.baixaAutomaticaWebhook) return "baixa automática desativada nas configurações";
      // Recebimento em dinheiro marcado no Asaas: se o sistema já deu baixa manual, não duplica
      if (p.status === "RECEIVED_IN_CASH" && cob.status === "Paga") return "já baixada manualmente";
      const r = await registrarPagamento({
        cobrancaId: cob.id,
        valor: Number(p.value ?? cob.valorEnviadoAsaas ?? 0),
        dataPagamento: (p.paymentDate || p.clientPaymentDate || "").slice(0, 10) || null,
        forma: p.status === "RECEIVED_IN_CASH" ? "Dinheiro" : (FORMAS_PAGAMENTO[p.billingType ?? ""] ?? "Asaas"),
        origem: "Asaas",
        chave: `asaas:${p.id}`,
        asaasPaymentId: p.id,
      });
      return r.duplicado ? "pagamento já registrado" : "pagamento registrado";
    }
    case "PAYMENT_REFUNDED":
    case "PAYMENT_RECEIVED_IN_CASH_UNDONE":
    case "PAYMENT_CHARGEBACK_REQUESTED": {
      await estornarPagamentoAsaas(cob.id, p.id);
      return "pagamento estornado";
    }
    case "PAYMENT_DELETED": {
      // A cobrança foi removida no Asaas: libera para gerar novamente, se ainda estiver em aberto
      if (cob.status !== "Paga") {
        await db
          .update(schema.cobrancas)
          .set({ asaasPaymentId: null, linkPagamento: "", pixCopiaCola: "", boletoLinhaDigitavel: "", boletoUrl: "", valorEnviadoAsaas: null })
          .where(eq(schema.cobrancas.id, cob.id));
      }
      return "cobrança removida no Asaas";
    }
    default:
      return "status atualizado";
  }
}

/** Reprocessa eventos que falharam (usado pela rotina diária). */
export async function reprocessarEventosComErro() {
  const pendentes = await db
    .select()
    .from(schema.eventosWebhook)
    .where(or(isNull(schema.eventosWebhook.processadoEm), ne(schema.eventosWebhook.erro, "")))
    .limit(50);
  let ok = 0;
  for (const ev of pendentes) {
    if (ev.processadoEm && !ev.erro) continue;
    try {
      await processarEvento(ev.payload as EventoAsaas);
      await db.update(schema.eventosWebhook).set({ processadoEm: new Date(), erro: "" }).where(eq(schema.eventosWebhook.id, ev.id));
      ok++;
    } catch (e) {
      await db.update(schema.eventosWebhook).set({ erro: (e as Error).message }).where(eq(schema.eventosWebhook.id, ev.id));
    }
  }
  return { encontrados: pendentes.length, reprocessados: ok };
}
