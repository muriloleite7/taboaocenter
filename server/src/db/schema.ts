// Estrutura do banco de dados do TaboãoCenter (PostgreSQL + Drizzle ORM).
// Valores monetários: numeric(12,2). Datas sem horário (vencimento, início/fim): date "YYYY-MM-DD".
import { randomUUID } from "node:crypto";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID());
const dinheiro = (nome: string) => numeric(nome, { precision: 12, scale: 2, mode: "number" });
const dia = (nome: string) => date(nome, { mode: "string" });
const momento = (nome: string) => timestamp(nome, { withTimezone: true, mode: "date" });
const criadoEm = () => momento("criado_em").notNull().defaultNow();
const atualizadoEm = () =>
  momento("atualizado_em")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------
// Usuários e sessões
// ---------------------------------------------------------------------------
export const usuarios = pgTable("usuarios", {
  id: id(),
  nome: text("nome").notNull(),
  email: text("email").notNull().unique(),
  senhaHash: text("senha_hash").notNull(),
  cargo: text("cargo").notNull().default("funcionario"), // admin | funcionario
  status: text("status").notNull().default("Pendente"), // Pendente | Ativo | Inativo
  ultimoLogin: momento("ultimo_login"),
  criadoEm: criadoEm(),
  atualizadoEm: atualizadoEm(),
});

export const sessoes = pgTable(
  "sessoes",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    usuarioId: text("usuario_id")
      .notNull()
      .references(() => usuarios.id, { onDelete: "cascade" }),
    expiraEm: momento("expira_em").notNull(),
    criadoEm: criadoEm(),
  },
  (t) => [index("sessoes_usuario_idx").on(t.usuarioId)]
);

// ---------------------------------------------------------------------------
// Inquilinos
// ---------------------------------------------------------------------------
export const inquilinos = pgTable(
  "inquilinos",
  {
    id: id(),
    nome: text("nome").notNull(),
    cpf: text("cpf").notNull().default(""),
    telefone: text("telefone").notNull().default(""),
    email: text("email").notNull().default(""),
    emergenciaNome: text("emergencia_nome").notNull().default(""),
    emergenciaTel: text("emergencia_tel").notNull().default(""),

    imovel: text("imovel").notNull().default(""),
    tipoImovel: text("tipo_imovel").notNull().default("Residencial"), // Residencial | Comercial
    cep: text("cep").notNull().default(""),
    rua: text("rua").notNull().default(""),
    numero: text("numero").notNull().default(""),
    bairro: text("bairro").notNull().default(""),
    cidade: text("cidade").notNull().default(""),
    uf: text("uf").notNull().default(""),

    // Dados de referência do aluguel; ficam sincronizados com o contrato ativo.
    aluguel: dinheiro("aluguel").notNull().default(0),
    diaVencimento: integer("dia_vencimento").notNull().default(10),
    dataInicio: dia("data_inicio"),
    dataFim: dia("data_fim"),

    // Despesas: nao_cobra | fixo | variavel
    aguaTipo: text("agua_tipo").notNull().default("variavel"),
    aguaValor: dinheiro("agua_valor").notNull().default(0),
    luzTipo: text("luz_tipo").notNull().default("variavel"),
    luzValor: dinheiro("luz_valor").notNull().default(0),
    iptuTipo: text("iptu_tipo").notNull().default("variavel"),
    iptuValor: dinheiro("iptu_valor").notNull().default(0),

    statusContrato: text("status_contrato").notNull().default("Ativo"), // Ativo | Encerrado
    arquivado: boolean("arquivado").notNull().default(false),
    dataEncerramento: momento("data_encerramento"),
    dataArquivamento: momento("data_arquivamento"),

    asaasCustomerId: text("asaas_customer_id"),

    criadoEm: criadoEm(),
    atualizadoEm: atualizadoEm(),
  },
  (t) => [index("inquilinos_nome_idx").on(t.nome), index("inquilinos_cpf_idx").on(t.cpf)]
);

