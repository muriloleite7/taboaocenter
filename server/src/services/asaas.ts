// Integração com o Asaas (https://docs.asaas.com). A chave de API fica só no servidor.
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { asaasConfigurado, env } from "../env.js";
import { hoje } from "../lib/datas.js";
import { arredondar } from "../lib/dinheiro.js";
import { logIntegracao } from "../lib/registro.js";
import { encargos, subtotal } from "./calculo.js";
import { regras, type Configuracoes } from "./configuracoes.js";

type Cobranca = typeof schema.cobrancas.$inferSelect;
type Inquilino = typeof schema.inquilinos.$inferSelect;

export class ErroAsaas extends Error {
  constructor(
    message: string,
    public status?: number,
    public resposta?: unknown
  ) {
    super(message);
  }
}

const STATUS_ASAAS: Record<string, string> = {
  PENDING: "Aguardando pagamento",
  AWAITING_RISK_ANALYSIS: "Em análise",
  CONFIRMED: "Pago (confirmado)",
  RECEIVED: "Pago",
  RECEIVED_IN_CASH: "Pago em dinheiro",
  OVERDUE: "Vencida",
  REFUND_REQUESTED: "Estorno solicitado",
  REFUND_IN_PROGRESS: "Estorno em andamento",
  REFUNDED: "Estornada",
  CHARGEBACK_REQUESTED: "Chargeback solicitado",
  CHARGEBACK_DISPUTE: "Chargeback em disputa",
  DUNNING_REQUESTED: "Negativação solicitada",
  DELETED: "Removida",
};

export const traduzirStatusAsaas = (s?: string) => (s ? (STATUS_ASAAS[s] ?? s) : "Aguardando geração");

export const FORMAS_PAGAMENTO: Record<string, string> = {
  PIX: "Pix",
  BOLETO: "Boleto",
  CREDIT_CARD: "Cartão de crédito",
  DEBIT_CARD: "Cartão de débito",
  UNDEFINED: "Pix ou boleto",
};

const somenteDigitos = (s: string) => s.replace(/\D/g, "");

async function chamar<T = any>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
  if (!asaasConfigurado()) throw new ErroAsaas("Integração com o Asaas não configurada (ASAAS_API_KEY).");
  let resposta: Response;
  try {
    resposta = await fetch(`${env.asaas.baseUrl}${caminho}`, {
      method: metodo,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "TaboaoCenter",
        access_token: env.asaas.apiKey,
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new ErroAsaas(`Não foi possível comunicar com o Asaas: ${(e as Error).message}`);
  }
  const texto = await resposta.text();
  let json: any = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = { bruto: texto };
  }
  if (!resposta.ok) {
    const msg = json?.errors?.map((e: any) => e.description).join("; ") || `HTTP ${resposta.status}`;
    throw new ErroAsaas(`Asaas recusou a operação: ${msg}`, resposta.status, json);
  }
  return json as T;
}

/** Cria (ou reaproveita) o cliente do inquilino no Asaas. */
export async function garantirCliente(inq: Inquilino): Promise<string> {
  if (inq.asaasCustomerId) return inq.asaasCustomerId;
  const cpf = somenteDigitos(inq.cpf);
  if (cpf.length !== 11 && cpf.length !== 14) {
    throw new ErroAsaas("Cadastre um CPF/CNPJ válido para o inquilino antes de gerar a cobrança no Asaas.");
  }

  const busca = await chamar<{ data: { id: string }[] }>("GET", `/customers?cpfCnpj=${cpf}&limit=1`);
  let id = busca?.data?.[0]?.id;
  if (!id) {
    const telefone = somenteDigitos(inq.telefone);
    const criado = await chamar<{ id: string }>("POST", "/customers", {
      name: inq.nome,
      cpfCnpj: cpf,
      email: inq.email || undefined,
      mobilePhone: telefone || undefined,
      externalReference: inq.id,
      // Os avisos ao inquilino são feitos pelo próprio sistema (WhatsApp)
      notificationDisabled: process.env.ASAAS_NOTIFICACOES_ASAAS !== "true",
    });
    id = criado.id;
    await logIntegracao("asaas", "criar_cliente", true, { inquilinoId: inq.id, customerId: id });
  }
  await db.update(schema.inquilinos).set({ asaasCustomerId: id }).where(eq(schema.inquilinos.id, inq.id));
  return id;
}

