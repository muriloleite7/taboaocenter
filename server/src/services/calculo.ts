// Cálculo de valores das cobranças, feito SEMPRE no back-end.
import type { schema } from "../db/index.js";
import { diasEntre, hoje } from "../lib/datas.js";
import { arredondar } from "../lib/dinheiro.js";
import type { regras as regrasDe } from "./configuracoes.js";

type Cobranca = typeof schema.cobrancas.$inferSelect;
type Inquilino = typeof schema.inquilinos.$inferSelect;
type Regras = ReturnType<typeof regrasDe>;

export const STATUS_FINAIS = ["Paga", "Cancelada"];

export function subtotal(c: Pick<Cobranca, "aluguel" | "condominio" | "agua" | "luz" | "iptu">) {
  return arredondar(
    Number(c.aluguel || 0) +
      Number(c.condominio || 0) +
      Number(c.agua ?? 0) +
      Number(c.luz ?? 0) +
      Number(c.iptu ?? 0)
  );
}

/** Lista as despesas variáveis que ainda não foram lançadas. */
export function despesasPendentes(
  c: Pick<Cobranca, "agua" | "luz" | "iptu">,
  inq: Pick<Inquilino, "aguaTipo" | "luzTipo" | "iptuTipo">
) {
  const faltando: string[] = [];
  if (inq.aguaTipo === "variavel" && c.agua === null) faltando.push("Água");
  if (inq.luzTipo === "variavel" && c.luz === null) faltando.push("Luz");
  if (inq.iptuTipo === "variavel" && c.iptu === null) faltando.push("IPTU");
  return faltando;
}

/** Valor inicial de uma despesa ao criar a cobrança do mês (null = aguardando lançamento). */
export function valorInicialDespesa(tipo: string, valorFixo: number): number | null {
  if (tipo === "fixo") return arredondar(valorFixo);
  if (tipo === "variavel") return null;
  return 0; // nao_cobra
}

/** Multa e juros conforme as configurações. Não se aplica a cobranças pagas ou canceladas. */
export function encargos(c: Cobranca, r: Regras, dataRef = hoje()) {
  const base = subtotal(c);
  if (c.status === "Paga") {
    const pago = c.valorPago ?? base;
    const diferenca = arredondar(Math.max(0, pago - base));
    return { base, diasAtraso: 0, multa: diferenca, juros: 0, total: arredondar(pago) };
  }
  if (c.status === "Cancelada") return { base, diasAtraso: 0, multa: 0, juros: 0, total: base };

  const diasAtraso = Math.max(0, diasEntre(c.vencimento, dataRef));
  if (diasAtraso <= r.diasTolerancia) return { base, diasAtraso, multa: 0, juros: 0, total: base };

  const multa = r.aplicarMulta ? arredondar((base * r.multaPercentual) / 100) : 0;
  const juros = arredondar((base * r.jurosDiaPercentual * diasAtraso) / 100);
  return { base, diasAtraso, multa, juros, total: arredondar(base + multa + juros) };
}

/** Status que a cobrança deveria ter hoje (sem alterar Paga/Cancelada). */
export function statusCalculado(c: Cobranca, inq: Pick<Inquilino, "aguaTipo" | "luzTipo" | "iptuTipo">, r: Regras, dataRef = hoje()) {
  if (STATUS_FINAIS.includes(c.status)) return c.status;
  if (despesasPendentes(c, inq).length > 0) return "Despesas pendentes";
  const diasAtraso = diasEntre(c.vencimento, dataRef);
  if (diasAtraso > r.diasTolerancia) return "Atrasada";
  return "Pendente";
}
