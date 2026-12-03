import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { exigirPermissao, somenteAdmin } from "../lib/auth.js";
import { dataOpc, dinheiroCampo, dinheiroOuNulo, textoOpc } from "../lib/campos.js";
import { competenciaDeReferencia, hoje } from "../lib/datas.js";
import { arredondar } from "../lib/dinheiro.js";
import { conflito, invalido, naoEncontrado, validar } from "../lib/erros.js";
import { auditar, diferencas } from "../lib/registro.js";
import {
  ErroAsaas,
  cancelarNoAsaas,
  consultarPagamento,
  FORMAS_PAGAMENTO,
  gerarNoAsaas,
  receberEmDinheiroNoAsaas,
  traduzirStatusAsaas,
} from "../services/asaas.js";
import { encargos, statusCalculado } from "../services/calculo.js";
import { aposAlterarCobranca, contratoAtivoDo, criarCobrancaDoMes } from "../services/cobrancas.js";
import { obterConfiguracoes, regras } from "../services/configuracoes.js";
import { mensagemDaCobranca } from "../services/notificacoes.js";
import { registrarPagamento } from "../services/pagamentos.js";
import { serializarCobranca } from "../services/serializar.js";
import { linkWhatsapp } from "../services/whatsapp.js";

export const rotasCobrancas = Router();

const resumoInquilino = (i: typeof schema.inquilinos.$inferSelect) => ({
  id: i.id,
  nome: i.nome,
  email: i.email,
  cpf: i.cpf,
  telefone: i.telefone,
  imovel: i.imovel,
  tipoImovel: i.tipoImovel,
});

async function carregar(id: string) {
  const [linha] = await db
    .select({ cob: schema.cobrancas, inq: schema.inquilinos })
    .from(schema.cobrancas)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
    .where(eq(schema.cobrancas.id, id));
  if (!linha) throw naoEncontrado("Cobrança");
  return linha;
}

async function respostaCompleta(id: string) {
  const { cob, inq } = await carregar(id);
  const c = await obterConfiguracoes();
  const pagamentos = await db.select().from(schema.pagamentos).where(eq(schema.pagamentos.cobrancaId, id)).orderBy(desc(schema.pagamentos.criadoEm));
  const avisos = await db.select().from(schema.notificacoes).where(eq(schema.notificacoes.cobrancaId, id)).orderBy(desc(schema.notificacoes.criadoEm));
  const historico = await db
    .select({ a: schema.auditorias, nome: schema.usuarios.nome })
    .from(schema.auditorias)
    .leftJoin(schema.usuarios, eq(schema.usuarios.id, schema.auditorias.usuarioId))
    .where(and(eq(schema.auditorias.entidade, "cobranca"), eq(schema.auditorias.entidadeId, id)))
    .orderBy(desc(schema.auditorias.criadoEm));
  return {
    ...serializarCobranca(cob, inq, regras(c)),
    inquilino: resumoInquilino(inq),
    pagamentos: pagamentos.map((p) => ({
      id: p.id,
      valor: p.valor,
      dataPagamento: p.dataPagamento,
      forma: p.forma,
      origem: p.origem,
      observacao: p.observacao,
      estornado: p.estornado,
      criadoEm: p.criadoEm,
    })),
    avisos: avisos.map((n) => ({ id: n.id, tipo: n.tipo, canal: n.canal, status: n.status, enviadoEm: n.enviadoEm, erro: n.erro, criadoEm: n.criadoEm })),
    historico: historico.map(({ a, nome }) => ({ acao: a.acao, usuario: nome ?? "Sistema", detalhes: a.detalhes, criadoEm: a.criadoEm })),
  };
}

rotasCobrancas.get("/", async (req, res) => {
  const { inquilinoId, referencia, status } = req.query as Record<string, string | undefined>;
  const incluirCanceladas = status === "Cancelada" || req.query.canceladas === "true";
  const filtros = [];
  if (inquilinoId) filtros.push(eq(schema.cobrancas.inquilinoId, inquilinoId));
  if (referencia && referencia !== "Todos") filtros.push(eq(schema.cobrancas.referencia, referencia));
  if (!incluirCanceladas) filtros.push(ne(schema.cobrancas.status, "Cancelada"));

  const linhas = await db
    .select({ cob: schema.cobrancas, inq: schema.inquilinos })
    .from(schema.cobrancas)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
    .where(filtros.length ? and(...filtros) : undefined)
    .orderBy(desc(schema.cobrancas.vencimento));

  const r = regras(await obterConfiguracoes());
  const lista = linhas
    .map(({ cob, inq }) => ({ ...serializarCobranca(cob, inq, r), inquilino: resumoInquilino(inq) }))
    .filter((c) => !status || status === "Todos" || c.status === status);
  res.json(lista);
});

