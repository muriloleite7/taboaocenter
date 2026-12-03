import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { somenteAdmin } from "../lib/auth.js";
import {
  cpfValido,
  dataOpc,
  dinheiroCampo,
  diaVencimentoCampo,
  textoOpc,
  tipoDespesa,
  tipoImovelCampo,
} from "../lib/campos.js";
import { hoje } from "../lib/datas.js";
import { invalido, naoEncontrado, validar } from "../lib/erros.js";
import { auditar, diferencas } from "../lib/registro.js";
import { statusCalculado } from "../services/calculo.js";
import { STATUS_EM_ABERTO, contratoAtivoDo } from "../services/cobrancas.js";
import { obterConfiguracoes, regras } from "../services/configuracoes.js";
import { serializarCobranca, serializarContrato, serializarInquilino } from "../services/serializar.js";

export const rotasInquilinos = Router();

const schemaInquilino = z
  .object({
    nome: z.string({ message: "informe o nome" }).trim().min(2, "informe o nome do inquilino").max(150),
    cpf: textoOpc(20),
    telefone: textoOpc(30),
    email: textoOpc(150).refine((v) => v === "" || z.string().email().safeParse(v).success, "e-mail inválido"),
    emergenciaNome: textoOpc(150),
    emergenciaTel: textoOpc(30),
    imovel: z.string({ message: "informe o imóvel" }).trim().min(1, "informe o imóvel vinculado").max(150),
    tipoImovel: tipoImovelCampo,
    cep: textoOpc(12),
    rua: textoOpc(200),
    numero: textoOpc(50),
    bairro: textoOpc(120),
    cidade: textoOpc(120),
    uf: textoOpc(2),
    aluguel: dinheiroCampo.refine((v) => v > 0, "informe um valor de aluguel válido"),
    diaVencimento: diaVencimentoCampo.optional(),
    vencimento: diaVencimentoCampo.optional(),
    dataInicio: dataOpc,
    dataFim: dataOpc,
    aguaTipo: tipoDespesa,
    aguaValor: dinheiroCampo,
    luzTipo: tipoDespesa,
    luzValor: dinheiroCampo,
    iptuTipo: tipoDespesa,
    iptuValor: dinheiroCampo,
  })
  .refine((d) => d.diaVencimento ?? d.vencimento, { message: "informe o dia do vencimento", path: ["diaVencimento"] })
  .refine((d) => !d.cpf || cpfValido(d.cpf), { message: "CPF inválido", path: ["cpf"] })
  .refine((d) => !d.dataInicio || !d.dataFim || d.dataFim > d.dataInicio, {
    message: "a data de fim precisa ser maior que a data de início",
    path: ["dataFim"],
  })
  .transform(({ vencimento, diaVencimento, ...resto }) => ({
    ...resto,
    diaVencimento: (diaVencimento ?? vencimento)!,
    uf: resto.uf.toUpperCase(),
  }));

/** Status das cobranças em aberto de cada inquilino (para "Adimplente" / "Com pendência"). */
async function statusAbertosPorInquilino(ids: string[]) {
  const mapa = new Map<string, string[]>();
  if (!ids.length) return mapa;
  const r = regras(await obterConfiguracoes());
  const linhas = await db
    .select({ cob: schema.cobrancas, inq: schema.inquilinos })
    .from(schema.cobrancas)
    .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId))
    .where(and(inArray(schema.cobrancas.inquilinoId, ids), inArray(schema.cobrancas.status, STATUS_EM_ABERTO)));
  for (const { cob, inq } of linhas) {
    const lista = mapa.get(cob.inquilinoId) ?? [];
    lista.push(statusCalculado(cob, inq, r));
    mapa.set(cob.inquilinoId, lista);
  }
  return mapa;
}

rotasInquilinos.get("/", async (req, res) => {
  const incluirArquivados = req.query.arquivados === "true";
  const lista = await db
    .select()
    .from(schema.inquilinos)
    .where(incluirArquivados ? undefined : eq(schema.inquilinos.arquivado, false))
    .orderBy(asc(schema.inquilinos.nome));
  const status = await statusAbertosPorInquilino(lista.map((i) => i.id));
  const busca = String(req.query.busca ?? "").trim().toLowerCase();
  const resultado = lista
    .map((i) => serializarInquilino(i, status.get(i.id)))
    .filter((i) => !busca || `${i.nome} ${i.cpf} ${i.email} ${i.telefone} ${i.imovel}`.toLowerCase().includes(busca));
  res.json(resultado);
});

