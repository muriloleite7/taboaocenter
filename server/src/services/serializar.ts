// Converte os registros do banco no formato que as telas do front já utilizam.
import type { schema } from "../db/index.js";
import { despesasPendentes, encargos, statusCalculado, subtotal } from "./calculo.js";
import type { regras as regrasDe } from "./configuracoes.js";

type Inquilino = typeof schema.inquilinos.$inferSelect;
type Contrato = typeof schema.contratos.$inferSelect;
type Cobranca = typeof schema.cobrancas.$inferSelect;
type Renovacao = typeof schema.contratoRenovacoes.$inferSelect;
type Regras = ReturnType<typeof regrasDe>;

export function montarEndereco(i: Pick<Inquilino, "rua" | "numero" | "bairro" | "cidade" | "uf">) {
  return [i.rua, i.numero, i.bairro, i.cidade, i.uf].filter(Boolean).join(" - ");
}

/** "Adimplente" ou "Com pendência", a partir das cobranças em aberto. */
export function statusPagamentoDe(statusCobrancas: string[]) {
  if (statusCobrancas.includes("Atrasada")) return "Com pendência";
  if (statusCobrancas.includes("Despesas pendentes")) return "Despesas pendentes";
  return "Adimplente";
}

export function serializarInquilino(i: Inquilino, statusCobrancas: string[] = []) {
  return {
    id: i.id,
    nome: i.nome,
    cpf: i.cpf,
    telefone: i.telefone,
    email: i.email,
    emergenciaNome: i.emergenciaNome,
    emergenciaTel: i.emergenciaTel,
    imovel: i.imovel,
    tipoImovel: i.tipoImovel,
    endereco: montarEndereco(i),
    cep: i.cep,
    rua: i.rua,
    numero: i.numero,
    bairro: i.bairro,
    cidade: i.cidade,
    uf: i.uf,
    aluguel: i.aluguel,
    diaVencimento: i.diaVencimento,
    vencimento: i.diaVencimento,
    vencimentoTexto: `Dia ${i.diaVencimento}`,
    dataInicio: i.dataInicio ?? "",
    dataFim: i.dataFim ?? "",
    aguaTipo: i.aguaTipo,
    aguaValor: i.aguaValor,
    luzTipo: i.luzTipo,
    luzValor: i.luzValor,
    iptuTipo: i.iptuTipo,
    iptuValor: i.iptuValor,
    statusContrato: i.statusContrato,
    statusPagamento: i.statusContrato === "Encerrado" ? "Adimplente" : statusPagamentoDe(statusCobrancas),
    arquivado: i.arquivado,
    dataEncerramento: i.dataEncerramento,
    dataArquivamento: i.dataArquivamento,
    dataCadastro: i.criadoEm,
    dataAtualizacao: i.atualizadoEm,
  };
}

export function serializarRenovacao(r: Renovacao) {
  return {
    id: r.id,
    dataRenovacao: r.dataRenovacao,
    valorAnterior: r.valorAnterior,
    novoValor: r.novoValor,
    vencimentoAnterior: r.vencimentoAnterior,
    novoVencimento: r.novoVencimento,
    dataInicioAnterior: r.dataInicioAnterior ?? "",
    dataFimAnterior: r.dataFimAnterior ?? "",
    novaDataInicio: r.novaDataInicio,
    novaDataFim: r.novaDataFim,
    observacoes: r.observacoes,
  };
}

export function serializarContrato(c: Contrato, inquilino?: Pick<Inquilino, "nome"> | null, renovacoes: Renovacao[] = []) {
  return {
    id: c.id,
    inquilinoId: c.inquilinoId,
    inquilinoNome: inquilino?.nome ?? "",
    imovel: c.imovel,
    tipoContrato: c.tipoContrato,
    valorAluguel: c.valorAluguel,
    aluguel: c.valorAluguel,
    valorCondominio: c.valorCondominio,
    diaVencimento: c.diaVencimento,
    vencimento: c.diaVencimento,
    dataInicio: c.dataInicio,
    inicio: c.dataInicio,
    dataFim: c.dataFim ?? "",
    fim: c.dataFim ?? "",
    tipoGarantia: c.tipoGarantia,
    valorGarantia: c.valorGarantia,
    cobrancaAutomatica: c.cobrancaAutomatica,
    reajuste: c.reajuste,
    status: c.status,
    observacoes: c.observacoes,
    dataEncerramento: c.dataEncerramento,
    dataUltimaRenovacao: c.dataUltimaRenovacao,
    dataCriacao: c.criadoEm,
    dataAtualizacao: c.atualizadoEm,
    historicoRenovacoes: renovacoes.map(serializarRenovacao),
  };
}

export function serializarCobranca(
  c: Cobranca,
  inq: Pick<Inquilino, "aguaTipo" | "luzTipo" | "iptuTipo">,
  r: Regras
) {
  const status = statusCalculado(c, inq, r);
  const calc = encargos({ ...c, status }, r);
  return {
    id: c.id,
    inquilinoId: c.inquilinoId,
    contratoId: c.contratoId,
    referencia: c.referencia,
    competencia: c.competencia,
    aluguel: c.aluguel,
    condominio: c.condominio,
    agua: c.agua,
    luz: c.luz,
    iptu: c.iptu,
    vencimento: c.vencimento,
    observacao: c.observacao,
    subtotal: subtotal(c),
    multa: calc.multa,
    juros: calc.juros,
    diasAtraso: calc.diasAtraso,
    total: calc.total,
    status,
    despesasPendentes: despesasPendentes(c, inq),
    formaPagamento: c.formaPagamento,
    dataPagamento: c.dataPagamento ?? "",
    origemPagamento: c.origemPagamento,
    valorPago: c.valorPago,
    plataformaPagamento: c.plataformaPagamento,
    statusAsaas: c.statusAsaas,
    asaasPaymentId: c.asaasPaymentId ?? "",
    linkPagamento: c.linkPagamento,
    pixCopiaCola: c.pixCopiaCola,
    boletoLinhaDigitavel: c.boletoLinhaDigitavel,
    boletoUrl: c.boletoUrl,
    erroAsaas: c.erroAsaas,
    dataEnvioWhatsapp: c.dataEnvioWhatsapp,
    dataCancelamento: c.dataCancelamento,
    dataCriacao: c.criadoEm,
    dataAtualizacao: c.atualizadoEm,
  };
}
