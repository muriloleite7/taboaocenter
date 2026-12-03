// Dashboard, configurações, avisos (fila de WhatsApp) e rotina diária.
import { and, desc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { somenteAdmin } from "../lib/auth.js";
import { competenciaDe, diasEntre, hoje, ultimoDiaDoMes } from "../lib/datas.js";
import { arredondar } from "../lib/dinheiro.js";
import { naoEncontrado, validar } from "../lib/erros.js";
import { auditar, diferencas } from "../lib/registro.js";
import { statusCalculado } from "../services/calculo.js";
import { STATUS_EM_ABERTO } from "../services/cobrancas.js";
import {
  obterConfiguracoes,
  regras,
  salvarConfiguracoes,
  schemaConfiguracoes,
  statusIntegracoes,
} from "../services/configuracoes.js";
import { executarRotinaDiaria } from "../services/rotinaDiaria.js";
import { serializarCobranca } from "../services/serializar.js";
import { linkWhatsapp } from "../services/whatsapp.js";

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export const rotasDashboard = Router();

rotasDashboard.get("/", async (req, res) => {
  const c = await obterConfiguracoes();
  const r = regras(c);
  const dataHoje = hoje();

  const abertas = await db
    .select({ cob: schema.cobrancas, inq: schema.inquilinos })
    .from(schema.cobrancas)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
    .where(inArray(schema.cobrancas.status, STATUS_EM_ABERTO));
  const status = abertas.map(({ cob, inq }) => ({ cob, status: statusCalculado(cob, inq, r) }));

  const contratos = await db.select().from(schema.contratos).where(eq(schema.contratos.status, "Ativo"));
  const inquilinosAtivos = await db
    .select({ id: schema.inquilinos.id })
    .from(schema.inquilinos)
    .where(and(eq(schema.inquilinos.arquivado, false), ne(schema.inquilinos.statusContrato, "Encerrado")));
  const avisos = await db.select({ id: schema.notificacoes.id }).from(schema.notificacoes).where(eq(schema.notificacoes.status, "Pendente"));

  const resposta: Record<string, unknown> = {
    alugueisAtrasados: status.filter((s) => s.status === "Atrasada").length,
    vencemEm5Dias: status.filter((s) => {
      const d = diasEntre(dataHoje, s.cob.vencimento);
      return d >= 0 && d <= 5;
    }).length,
    contratosParaRenovar: contratos.filter((ct) => {
      if (!ct.dataFim) return false;
      const d = diasEntre(dataHoje, ct.dataFim);
      return d >= 0 && d <= 30;
    }).length,
    inquilinosAtivos: inquilinosAtivos.length,
    despesasPendentes: status.filter((s) => s.status === "Despesas pendentes").length,
    avisosPendentes: avisos.length,
  };

  // Informações financeiras: somente administradores
  if (req.usuario!.cargo === "admin") {
    const inicioMes = competenciaDe(dataHoje);
    const [ano, mes] = dataHoje.split("-").map(Number);
    const fimMes = `${dataHoje.slice(0, 7)}-${String(ultimoDiaDoMes(ano, mes)).padStart(2, "0")}`;
    const doMes = await db
      .select({ cob: schema.cobrancas, inq: schema.inquilinos })
      .from(schema.cobrancas)
      .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
      .where(and(gte(schema.cobrancas.vencimento, inicioMes), lte(schema.cobrancas.vencimento, fimMes), ne(schema.cobrancas.status, "Cancelada")));
    const pagosNoMes = await db
      .select({ valor: schema.pagamentos.valor })
      .from(schema.pagamentos)
      .where(and(gte(schema.pagamentos.dataPagamento, inicioMes), lte(schema.pagamentos.dataPagamento, fimMes), eq(schema.pagamentos.estornado, false)));
    const serializadas = doMes.map(({ cob, inq }) => serializarCobranca(cob, inq, r));
    resposta.financeiro = {
      recebidoNoMes: arredondar(pagosNoMes.reduce((s, p) => s + p.valor, 0)),
      previstoNoMes: arredondar(serializadas.reduce((s, x) => s + x.total, 0)),
      pendenteNoMes: arredondar(serializadas.filter((x) => x.status !== "Paga").reduce((s, x) => s + x.total, 0)),
      emAtraso: arredondar(
        abertas
          .map(({ cob, inq }) => serializarCobranca(cob, inq, r))
          .filter((x) => x.status === "Atrasada")
          .reduce((s, x) => s + x.total, 0)
      ),
    };
  }
  res.json(resposta);
});

// ---------------------------------------------------------------------------
// Configurações (somente administrador)
// ---------------------------------------------------------------------------
export const rotasConfiguracoes = Router();
rotasConfiguracoes.use(somenteAdmin);

rotasConfiguracoes.get("/", async (_req, res) => {
  res.json({ ...(await obterConfiguracoes()), ...statusIntegracoes() });
});

rotasConfiguracoes.put("/", async (req, res) => {
  const antes = await obterConfiguracoes();
  // Ignora campos calculados pelo servidor que a tela possa reenviar
  const dados = validar(schemaConfiguracoes, { ...antes, ...req.body });
  await salvarConfiguracoes(dados);
  await auditar(req.usuario!.id, "configuracoes", "1", "alterou", diferencas(antes, dados));
  res.json({ ...dados, ...statusIntegracoes() });
});

rotasConfiguracoes.get("/logs", async (_req, res) => {
  const logs = await db.select().from(schema.logsIntegracao).orderBy(desc(schema.logsIntegracao.criadoEm)).limit(100);
  res.json(logs);
});

rotasConfiguracoes.post("/executar-rotina", async (req, res) => {
  const resumo = await executarRotinaDiaria();
  await auditar(req.usuario!.id, "rotina", resumo.data, "executou_manualmente", resumo);
  res.json(resumo);
});

// ---------------------------------------------------------------------------
// Avisos (fila de WhatsApp para envio com um clique)
// ---------------------------------------------------------------------------
export const rotasAvisos = Router();

rotasAvisos.get("/", async (req, res) => {
  const status = String(req.query.status ?? "Pendente");
  const linhas = await db
    .select({ n: schema.notificacoes, inq: schema.inquilinos })
    .from(schema.notificacoes)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.notificacoes.inquilinoId))
    .where(status === "Todos" ? undefined : eq(schema.notificacoes.status, status))
    .orderBy(desc(schema.notificacoes.criadoEm))
    .limit(300);
  res.json(
    linhas.map(({ n, inq }) => ({
      id: n.id,
      tipo: n.tipo,
      canal: n.canal,
      status: n.status,
      inquilinoId: inq.id,
      inquilinoNome: inq.nome,
      imovel: inq.imovel,
      telefone: n.telefone,
      mensagem: n.mensagem,
      cobrancaId: n.cobrancaId,
      contratoId: n.contratoId,
      erro: n.erro,
      tentativas: n.tentativas,
      enviadoEm: n.enviadoEm,
      criadoEm: n.criadoEm,
      link: linkWhatsapp(n.telefone, n.mensagem),
    }))
  );
});

rotasAvisos.post("/:id/status", async (req, res) => {
  const id = String(req.params.id);
  const { status } = validar(z.object({ status: z.enum(["Enviada", "Ignorada", "Pendente"]) }), req.body);
  const [n] = await db.select().from(schema.notificacoes).where(eq(schema.notificacoes.id, id));
  if (!n) throw naoEncontrado("Aviso");
  const agora = new Date();
  await db
    .update(schema.notificacoes)
    .set({ status, enviadoEm: status === "Enviada" ? agora : null, enviadoPorId: status === "Enviada" ? req.usuario!.id : null })
    .where(eq(schema.notificacoes.id, id));
  if (status === "Enviada" && n.cobrancaId) {
    await db.update(schema.cobrancas).set({ dataEnvioWhatsapp: agora }).where(eq(schema.cobrancas.id, n.cobrancaId));
  }
  res.json({ ok: true });
});
