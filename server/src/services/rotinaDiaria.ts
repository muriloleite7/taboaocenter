// Rotina diária: gera cobranças do mês, atualiza atrasos, envia ao Asaas e prepara/enviar avisos.
// Pode rodar várias vezes no mesmo dia sem duplicar nada (idempotente).
import { and, eq, inArray, ne } from "drizzle-orm";
import { db, pool, schema } from "../db/index.js";
import { asaasConfigurado } from "../env.js";
import { adicionarMeses, competenciaDe, diasEntre, hoje, vencimentoNoMes } from "../lib/datas.js";
import { logIntegracao } from "../lib/registro.js";
import { gerarNoAsaas } from "./asaas.js";
import { despesasPendentes } from "./calculo.js";
import { STATUS_EM_ABERTO, cobrancasEmAberto, criarCobrancaDoMes, prontaParaAsaas, sincronizarStatus } from "./cobrancas.js";
import { obterConfiguracoes, regras } from "./configuracoes.js";
import { criarAviso, mensagemDaCobranca, reenviarFalhas, variaveisCobranca, variaveisContrato } from "./notificacoes.js";
import { montarMensagem } from "./whatsapp.js";
import { reprocessarEventosComErro } from "./webhookAsaas.js";

const ID_TRAVA = 7_310_2026; // evita duas execuções simultâneas

export type ResumoRotina = {
  data: string;
  cobrancasCriadas: number;
  statusAtualizados: number;
  enviadasAsaas: number;
  errosAsaas: { cobrancaId: string; erro: string }[];
  avisosCriados: number;
  avisosReenviados: number;
  eventosReprocessados: number;
  ignorada?: string;
};

