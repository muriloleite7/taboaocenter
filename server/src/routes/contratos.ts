import { and, desc, eq, ne, or } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db, schema, type Tx } from "../db/index.js";
import { somenteAdmin } from "../lib/auth.js";
import { booleanoCampo, dataObrig, dataOpc, dinheiroCampo, diaVencimentoCampo, textoOpc, tipoImovelCampo } from "../lib/campos.js";
import { conflito, invalido, naoEncontrado, validar } from "../lib/erros.js";
import { auditar, diferencas } from "../lib/registro.js";
import { obterConfiguracoes, regras } from "../services/configuracoes.js";
import { variaveisContrato } from "../services/notificacoes.js";
import { serializarCobranca, serializarContrato } from "../services/serializar.js";
import { linkWhatsapp, montarMensagem } from "../services/whatsapp.js";

export const rotasContratos = Router();

const garantias = ["caucao", "fiador", "seguro_fianca", "sem_garantia"] as const;

const schemaContrato = z
  .object({
    inquilinoId: z.string().min(1, "selecione um inquilino"),
    imovel: textoOpc(150),
    tipoContrato: tipoImovelCampo,
    valorAluguel: dinheiroCampo.refine((v) => v > 0, "informe um valor de aluguel válido"),
    valorCondominio: dinheiroCampo,
    diaVencimento: diaVencimentoCampo,
    dataInicio: dataObrig,
    dataFim: dataOpc,
    tipoGarantia: z.enum(garantias).default("caucao"),
    valorGarantia: dinheiroCampo,
    cobrancaAutomatica: booleanoCampo.default(true),
    reajuste: textoOpc(40).transform((v) => v || "Anual"),
    observacoes: textoOpc(3000),
  })
  .refine((d) => !d.dataFim || d.dataFim > d.dataInicio, {
    message: "a data de término precisa ser maior que a de início",
    path: ["dataFim"],
  });

/** Copia os dados do contrato ativo para o cadastro do inquilino (as telas exibem os dois). */
async function sincronizarInquilino(tx: Tx, c: typeof schema.contratos.$inferSelect) {
  await tx
    .update(schema.inquilinos)
    .set({
      imovel: c.imovel || undefined,
      tipoImovel: c.tipoContrato,
      aluguel: c.valorAluguel,
      diaVencimento: c.diaVencimento,
      dataInicio: c.dataInicio,
      dataFim: c.dataFim,
      statusContrato: "Ativo",
      dataEncerramento: null,
    })
    .where(eq(schema.inquilinos.id, c.inquilinoId));
}

rotasContratos.get("/", async (_req, res) => {
  const linhas = await db
    .select({ contrato: schema.contratos, inquilino: schema.inquilinos })
    .from(schema.contratos)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId))
    .orderBy(desc(schema.contratos.criadoEm));
  res.json(linhas.map(({ contrato, inquilino }) => serializarContrato(contrato, inquilino)));
});

rotasContratos.get("/:id", async (req, res) => {
  const id = String(req.params.id);
  const [linha] = await db
    .select({ contrato: schema.contratos, inquilino: schema.inquilinos })
    .from(schema.contratos)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId))
    .where(eq(schema.contratos.id, id));
  if (!linha) throw naoEncontrado("Contrato");
  const renovacoes = await db
    .select()
    .from(schema.contratoRenovacoes)
    .where(eq(schema.contratoRenovacoes.contratoId, id))
    .orderBy(desc(schema.contratoRenovacoes.dataRenovacao));
  const r = regras(await obterConfiguracoes());
  const cobrancas = await db
    .select()
    .from(schema.cobrancas)
    .where(
      or(
        eq(schema.cobrancas.contratoId, id),
        and(eq(schema.cobrancas.inquilinoId, linha.contrato.inquilinoId), ne(schema.cobrancas.status, "Cancelada"))
      )
    )
    .orderBy(desc(schema.cobrancas.competencia));
  const { inquilino } = linha;
  res.json({
    ...serializarContrato(linha.contrato, inquilino, renovacoes),
    inquilino: { id: inquilino.id, nome: inquilino.nome, cpf: inquilino.cpf, telefone: inquilino.telefone, email: inquilino.email, imovel: inquilino.imovel },
    cobrancas: cobrancas
      .filter((c) => !c.contratoId || c.contratoId === id)
      .map((c) => serializarCobranca(c, inquilino, r)),
  });
});

