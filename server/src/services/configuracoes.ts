// Configurações da imobiliária: salvas no banco e usadas pelas rotinas do back-end.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { asaasConfigurado, env, whatsappApiConfigurada } from "../env.js";
import { diasDeTexto } from "../lib/datas.js";
import { numero } from "../lib/dinheiro.js";

const texto = (max = 2000) => z.string().max(max);
const dias = z.string().regex(/^\d{1,3} dias?$/, "use o formato '5 dias'");
const percentual = z
  .union([z.string(), z.number()])
  .transform((v) => String(v))
  .refine((v) => {
    const n = numero(v, NaN);
    return Number.isFinite(n) && n >= 0 && n <= 100;
  }, "percentual inválido");

export const schemaConfiguracoes = z.object({
  // Cobranças
  multaAtraso: percentual,
  jurosDia: percentual,
  diasTolerancia: z.coerce.number().int().min(0).max(60),
  aplicarMultaAutomatica: z.boolean(),

  // Pagamentos
  plataformaPagamento: z.enum(["Asaas", "Manual"]),
  formaPadraoCobranca: z.enum(["Pix e boleto", "Somente Pix", "Somente boleto", "Link de pagamento"]),
  gerarCobrancaAntes: dias,
  gerarCobrancaAutomatica: z.boolean(),
  bloquearEnvioDespesasPendentes: z.boolean(),

  // Avisos
  avisoCobrancaAntes: dias,
  avisoContratoAntes: dias,
  whatsappAutomatico: z.boolean(),
  prepararMensagemWhatsapp: z.boolean(),
  enviarAvisoAposAtraso: z.boolean(),

  // Mensagens
  mensagemCobranca: texto(),
  mensagemAtraso: texto(),
  mensagemRenovacao: texto(),

  // Dados da imobiliária
  nomeImobiliaria: texto(200),
  telefone: texto(40),
  email: texto(200),
  contaRecebimento: texto(300),

  // Asaas (ambiente e status vêm do servidor e não são editáveis)
  baixaAutomaticaWebhook: z.boolean(),
  registrarFalhasPagamento: z.boolean(),

  // Permissões
  permitirExportacaoRelatorios: z.boolean(),
  exibirNotificacoesInternas: z.boolean(),
  funcionarioPodeCancelarCobranca: z.boolean(),
  funcionarioPodeRegistrarPagamentoManual: z.boolean(),
});

export type Configuracoes = z.infer<typeof schemaConfiguracoes>;

export const configuracoesPadrao: Configuracoes = {
  multaAtraso: "2,00",
  jurosDia: "0,033",
  diasTolerancia: 0,
  aplicarMultaAutomatica: true,

  plataformaPagamento: "Asaas",
  formaPadraoCobranca: "Pix e boleto",
  gerarCobrancaAntes: "10 dias",
  gerarCobrancaAutomatica: true,
  bloquearEnvioDespesasPendentes: true,

  avisoCobrancaAntes: "5 dias",
  avisoContratoAntes: "30 dias",
  whatsappAutomatico: false,
  prepararMensagemWhatsapp: true,
  enviarAvisoAposAtraso: true,

  mensagemCobranca:
    "Olá, [nome]. Sua cobrança referente a [referencia] vence em [data]. O valor é [valor]. Acesse o pagamento por aqui: [link_pagamento]",
  mensagemAtraso:
    "Olá, [nome]. Identificamos que sua cobrança referente a [referencia] está em atraso. O valor atualizado é [valor]. Regularize pelo link: [link_pagamento]",
  mensagemRenovacao:
    "Olá, [nome]. Seu contrato do imóvel [imovel] vence em [data]. Entre em contato para conversar sobre a renovação.",

  nomeImobiliaria: "Taboão Center",
  telefone: "",
  email: "",
  contaRecebimento: "Configurada na conta Asaas da imobiliária",

  baixaAutomaticaWebhook: true,
  registrarFalhasPagamento: true,

  permitirExportacaoRelatorios: true,
  exibirNotificacoesInternas: true,
  funcionarioPodeCancelarCobranca: false,
  funcionarioPodeRegistrarPagamentoManual: true,
};

export async function obterConfiguracoes(): Promise<Configuracoes> {
  const [linha] = await db.select().from(schema.configuracoes).where(eq(schema.configuracoes.id, 1));
  if (!linha) return { ...configuracoesPadrao };
  const mesclado = { ...configuracoesPadrao, ...(linha.dados as Partial<Configuracoes>) };
  const r = schemaConfiguracoes.safeParse(mesclado);
  return r.success ? r.data : { ...configuracoesPadrao };
}

export async function salvarConfiguracoes(dados: Configuracoes) {
  await db
    .insert(schema.configuracoes)
    .values({ id: 1, dados })
    .onConflictDoUpdate({ target: schema.configuracoes.id, set: { dados } });
  return dados;
}

/** Informações calculadas pelo servidor (não editáveis pela tela). */
export function statusIntegracoes() {
  return {
    ambienteAsaas: env.asaas.ambiente === "producao" ? "Produção" : "Sandbox",
    statusIntegracaoAsaas: asaasConfigurado() ? "Conectada" : "Não conectada",
    webhookAsaasProtegido: Boolean(env.asaas.webhookToken),
    urlWebhookAsaas: `${env.urlPublica.replace(/\/$/, "")}/api/webhooks/asaas`,
    whatsappApi: whatsappApiConfigurada() ? "Conectada" : "Não conectada",
    templatesWhatsapp: {
      cobranca: Boolean(env.whatsapp.templateCobranca),
      atraso: Boolean(env.whatsapp.templateAtraso),
      renovacao: Boolean(env.whatsapp.templateRenovacao),
    },
  };
}

/** Regras numéricas já convertidas para uso nos cálculos. */
export function regras(c: Configuracoes) {
  return {
    multaPercentual: numero(c.multaAtraso),
    jurosDiaPercentual: numero(c.jurosDia),
    diasTolerancia: c.diasTolerancia,
    aplicarMulta: c.aplicarMultaAutomatica,
    diasGerarAntes: diasDeTexto(c.gerarCobrancaAntes, 10),
    diasAvisoCobranca: diasDeTexto(c.avisoCobrancaAntes, 5),
    diasAvisoContrato: diasDeTexto(c.avisoContratoAntes, 30),
  };
}