rotasCobrancas.get("/:id", async (req, res) => {
  res.json(await respostaCompleta(String(req.params.id)));
});

// Lançar despesas variáveis (água, luz, IPTU): cria ou atualiza a cobrança do mês.
rotasCobrancas.post("/lancar-despesas", async (req, res) => {
  const d = validar(
    z.object({
      inquilinoId: z.string().min(1, "selecione um inquilino"),
      referencia: z.string().min(1, "informe a referência"),
      vencimento: dataOpc,
      aluguel: dinheiroOuNulo.optional(),
      agua: dinheiroOuNulo,
      luz: dinheiroOuNulo,
      iptu: dinheiroOuNulo,
      observacao: textoOpc(2000),
    }),
    req.body
  );
  const competencia = competenciaDeReferencia(d.referencia);
  if (!competencia) throw invalido("Referência mensal inválida.");
  const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, d.inquilinoId));
  if (!inq) throw invalido("Inquilino não encontrado.");

  const c = await obterConfiguracoes();
  let [cob] = await db
    .select()
    .from(schema.cobrancas)
    .where(and(eq(schema.cobrancas.inquilinoId, inq.id), eq(schema.cobrancas.competencia, competencia)));
  let criada = false;
  if (!cob) {
    const contrato = await contratoAtivoDo(inq.id);
    cob = (await criarCobrancaDoMes(inq, competencia, contrato, c.plataformaPagamento)) ?? cob;
    if (!cob) {
      [cob] = await db
        .select()
        .from(schema.cobrancas)
        .where(and(eq(schema.cobrancas.inquilinoId, inq.id), eq(schema.cobrancas.competencia, competencia)));
    }
    criada = true;
  }
  if (cob.status === "Paga") throw conflito("A cobrança deste mês já está paga e não pode ser alterada.");
  if (cob.status === "Cancelada") throw conflito("A cobrança deste mês foi cancelada.");

  const podeAlterarAluguel = req.usuario!.cargo === "admin";
  const [atualizada] = await db
    .update(schema.cobrancas)
    .set({
      agua: d.agua,
      luz: d.luz,
      iptu: d.iptu,
      observacao: d.observacao,
      vencimento: d.vencimento ?? cob.vencimento,
      ...(podeAlterarAluguel && d.aluguel !== undefined && d.aluguel !== null ? { aluguel: d.aluguel } : {}),
    })
    .where(eq(schema.cobrancas.id, cob.id))
    .returning();
  await auditar(req.usuario!.id, "cobranca", cob.id, criada ? "lancou_despesas_nova" : "lancou_despesas", diferencas(cob, atualizada));
  const aviso = await aposAlterarCobranca(cob.id, c);
  res.status(criada ? 201 : 200).json({ ...(await respostaCompleta(cob.id)), criada, aviso });
});