rotasContratos.post("/", somenteAdmin, async (req, res) => {
  const d = validar(schemaContrato, req.body);
  const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, d.inquilinoId));
  if (!inq) throw invalido("Inquilino não encontrado.");
  if (inq.arquivado) throw invalido("Este inquilino está arquivado.");
  const [ativo] = await db
    .select({ id: schema.contratos.id })
    .from(schema.contratos)
    .where(and(eq(schema.contratos.inquilinoId, d.inquilinoId), eq(schema.contratos.status, "Ativo")));
  if (ativo) throw conflito("Este inquilino já possui um contrato ativo. Renove ou encerre o contrato atual.");

  const contrato = await db.transaction(async (tx) => {
    const [c] = await tx
      .insert(schema.contratos)
      .values({ ...d, imovel: d.imovel || inq.imovel })
      .returning();
    await sincronizarInquilino(tx, c);
    await auditar(req.usuario!.id, "contrato", c.id, "criou", { inquilinoId: c.inquilinoId }, tx);
    return c;
  });
  res.status(201).json(serializarContrato(contrato, inq));
});

rotasContratos.put("/:id", somenteAdmin, async (req, res) => {
  const id = String(req.params.id);
  const corpo = validar(z.object({ status: textoOpc(40) }).passthrough(), req.body);
  const [antes] = await db.select().from(schema.contratos).where(eq(schema.contratos.id, id));
  if (!antes) throw naoEncontrado("Contrato");
  const d = validar(schemaContrato, { ...req.body, inquilinoId: antes.inquilinoId });
  // "Vence em breve" e "Renovação pendente" são calculados; só gravamos Ativo ou Encerrado.
  const encerrar = corpo.status === "Encerrado" && antes.status !== "Encerrado";
  const reativar = corpo.status !== "Encerrado" && antes.status === "Encerrado";
  if (reativar) {
    const [outro] = await db
      .select({ id: schema.contratos.id })
      .from(schema.contratos)
      .where(and(eq(schema.contratos.inquilinoId, antes.inquilinoId), eq(schema.contratos.status, "Ativo"), ne(schema.contratos.id, id)));
    if (outro) throw conflito("O inquilino já possui outro contrato ativo.");
  }

  const contrato = await db.transaction(async (tx) => {
    const [c] = await tx
      .update(schema.contratos)
      .set({
        ...d,
        status: encerrar ? "Encerrado" : reativar ? "Ativo" : antes.status,
        cobrancaAutomatica: encerrar ? false : d.cobrancaAutomatica,
        dataEncerramento: encerrar ? new Date() : reativar ? null : antes.dataEncerramento,
      })
      .where(eq(schema.contratos.id, id))
      .returning();
    if (c.status === "Ativo") await sincronizarInquilino(tx, c);
    if (encerrar) await encerrarInquilinoSeSemContrato(tx, c.inquilinoId);
    await auditar(req.usuario!.id, "contrato", id, encerrar ? "encerrou" : "editou", diferencas(antes, c), tx);
    return c;
  });
  res.json(serializarContrato(contrato));
});

async function encerrarInquilinoSeSemContrato(tx: Tx, inquilinoId: string) {
  const ativos = await tx
    .select({ id: schema.contratos.id })
    .from(schema.contratos)
    .where(and(eq(schema.contratos.inquilinoId, inquilinoId), eq(schema.contratos.status, "Ativo")));
  if (ativos.length === 0) {
    await tx
      .update(schema.inquilinos)
      .set({ statusContrato: "Encerrado", dataEncerramento: new Date() })
      .where(eq(schema.inquilinos.id, inquilinoId));
  }
}