// ---------------------------------------------------------------------------
// Contratos e renovações
// ---------------------------------------------------------------------------
export const contratos = pgTable(
  "contratos",
  {
    id: id(),
    inquilinoId: text("inquilino_id")
      .notNull()
      .references(() => inquilinos.id),
    imovel: text("imovel").notNull().default(""),
    tipoContrato: text("tipo_contrato").notNull().default("Residencial"), // Residencial | Comercial
    valorAluguel: dinheiro("valor_aluguel").notNull(),
    valorCondominio: dinheiro("valor_condominio").notNull().default(0),
    diaVencimento: integer("dia_vencimento").notNull(),
    dataInicio: dia("data_inicio").notNull(),
    dataFim: dia("data_fim"),
    tipoGarantia: text("tipo_garantia").notNull().default("caucao"),
    valorGarantia: dinheiro("valor_garantia").notNull().default(0),
    cobrancaAutomatica: boolean("cobranca_automatica").notNull().default(true),
    reajuste: text("reajuste").notNull().default("Anual"),
    status: text("status").notNull().default("Ativo"), // Ativo | Encerrado
    observacoes: text("observacoes").notNull().default(""),
    dataEncerramento: momento("data_encerramento"),
    dataUltimaRenovacao: momento("data_ultima_renovacao"),
    criadoEm: criadoEm(),
    atualizadoEm: atualizadoEm(),
  },
  (t) => [index("contratos_inquilino_idx").on(t.inquilinoId), index("contratos_status_idx").on(t.status)]
);

export const contratoRenovacoes = pgTable(
  "contrato_renovacoes",
  {
    id: id(),
    contratoId: text("contrato_id")
      .notNull()
      .references(() => contratos.id, { onDelete: "cascade" }),
    dataRenovacao: criadoEm(),
    valorAnterior: dinheiro("valor_anterior").notNull(),
    novoValor: dinheiro("novo_valor").notNull(),
    vencimentoAnterior: integer("vencimento_anterior").notNull(),
    novoVencimento: integer("novo_vencimento").notNull(),
    dataInicioAnterior: dia("data_inicio_anterior"),
    dataFimAnterior: dia("data_fim_anterior"),
    novaDataInicio: dia("nova_data_inicio").notNull(),
    novaDataFim: dia("nova_data_fim").notNull(),
    observacoes: text("observacoes").notNull().default(""),
    usuarioId: text("usuario_id"),
  },
  (t) => [index("renovacoes_contrato_idx").on(t.contratoId)]
);

// ---------------------------------------------------------------------------
// Cobranças, pagamentos e eventos do Asaas
// ---------------------------------------------------------------------------
export const cobrancas = pgTable(
  "cobrancas",
  {
    id: id(),
    inquilinoId: text("inquilino_id")
      .notNull()
      .references(() => inquilinos.id),
    contratoId: text("contrato_id").references(() => contratos.id),

    referencia: text("referencia").notNull(), // Ex.: "Maio/2026"
    competencia: dia("competencia").notNull(), // Primeiro dia do mês de referência

    aluguel: dinheiro("aluguel").notNull().default(0),
    condominio: dinheiro("condominio").notNull().default(0),
    // Despesas variáveis: null = ainda não lançada
    agua: dinheiro("agua"),
    luz: dinheiro("luz"),
    iptu: dinheiro("iptu"),

    vencimento: dia("vencimento").notNull(),
    observacao: text("observacao").notNull().default(""),

    // Pendente | Despesas pendentes | Atrasada | Paga | Cancelada
    status: text("status").notNull().default("Pendente"),

    formaPagamento: text("forma_pagamento").notNull().default("Aguardando pagamento"),
    dataPagamento: dia("data_pagamento"),
    origemPagamento: text("origem_pagamento").notNull().default("Automático"), // Automático | Manual
    valorPago: dinheiro("valor_pago"),

    plataformaPagamento: text("plataforma_pagamento").notNull().default("Asaas"),
    statusAsaas: text("status_asaas").notNull().default("Aguardando geração"),
    asaasPaymentId: text("asaas_payment_id").unique(),
    linkPagamento: text("link_pagamento").notNull().default(""),
    pixCopiaCola: text("pix_copia_cola").notNull().default(""),
    boletoLinhaDigitavel: text("boleto_linha_digitavel").notNull().default(""),
    boletoUrl: text("boleto_url").notNull().default(""),
    valorEnviadoAsaas: dinheiro("valor_enviado_asaas"),
    erroAsaas: text("erro_asaas").notNull().default(""),

    dataEnvioWhatsapp: momento("data_envio_whatsapp"),
    dataCancelamento: momento("data_cancelamento"),

    criadoEm: criadoEm(),
    atualizadoEm: atualizadoEm(),
  },
  (t) => [
    // Idempotência: uma única cobrança por inquilino e mês de referência
    uniqueIndex("cobrancas_inquilino_competencia_uq").on(t.inquilinoId, t.competencia),
    index("cobrancas_status_idx").on(t.status),
    index("cobrancas_vencimento_idx").on(t.vencimento),
  ]
);