function tipoCobranca(c: Configuracoes) {
  if (c.formaPadraoCobranca === "Somente Pix") return "PIX";
  if (c.formaPadraoCobranca === "Somente boleto") return "BOLETO";
  return "UNDEFINED"; // o inquilino escolhe Pix ou boleto na página do Asaas
}

/** Valor e vencimento que serão enviados. Cobrança já vencida vai com o valor atualizado e vencimento hoje. */
function valoresParaEnvio(cob: Cobranca, c: Configuracoes) {
  const r = regras(c);
  const dataHoje = hoje();
  if (cob.vencimento >= dataHoje) return { valor: subtotal(cob), vencimento: cob.vencimento };
  return { valor: encargos(cob, r, dataHoje).total, vencimento: dataHoje };
}

async function buscarDadosPagamento(paymentId: string, billingType: string) {
  const dados: { pixCopiaCola?: string; boletoLinhaDigitavel?: string } = {};
  if (billingType === "PIX" || billingType === "UNDEFINED") {
    try {
      const pix = await chamar<{ payload: string }>("GET", `/payments/${paymentId}/pixQrCode`);
      dados.pixCopiaCola = pix?.payload ?? "";
    } catch (e) {
      await logIntegracao("asaas", "buscar_pix", false, { paymentId, erro: (e as Error).message });
    }
  }
  if (billingType === "BOLETO" || billingType === "UNDEFINED") {
    try {
      const boleto = await chamar<{ identificationField: string }>("GET", `/payments/${paymentId}/identificationField`);
      dados.boletoLinhaDigitavel = boleto?.identificationField ?? "";
    } catch (e) {
      await logIntegracao("asaas", "buscar_boleto", false, { paymentId, erro: (e as Error).message });
    }
  }
  return dados;
}

/** Gera a cobrança no Asaas (sem duplicar) e salva link, Pix e boleto. */
export async function gerarNoAsaas(cob: Cobranca, inq: Inquilino, c: Configuracoes) {
  if (cob.asaasPaymentId) return cob;
  if (cob.status === "Paga" || cob.status === "Cancelada") {
    throw new ErroAsaas("Cobranças pagas ou canceladas não podem ser enviadas ao Asaas.");
  }

  try {
    const customer = await garantirCliente(inq);
    const r = regras(c);
    const { valor, vencimento } = valoresParaEnvio(cob, c);
    if (valor <= 0) throw new ErroAsaas("O valor da cobrança precisa ser maior que zero.");

    // Proteção contra duplicidade: se já existe cobrança com esta referência externa, reaproveita.
    const existente = await chamar<{ data: any[] }>("GET", `/payments?externalReference=${cob.id}&limit=1`);
    let pagamento = existente?.data?.find((p) => !p.deleted);

    if (!pagamento) {
      const billingType = tipoCobranca(c);
      pagamento = await chamar("POST", "/payments", {
        customer,
        billingType,
        value: valor,
        dueDate: vencimento,
        description: `Aluguel ${cob.referencia} - ${inq.imovel || inq.nome}`.slice(0, 500),
        externalReference: cob.id,
        fine: r.aplicarMulta && r.multaPercentual > 0 ? { value: r.multaPercentual, type: "PERCENTAGE" } : undefined,
        // Asaas trabalha com juros ao mês
        interest: r.jurosDiaPercentual > 0 ? { value: arredondar(r.jurosDiaPercentual * 30) } : undefined,
      });
    }

    const extras = await buscarDadosPagamento(pagamento.id, pagamento.billingType);
    const [atualizada] = await db
      .update(schema.cobrancas)
      .set({
        asaasPaymentId: pagamento.id,
        statusAsaas: traduzirStatusAsaas(pagamento.status),
        linkPagamento: pagamento.invoiceUrl ?? "",
        boletoUrl: pagamento.bankSlipUrl ?? "",
        pixCopiaCola: extras.pixCopiaCola ?? "",
        boletoLinhaDigitavel: extras.boletoLinhaDigitavel ?? "",
        valorEnviadoAsaas: Number(pagamento.value ?? valor),
        plataformaPagamento: "Asaas",
        erroAsaas: "",
      })
      .where(eq(schema.cobrancas.id, cob.id))
      .returning();
    await logIntegracao("asaas", "gerar_cobranca", true, { cobrancaId: cob.id, paymentId: pagamento.id, valor });
    return atualizada;
  } catch (e) {
    const msg = (e as Error).message;
    await db.update(schema.cobrancas).set({ erroAsaas: msg, statusAsaas: "Erro na geração" }).where(eq(schema.cobrancas.id, cob.id));
    if (c.registrarFalhasPagamento) {
      await logIntegracao("asaas", "gerar_cobranca", false, { cobrancaId: cob.id, erro: msg, resposta: (e as ErroAsaas).resposta });
    }
    throw e;
  }
}