rotasInquilinos.get("/:id", async (req, res) => {
  const id = String(req.params.id);
  const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, id));
  if (!inq) throw naoEncontrado("Inquilino");
  const r = regras(await obterConfiguracoes());
  const contratos = await db
    .select()
    .from(schema.contratos)
    .where(eq(schema.contratos.inquilinoId, id))
    .orderBy(desc(schema.contratos.dataInicio));
  const cobrancas = await db
    .select()
    .from(schema.cobrancas)
    .where(eq(schema.cobrancas.inquilinoId, id))
    .orderBy(desc(schema.cobrancas.competencia));
  const cobs = cobrancas.map((c) => serializarCobranca(c, inq, r));
  res.json({
    ...serializarInquilino(
      inq,
      cobs.filter((c) => STATUS_EM_ABERTO.includes(c.status)).map((c) => c.status)
    ),
    contratos: contratos.map((c) => serializarContrato(c, inq)),
    cobrancas: cobs,
  });
});

// Administradores e funcionários podem cadastrar inquilinos.
rotasInquilinos.post("/", async (req, res) => {
  const d = validar(schemaInquilino, req.body);
  const resultado = await db.transaction(async (tx) => {
    const [inq] = await tx.insert(schema.inquilinos).values(d).returning();
    // Cria o contrato ativo com os dados informados, para que as cobranças mensais sejam geradas
    const [contrato] = await tx
      .insert(schema.contratos)
      .values({
        inquilinoId: inq.id,
        imovel: inq.imovel,
        tipoContrato: inq.tipoImovel,
        valorAluguel: inq.aluguel,
        diaVencimento: inq.diaVencimento,
        dataInicio: inq.dataInicio ?? hoje(),
        dataFim: inq.dataFim,
      })
      .returning();
    if (!inq.dataInicio) await tx.update(schema.inquilinos).set({ dataInicio: contrato.dataInicio }).where(eq(schema.inquilinos.id, inq.id));
    await auditar(req.usuario!.id, "inquilino", inq.id, "criou", { nome: inq.nome, contratoId: contrato.id }, tx);
    return { ...inq, dataInicio: contrato.dataInicio };
  });
  res.status(201).json(serializarInquilino(resultado));
});

rotasInquilinos.put("/:id", async (req, res) => {
  const id = String(req.params.id);
  const d = validar(schemaInquilino, req.body);
  const [antes] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, id));
  if (!antes) throw naoEncontrado("Inquilino");

  const atualizado = await db.transaction(async (tx) => {
    const [inq] = await tx.update(schema.inquilinos).set(d).where(eq(schema.inquilinos.id, id)).returning();
    // Mantém o contrato ativo com os mesmos valores
    const contrato = await contratoAtivoDo(id);
    if (contrato) {
      await tx
        .update(schema.contratos)
        .set({
          imovel: inq.imovel,
          tipoContrato: inq.tipoImovel,
          valorAluguel: inq.aluguel,
          diaVencimento: inq.diaVencimento,
          dataInicio: inq.dataInicio ?? contrato.dataInicio,
          dataFim: inq.dataFim,
        })
        .where(eq(schema.contratos.id, contrato.id));
    }
    await auditar(req.usuario!.id, "inquilino", id, "editou", diferencas(antes, inq), tx);
    return inq;
  });
  res.json(serializarInquilino(atualizado));
});

async function encerrar(id: string, usuarioId: string, arquivar: boolean) {
  const [inq] = await db.select().from(schema.inquilinos).where(eq(schema.inquilinos.id, id));
  if (!inq) throw naoEncontrado("Inquilino");
  if (arquivar && inq.arquivado) throw invalido("Inquilino já está arquivado.");
  return db.transaction(async (tx) => {
    const agora = new Date();
    await tx
      .update(schema.contratos)
      .set({ status: "Encerrado", cobrancaAutomatica: false, dataEncerramento: agora })
      .where(and(eq(schema.contratos.inquilinoId, id), eq(schema.contratos.status, "Ativo")));
    const [atualizado] = await tx
      .update(schema.inquilinos)
      .set({
        statusContrato: "Encerrado",
        dataEncerramento: inq.dataEncerramento ?? agora,
        ...(arquivar ? { arquivado: true, dataArquivamento: agora } : {}),
      })
      .where(eq(schema.inquilinos.id, id))
      .returning();
    await auditar(usuarioId, "inquilino", id, arquivar ? "arquivou" : "encerrou_contrato", null, tx);
    return atualizado;
  });
}

rotasInquilinos.post("/:id/encerrar", somenteAdmin, async (req, res) => {
  res.json(serializarInquilino(await encerrar(String(req.params.id), req.usuario!.id, false)));
});

rotasInquilinos.post("/:id/arquivar", somenteAdmin, async (req, res) => {
  res.json(serializarInquilino(await encerrar(String(req.params.id), req.usuario!.id, true)));
});