// Edição da cobrança. Administrador edita tudo; funcionário apenas despesas e observação.
rotasCobrancas.put("/:id", async (req, res) => {
  const id = String(req.params.id);
  const { cob } = await carregar(id);
  const d = validar(
    z.object({
      aluguel: dinheiroCampo.optional(),
      condominio: dinheiroCampo.optional(),
      agua: dinheiroOuNulo.optional(),
      luz: dinheiroOuNulo.optional(),
      iptu: dinheiroOuNulo.optional(),
      vencimento: dataOpc.optional(),
      observacao: textoOpc(2000).optional(),
    }),
    req.body
  );
  if (cob.status === "Paga" || cob.status === "Cancelada") {
    // Em cobrança encerrada só a observação pode mudar
    const [a] = await db.update(schema.cobrancas).set({ observacao: d.observacao ?? cob.observacao }).where(eq(schema.cobrancas.id, id)).returning();
    await auditar(req.usuario!.id, "cobranca", id, "editou_observacao", diferencas(cob, a));
    res.json(await respostaCompleta(id));
    return;
  }
  const admin = req.usuario!.cargo === "admin";
  const alteracoes: Partial<typeof schema.cobrancas.$inferInsert> = {};
  if (d.agua !== undefined) alteracoes.agua = d.agua;
  if (d.luz !== undefined) alteracoes.luz = d.luz;
  if (d.iptu !== undefined) alteracoes.iptu = d.iptu;
  if (d.observacao !== undefined) alteracoes.observacao = d.observacao;
  if (d.vencimento) alteracoes.vencimento = d.vencimento;
  if (admin) {
    if (d.aluguel !== undefined) alteracoes.aluguel = d.aluguel;
    if (d.condominio !== undefined) alteracoes.condominio = d.condominio;
  }
  if (Object.keys(alteracoes).length === 0) {
    res.json(await respostaCompleta(id));
    return;
  }
  const [a] = await db.update(schema.cobrancas).set(alteracoes).where(eq(schema.cobrancas.id, id)).returning();
  await auditar(req.usuario!.id, "cobranca", id, "editou", diferencas(cob, a));
  const aviso = await aposAlterarCobranca(id, await obterConfiguracoes());
  res.json({ ...(await respostaCompleta(id)), aviso });
});

rotasCobrancas.post("/:id/pagamento-manual", async (req, res) => {
  const id = String(req.params.id);
  const c = await exigirPermissao(req, "registrarPagamentoManual");
  const d = validar(
    z.object({
      valor: dinheiroOuNulo.optional(),
      dataPagamento: dataOpc,
      formaPagamento: z.enum(["Dinheiro", "Pix", "Transferência", "Boleto", "Cartão", "Depósito", "Outro"]).default("Dinheiro"),
      observacao: textoOpc(500),
    }),
    req.body
  );
  const { cob, inq } = await carregar(id);
  if (cob.status === "Paga") throw conflito("Esta cobrança já está paga.");
  if (cob.status === "Cancelada") throw conflito("Esta cobrança foi cancelada.");
  const data = d.dataPagamento ?? hoje();
  if (data > hoje()) throw invalido("A data de pagamento não pode estar no futuro.");
  const status = statusCalculado(cob, inq, regras(c));
  if (status === "Despesas pendentes") throw invalido("Lance as despesas pendentes antes de registrar o pagamento.");
  const valor = arredondar(d.valor ?? encargos({ ...cob, status }, regras(c), data).total);
  if (valor <= 0) throw invalido("Informe o valor recebido.");

  // Se já existe cobrança no Asaas, informa o recebimento para o inquilino não pagar duas vezes
  let aviso: string | undefined;
  try {
    await receberEmDinheiroNoAsaas(cob, data, valor);
  } catch (e) {
    aviso = `Pagamento registrado, mas não foi possível dar baixa no Asaas: ${(e as Error).message}. Cancele ou baixe a cobrança no painel do Asaas.`;
  }

  const r = await registrarPagamento({
    cobrancaId: id,
    valor,
    dataPagamento: data,
    forma: d.formaPagamento,
    origem: "Manual",
    chave: `manual:${id}`,
    usuarioId: req.usuario!.id,
    observacao: d.observacao,
  });
  if (r.duplicado) throw conflito("Já existe um pagamento manual registrado para esta cobrança.");
  res.json({ ...(await respostaCompleta(id)), aviso });
});

rotasCobrancas.post("/:id/cancelar", async (req, res) => {
  const id = String(req.params.id);
  await exigirPermissao(req, "cancelarCobranca");
  const { motivo } = validar(z.object({ motivo: textoOpc(500) }), req.body ?? {});
  const { cob } = await carregar(id);
  if (cob.status === "Paga") throw conflito("Cobranças pagas não podem ser canceladas.");
  if (cob.status === "Cancelada") throw conflito("Esta cobrança já está cancelada.");
  let aviso: string | undefined;
  try {
    await cancelarNoAsaas(cob);
  } catch (e) {
    aviso = `Cancelada no sistema, mas o Asaas recusou o cancelamento: ${(e as Error).message}`;
  }
  await db
    .update(schema.cobrancas)
    .set({ status: "Cancelada", dataCancelamento: new Date(), statusAsaas: cob.asaasPaymentId ? "Removida" : cob.statusAsaas })
    .where(eq(schema.cobrancas.id, id));
  await auditar(req.usuario!.id, "cobranca", id, "cancelou", { motivo });
  res.json({ ok: true, aviso });
});