/** Atualiza valor/vencimento no Asaas quando a cobrança muda antes de ser paga. */
export async function atualizarNoAsaas(cob: Cobranca, c: Configuracoes) {
  if (!cob.asaasPaymentId || !asaasConfigurado()) return;
  const { valor, vencimento } = valoresParaEnvio(cob, c);
  if (cob.valorEnviadoAsaas !== null && arredondar(cob.valorEnviadoAsaas) === arredondar(valor)) return;
  try {
    const p = await chamar("PUT", `/payments/${cob.asaasPaymentId}`, { value: valor, dueDate: vencimento });
    const extras = await buscarDadosPagamento(p.id, p.billingType);
    await db
      .update(schema.cobrancas)
      .set({
        valorEnviadoAsaas: valor,
        statusAsaas: traduzirStatusAsaas(p.status),
        linkPagamento: p.invoiceUrl ?? cob.linkPagamento,
        boletoUrl: p.bankSlipUrl ?? cob.boletoUrl,
        pixCopiaCola: extras.pixCopiaCola ?? cob.pixCopiaCola,
        boletoLinhaDigitavel: extras.boletoLinhaDigitavel ?? cob.boletoLinhaDigitavel,
        erroAsaas: "",
      })
      .where(eq(schema.cobrancas.id, cob.id));
    await logIntegracao("asaas", "atualizar_cobranca", true, { cobrancaId: cob.id, valor });
  } catch (e) {
    await db.update(schema.cobrancas).set({ erroAsaas: (e as Error).message }).where(eq(schema.cobrancas.id, cob.id));
    await logIntegracao("asaas", "atualizar_cobranca", false, { cobrancaId: cob.id, erro: (e as Error).message });
  }
}

export async function cancelarNoAsaas(cob: Cobranca) {
  if (!cob.asaasPaymentId || !asaasConfigurado()) return;
  try {
    await chamar("DELETE", `/payments/${cob.asaasPaymentId}`);
    await logIntegracao("asaas", "cancelar_cobranca", true, { cobrancaId: cob.id });
  } catch (e) {
    await logIntegracao("asaas", "cancelar_cobranca", false, { cobrancaId: cob.id, erro: (e as Error).message });
    throw e;
  }
}

/** Consulta a situação atual da cobrança no Asaas (usado na reconciliação). */
export async function consultarPagamento(paymentId: string) {
  return chamar("GET", `/payments/${paymentId}`);
}

/** Informa ao Asaas que a cobrança foi paga por fora (evita que o inquilino pague duas vezes). */
export async function receberEmDinheiroNoAsaas(cob: Cobranca, dataPagamento: string, valor: number) {
  if (!cob.asaasPaymentId || !asaasConfigurado()) return;
  try {
    await chamar("POST", `/payments/${cob.asaasPaymentId}/receiveInCash`, {
      paymentDate: dataPagamento,
      value: valor,
      notifyCustomer: false,
    });
    await db.update(schema.cobrancas).set({ statusAsaas: traduzirStatusAsaas("RECEIVED_IN_CASH") }).where(eq(schema.cobrancas.id, cob.id));
    await logIntegracao("asaas", "baixa_manual", true, { cobrancaId: cob.id });
  } catch (e) {
    await logIntegracao("asaas", "baixa_manual", false, { cobrancaId: cob.id, erro: (e as Error).message });
    throw e;
  }
}