rotasContratos.post("/:id/renovar", somenteAdmin, async (req, res) => {
  const id = String(req.params.id);
  const d = validar(
    z
      .object({
        novoValor: dinheiroCampo.refine((v) => v > 0, "informe um novo valor de aluguel válido"),
        novoVencimento: diaVencimentoCampo,
        novaDataInicio: dataObrig,
        novaDataFim: dataObrig,
        cobrancaAutomatica: booleanoCampo.default(true),
        reajuste: textoOpc(40).transform((v) => v || "Anual"),
        observacoes: textoOpc(3000),
      })
      .refine((x) => x.novaDataFim > x.novaDataInicio, {
        message: "a data final da renovação precisa ser maior que a data inicial",
        path: ["novaDataFim"],
      }),
    req.body
  );
  const [antes] = await db.select().from(schema.contratos).where(eq(schema.contratos.id, id));
  if (!antes) throw naoEncontrado("Contrato");
  if (antes.status === "Encerrado") {
    const [outro] = await db
      .select({ id: schema.contratos.id })
      .from(schema.contratos)
      .where(and(eq(schema.contratos.inquilinoId, antes.inquilinoId), eq(schema.contratos.status, "Ativo"), ne(schema.contratos.id, id)));
    if (outro) throw conflito("O inquilino já possui outro contrato ativo.");
  }

  const contrato = await db.transaction(async (tx) => {
    await tx.insert(schema.contratoRenovacoes).values({
      contratoId: id,
      valorAnterior: antes.valorAluguel,
      novoValor: d.novoValor,
      vencimentoAnterior: antes.diaVencimento,
      novoVencimento: d.novoVencimento,
      dataInicioAnterior: antes.dataInicio,
      dataFimAnterior: antes.dataFim,
      novaDataInicio: d.novaDataInicio,
      novaDataFim: d.novaDataFim,
      observacoes: d.observacoes,
      usuarioId: req.usuario!.id,
    });
    const [c] = await tx
      .update(schema.contratos)
      .set({
        valorAluguel: d.novoValor,
        diaVencimento: d.novoVencimento,
        dataInicio: d.novaDataInicio,
        dataFim: d.novaDataFim,
        cobrancaAutomatica: d.cobrancaAutomatica,
        reajuste: d.reajuste,
        observacoes: d.observacoes || antes.observacoes,
        status: "Ativo",
        dataEncerramento: null,
        dataUltimaRenovacao: new Date(),
      })
      .where(eq(schema.contratos.id, id))
      .returning();
    await sincronizarInquilino(tx, c);
    await tx.update(schema.inquilinos).set({ arquivado: false, dataArquivamento: null }).where(eq(schema.inquilinos.id, c.inquilinoId));
    await auditar(req.usuario!.id, "contrato", id, "renovou", { de: antes.dataFim, para: d.novaDataFim, valor: d.novoValor }, tx);
    return c;
  });
  res.json(serializarContrato(contrato));
});

rotasContratos.post("/:id/encerrar", somenteAdmin, async (req, res) => {
  const id = String(req.params.id);
  const [antes] = await db.select().from(schema.contratos).where(eq(schema.contratos.id, id));
  if (!antes) throw naoEncontrado("Contrato");
  const contrato = await db.transaction(async (tx) => {
    const [c] = await tx
      .update(schema.contratos)
      .set({ status: "Encerrado", cobrancaAutomatica: false, dataEncerramento: antes.dataEncerramento ?? new Date() })
      .where(eq(schema.contratos.id, id))
      .returning();
    await encerrarInquilinoSeSemContrato(tx, c.inquilinoId);
    await auditar(req.usuario!.id, "contrato", id, "encerrou", null, tx);
    return c;
  });
  res.json(serializarContrato(contrato));
});

// Mensagem de renovação pronta para enviar pelo WhatsApp com um clique.
rotasContratos.post("/:id/whatsapp", async (req, res) => {
  const id = String(req.params.id);
  const [linha] = await db
    .select({ contrato: schema.contratos, inquilino: schema.inquilinos })
    .from(schema.contratos)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId))
    .where(eq(schema.contratos.id, id));
  if (!linha) throw naoEncontrado("Contrato");
  if (!linha.inquilino.telefone) throw invalido("O inquilino não possui telefone cadastrado.");
  const c = await obterConfiguracoes();
  const mensagem = montarMensagem(c.mensagemRenovacao, variaveisContrato(linha.contrato, linha.inquilino, c));
  const agora = new Date();
  await db.insert(schema.notificacoes).values({
    chave: `manual:contrato:${id}:${agora.getTime()}`,
    tipo: "renovacao",
    canal: "manual",
    status: "Enviada",
    inquilinoId: linha.inquilino.id,
    contratoId: id,
    telefone: linha.inquilino.telefone,
    mensagem,
    enviadoEm: agora,
    enviadoPorId: req.usuario!.id,
  });
  res.json({ mensagem, link: linkWhatsapp(linha.inquilino.telefone, mensagem) });
});