export async function executarRotinaDiaria(dataRef = hoje()): Promise<ResumoRotina> {
  const resumo: ResumoRotina = {
    data: dataRef,
    cobrancasCriadas: 0,
    statusAtualizados: 0,
    enviadasAsaas: 0,
    errosAsaas: [],
    avisosCriados: 0,
    avisosReenviados: 0,
    eventosReprocessados: 0,
  };

  const conexao = await pool.connect();
  try {
    const { rows } = await conexao.query("select pg_try_advisory_lock($1) as ok", [ID_TRAVA]);
    if (!rows[0]?.ok) {
      resumo.ignorada = "Rotina já está em execução";
      return resumo;
    }

    const c = await obterConfiguracoes();
    const r = regras(c);

    // 1) Gerar cobranças dos contratos ativos
    if (c.gerarCobrancaAutomatica) {
      const ativos = await db
        .select({ contrato: schema.contratos, inquilino: schema.inquilinos })
        .from(schema.contratos)
        .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId))
        .where(
          and(
            eq(schema.contratos.status, "Ativo"),
            eq(schema.contratos.cobrancaAutomatica, true),
            eq(schema.inquilinos.arquivado, false),
            ne(schema.inquilinos.statusContrato, "Encerrado")
          )
        );

      const mesAtual = competenciaDe(dataRef);
      for (const { contrato, inquilino } of ativos) {
        for (const comp of [mesAtual, adicionarMeses(mesAtual, 1)]) {
          const venc = vencimentoNoMes(comp, contrato.diaVencimento);
          if (venc < contrato.dataInicio) continue;
          if (contrato.dataFim && venc > contrato.dataFim) continue;
          // Mês seguinte só entra quando estiver dentro da antecedência configurada
          if (comp !== mesAtual && diasEntre(dataRef, venc) > r.diasGerarAntes) continue;
          const criada = await criarCobrancaDoMes(inquilino, comp, contrato, c.plataformaPagamento);
          if (criada) resumo.cobrancasCriadas++;
        }
      }
    }

    // 2) Atualizar status (atrasos e despesas pendentes)
    const abertas = await cobrancasEmAberto();
    const idsInquilinos = [...new Set(abertas.map((x) => x.inquilinoId))];
    const inquilinos = idsInquilinos.length
      ? await db.select().from(schema.inquilinos).where(inArray(schema.inquilinos.id, idsInquilinos))
      : [];
    const mapaInq = new Map(inquilinos.map((i) => [i.id, i]));

    const atualizadas: (typeof abertas)[number][] = [];
    for (const cob of abertas) {
      const inq = mapaInq.get(cob.inquilinoId)!;
      const nova = await sincronizarStatus(cob, inq, c, dataRef);
      if (nova.status !== cob.status) resumo.statusAtualizados++;
      atualizadas.push(nova);
    }

    // 3) Enviar ao Asaas as cobranças prontas
    if (asaasConfigurado() && c.plataformaPagamento === "Asaas") {
      for (let i = 0; i < atualizadas.length; i++) {
        const cob = atualizadas[i];
        const inq = mapaInq.get(cob.inquilinoId)!;
        if (!prontaParaAsaas(cob, inq, c, dataRef)) continue;
        try {
          atualizadas[i] = await gerarNoAsaas(cob, inq, c);
          resumo.enviadasAsaas++;
        } catch (e) {
          resumo.errosAsaas.push({ cobrancaId: cob.id, erro: (e as Error).message });
        }
      }
    }

    // 4) Avisos de cobrança e de atraso
    const aguardandoLink = asaasConfigurado() && c.plataformaPagamento === "Asaas";
    for (const cob of atualizadas) {
      const inq = mapaInq.get(cob.inquilinoId)!;
      const dias = diasEntre(dataRef, cob.vencimento);

      if (cob.status === "Pendente" && dias >= 0 && dias <= r.diasAvisoCobranca) {
        if (c.bloquearEnvioDespesasPendentes && despesasPendentes(cob, inq).length) continue;
        if (aguardandoLink && cob.plataformaPagamento === "Asaas" && !cob.linkPagamento) continue;
        const res = await criarAviso({
          chave: `cobranca:${cob.id}:aviso`,
          tipo: "cobranca",
          inquilino: inq,
          cobrancaId: cob.id,
          mensagem: mensagemDaCobranca(cob, inq, c, cob.status),
          variaveis: variaveisCobranca(cob, inq, c),
          config: c,
        });
        if (res === "na fila" || res === "enviada" || res === "falhou") resumo.avisosCriados++;
      }

      if (cob.status === "Atrasada" && c.enviarAvisoAposAtraso) {
        const res = await criarAviso({
          chave: `cobranca:${cob.id}:atraso`,
          tipo: "atraso",
          inquilino: inq,
          cobrancaId: cob.id,
          mensagem: mensagemDaCobranca(cob, inq, c, cob.status),
          variaveis: variaveisCobranca(cob, inq, c),
          config: c,
        });
        if (res === "na fila" || res === "enviada" || res === "falhou") resumo.avisosCriados++;
      }
    }

    // 5) Avisos de renovação de contrato
    const contratosAtivos = await db
      .select({ contrato: schema.contratos, inquilino: schema.inquilinos })
      .from(schema.contratos)
      .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId))
      .where(and(eq(schema.contratos.status, "Ativo"), eq(schema.inquilinos.arquivado, false)));
    for (const { contrato, inquilino } of contratosAtivos) {
      if (!contrato.dataFim) continue;
      const dias = diasEntre(dataRef, contrato.dataFim);
      if (dias < 0 || dias > r.diasAvisoContrato) continue;
      const v = variaveisContrato(contrato, inquilino, c);
      const res = await criarAviso({
        chave: `contrato:${contrato.id}:renovacao:${contrato.dataFim}`,
        tipo: "renovacao",
        inquilino,
        contratoId: contrato.id,
        mensagem: montarMensagem(c.mensagemRenovacao, v),
        variaveis: v,
        config: c,
      });
      if (res === "na fila" || res === "enviada" || res === "falhou") resumo.avisosCriados++;
    }

    // 6) Novas tentativas e reconciliação
    resumo.avisosReenviados = await reenviarFalhas(c);
    resumo.eventosReprocessados = (await reprocessarEventosComErro()).reprocessados;

    await logIntegracao("rotina", "rotina_diaria", resumo.errosAsaas.length === 0, resumo);
    return resumo;
  } catch (e) {
    await logIntegracao("rotina", "rotina_diaria", false, { erro: (e as Error).message });
    throw e;
  } finally {
    await conexao.query("select pg_advisory_unlock($1)", [ID_TRAVA]).catch(() => undefined);
    conexao.release();
  }
}

export { STATUS_EM_ABERTO };