export const pagamentos = pgTable(
  "pagamentos",
  {
    id: id(),
    cobrancaId: text("cobranca_id")
      .notNull()
      .references(() => cobrancas.id),
    valor: dinheiro("valor").notNull(),
    dataPagamento: dia("data_pagamento").notNull(),
    forma: text("forma").notNull(),
    origem: text("origem").notNull(), // Manual | Asaas
    asaasPaymentId: text("asaas_payment_id"),
    // Impede contabilizar o mesmo pagamento duas vezes ("asaas:<id>" ou "manual:<cobrancaId>")
    chave: text("chave").notNull().unique(),
    registradoPorId: text("registrado_por_id").references(() => usuarios.id),
    observacao: text("observacao").notNull().default(""),
    estornado: boolean("estornado").notNull().default(false),
    criadoEm: criadoEm(),
  },
  (t) => [index("pagamentos_cobranca_idx").on(t.cobrancaId)]
);

export const eventosWebhook = pgTable("eventos_webhook", {
  id: text("id").primaryKey(), // id do evento enviado pelo Asaas
  tipo: text("tipo").notNull(),
  payload: jsonb("payload").notNull(),
  recebidoEm: criadoEm(),
  processadoEm: momento("processado_em"),
  erro: text("erro").notNull().default(""),
});

// ---------------------------------------------------------------------------
// Notificações (WhatsApp)
// ---------------------------------------------------------------------------
export const notificacoes = pgTable(
  "notificacoes",
  {
    id: id(),
    chave: text("chave").notNull().unique(), // evita aviso duplicado, ex.: "cobranca:<id>:aviso"
    tipo: text("tipo").notNull(), // cobranca | atraso | renovacao
    canal: text("canal").notNull().default("manual"), // manual (botão wa.me) | api
    status: text("status").notNull().default("Pendente"), // Pendente | Enviada | Falha | Ignorada
    inquilinoId: text("inquilino_id")
      .notNull()
      .references(() => inquilinos.id),
    cobrancaId: text("cobranca_id").references(() => cobrancas.id),
    contratoId: text("contrato_id").references(() => contratos.id),
    telefone: text("telefone").notNull(),
    mensagem: text("mensagem").notNull(),
    tentativas: integer("tentativas").notNull().default(0),
    erro: text("erro").notNull().default(""),
    retorno: jsonb("retorno"),
    enviadoEm: momento("enviado_em"),
    enviadoPorId: text("enviado_por_id"),
    criadoEm: criadoEm(),
  },
  (t) => [index("notificacoes_status_idx").on(t.status)]
);

// ---------------------------------------------------------------------------
// Configurações, auditoria e logs
// ---------------------------------------------------------------------------
export const configuracoes = pgTable("configuracoes", {
  id: integer("id").primaryKey().default(1),
  dados: jsonb("dados").notNull(),
  atualizadoEm: atualizadoEm(),
});

export const auditorias = pgTable(
  "auditorias",
  {
    id: id(),
    usuarioId: text("usuario_id").references(() => usuarios.id),
    entidade: text("entidade").notNull(),
    entidadeId: text("entidade_id").notNull(),
    acao: text("acao").notNull(),
    detalhes: jsonb("detalhes"),
    criadoEm: criadoEm(),
  },
  (t) => [index("auditorias_entidade_idx").on(t.entidade, t.entidadeId)]
);

export const logsIntegracao = pgTable(
  "logs_integracao",
  {
    id: id(),
    origem: text("origem").notNull(), // asaas | whatsapp | rotina | webhook
    acao: text("acao").notNull(),
    sucesso: boolean("sucesso").notNull(),
    detalhe: jsonb("detalhe"),
    criadoEm: criadoEm(),
  },
  (t) => [index("logs_origem_idx").on(t.origem, t.criadoEm)]
);
