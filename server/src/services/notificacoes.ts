// Criação e envio dos avisos (cobrança, atraso e renovação).
import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { whatsappApiConfigurada } from "../env.js";
import { formatarDataBr } from "../lib/datas.js";
import { formatarMoeda } from "../lib/dinheiro.js";
import { logIntegracao } from "../lib/registro.js";
import { encargos } from "./calculo.js";
import { regras, type Configuracoes } from "./configuracoes.js";
import { enviarPelaApi, montarMensagem, templateDoTipo, type VariaveisMensagem } from "./whatsapp.js";

type Cobranca = typeof schema.cobrancas.$inferSelect;
type Contrato = typeof schema.contratos.$inferSelect;
type Inquilino = typeof schema.inquilinos.$inferSelect;
type Notificacao = typeof schema.notificacoes.$inferSelect;

export function variaveisCobranca(cob: Cobranca, inq: Inquilino, c: Configuracoes): VariaveisMensagem {
  const calc = encargos(cob, regras(c));
  return {
    nome: inq.nome.split(" ")[0] || inq.nome,
    referencia: cob.referencia,
    data: formatarDataBr(cob.vencimento),
    valor: formatarMoeda(calc.total),
    link_pagamento: cob.linkPagamento,
    pix: cob.pixCopiaCola,
    imovel: inq.imovel,
    imobiliaria: c.nomeImobiliaria,
  };
}

export function variaveisContrato(ct: Contrato, inq: Inquilino, c: Configuracoes): VariaveisMensagem {
  return {
    nome: inq.nome.split(" ")[0] || inq.nome,
    data: formatarDataBr(ct.dataFim),
    imovel: ct.imovel || inq.imovel,
    imobiliaria: c.nomeImobiliaria,
  };
}

/** Mensagem pronta para a cobrança (aviso normal ou de atraso, conforme o status). */
export function mensagemDaCobranca(cob: Cobranca, inq: Inquilino, c: Configuracoes, status: string) {
  const modelo = status === "Atrasada" ? c.mensagemAtraso : c.mensagemCobranca;
  return montarMensagem(modelo, variaveisCobranca(cob, inq, c));
}

async function enviarAutomaticamente(n: Notificacao, v: VariaveisMensagem) {
  try {
    const retorno = await enviarPelaApi(n.telefone, n.tipo, v);
    await db
      .update(schema.notificacoes)
      .set({ status: "Enviada", canal: "api", enviadoEm: new Date(), tentativas: n.tentativas + 1, erro: "", retorno })
      .where(eq(schema.notificacoes.id, n.id));
    if (n.cobrancaId) {
      await db.update(schema.cobrancas).set({ dataEnvioWhatsapp: new Date() }).where(eq(schema.cobrancas.id, n.cobrancaId));
    }
    await logIntegracao("whatsapp", `enviar_${n.tipo}`, true, { notificacaoId: n.id });
    return true;
  } catch (e) {
    const tentativas = n.tentativas + 1;
    await db
      .update(schema.notificacoes)
      .set({ status: tentativas >= 3 ? "Falha" : "Pendente", canal: "api", tentativas, erro: (e as Error).message })
      .where(eq(schema.notificacoes.id, n.id));
    await logIntegracao("whatsapp", `enviar_${n.tipo}`, false, { notificacaoId: n.id, erro: (e as Error).message });
    return false;
  }
}

function podeEnviarAutomatico(c: Configuracoes, tipo: string) {
  return c.whatsappAutomatico && whatsappApiConfigurada() && Boolean(templateDoTipo(tipo));
}

/**
 * Cria o aviso uma única vez (chave única). Envia pela API quando o modo automático está ligado;
 * caso contrário, deixa na fila "Avisos" para envio com um clique.
 */
export async function criarAviso(params: {
  chave: string;
  tipo: "cobranca" | "atraso" | "renovacao";
  inquilino: Inquilino;
  cobrancaId?: string;
  contratoId?: string;
  mensagem: string;
  variaveis: VariaveisMensagem;
  config: Configuracoes;
}) {
  const { config: c } = params;
  if (!params.inquilino.telefone) return "sem telefone";
  const automatico = podeEnviarAutomatico(c, params.tipo);
  if (!automatico && !c.prepararMensagemWhatsapp) return "desativado";

  const [criada] = await db
    .insert(schema.notificacoes)
    .values({
      chave: params.chave,
      tipo: params.tipo,
      canal: automatico ? "api" : "manual",
      inquilinoId: params.inquilino.id,
      cobrancaId: params.cobrancaId ?? null,
      contratoId: params.contratoId ?? null,
      telefone: params.inquilino.telefone,
      mensagem: params.mensagem,
    })
    .onConflictDoNothing({ target: schema.notificacoes.chave })
    .returning();

  if (!criada) return "já existia";
  if (automatico) return (await enviarAutomaticamente(criada, params.variaveis)) ? "enviada" : "falhou";
  return "na fila";
}

/** Tenta novamente os envios automáticos que falharam (até 3 tentativas). */
export async function reenviarFalhas(c: Configuracoes) {
  if (!c.whatsappAutomatico || !whatsappApiConfigurada()) return 0;
  const pendentes = await db
    .select()
    .from(schema.notificacoes)
    .where(and(eq(schema.notificacoes.status, "Pendente"), eq(schema.notificacoes.canal, "api"), lt(schema.notificacoes.tentativas, 3)))
    .limit(50);
  let enviados = 0;
  for (const n of pendentes) {
    const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, n.inquilinoId));
    if (!inq) continue;
    let v: VariaveisMensagem = { nome: inq.nome.split(" ")[0] };
    if (n.cobrancaId) {
      const [cob] = await db.select().from(schema.cobrancas).where(eq(schema.cobrancas.id, n.cobrancaId));
      if (cob) v = variaveisCobranca(cob, inq, c);
    } else if (n.contratoId) {
      const [ct] = await db.select().from(schema.contratos).where(eq(schema.contratos.id, n.contratoId));
      if (ct) v = variaveisContrato(ct, inq, c);
    }
    if (await enviarAutomaticamente(n, v)) enviados++;
  }
  return enviados;
}