rotasCobrancas.post("/:id/gerar-asaas", async (req, res) => {
  const id = String(req.params.id);
  const c = await obterConfiguracoes();
  const { cob, inq } = await carregar(id);
  const status = statusCalculado(cob, inq, regras(c));
  if (status === "Despesas pendentes" && c.bloquearEnvioDespesasPendentes) {
    throw invalido("Lance as despesas pendentes antes de gerar a cobrança (bloqueio ativo nas configurações).");
  }
  try {
    await gerarNoAsaas({ ...cob, status }, inq, c);
  } catch (e) {
    if (e instanceof ErroAsaas) throw invalido(e.message);
    throw e;
  }
  await auditar(req.usuario!.id, "cobranca", id, "gerou_no_asaas");
  res.json(await respostaCompleta(id));
});

// Reconciliação: consulta o Asaas e aplica o pagamento caso o webhook não tenha chegado.
rotasCobrancas.post("/:id/sincronizar-asaas", somenteAdmin, async (req, res) => {
  const id = String(req.params.id);
  const { cob } = await carregar(id);
  if (!cob.asaasPaymentId) throw invalido("Esta cobrança ainda não foi gerada no Asaas.");
  let p: any;
  try {
    p = await consultarPagamento(cob.asaasPaymentId);
  } catch (e) {
    throw invalido((e as Error).message);
  }
  await db
    .update(schema.cobrancas)
    .set({ statusAsaas: traduzirStatusAsaas(p.status), linkPagamento: p.invoiceUrl ?? cob.linkPagamento })
    .where(eq(schema.cobrancas.id, id));
  if (["RECEIVED", "CONFIRMED"].includes(p.status) && cob.status !== "Paga") {
    await registrarPagamento({
      cobrancaId: id,
      valor: Number(p.value),
      dataPagamento: (p.paymentDate || p.clientPaymentDate || "").slice(0, 10) || null,
      forma: FORMAS_PAGAMENTO[p.billingType] ?? "Asaas",
      origem: "Asaas",
      chave: `asaas:${p.id}`,
      asaasPaymentId: p.id,
      usuarioId: req.usuario!.id,
      observacao: "Conciliado manualmente",
    });
  }
  res.json(await respostaCompleta(id));
});

// Monta a mensagem e o link do WhatsApp para envio com um clique.
rotasCobrancas.post("/:id/whatsapp", async (req, res) => {
  const id = String(req.params.id);
  const c = await obterConfiguracoes();
  const { cob, inq } = await carregar(id);
  if (!inq.telefone) throw invalido("O inquilino não possui telefone cadastrado.");
  const status = statusCalculado(cob, inq, regras(c));
  const mensagem = mensagemDaCobranca(cob, inq, c, status);
  const agora = new Date();
  await db.insert(schema.notificacoes).values({
    chave: `manual:${id}:${agora.getTime()}`,
    tipo: status === "Atrasada" ? "atraso" : "cobranca",
    canal: "manual",
    status: "Enviada",
    inquilinoId: inq.id,
    cobrancaId: id,
    telefone: inq.telefone,
    mensagem,
    enviadoEm: agora,
    enviadoPorId: req.usuario!.id,
  });
  await db.update(schema.cobrancas).set({ dataEnvioWhatsapp: agora }).where(eq(schema.cobrancas.id, id));
  res.json({ mensagem, link: linkWhatsapp(inq.telefone, mensagem) });
});

// Usado pelo relatório de inadimplência/financeiro da Home (somente admin)
export async function resumoFinanceiro() {
  const r = regras(await obterConfiguracoes());
  const linhas = await db
    .select({ cob: schema.cobrancas, inq: schema.inquilinos })
    .from(schema.cobrancas)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
    .where(inArray(schema.cobrancas.status, ["Pendente", "Atrasada", "Despesas pendentes", "Paga"]));
  return linhas.map(({ cob, inq }) => serializarCobranca(cob, inq, r));
}
