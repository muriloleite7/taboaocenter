// Relatórios em PDF (cobranças, inquilinos e contratos). Os dados vêm do banco, não do navegador.
import { desc, eq, inArray } from "drizzle-orm";
import { Router } from "express";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { db, schema } from "../db/index.js";
import { exigirPermissao } from "../lib/auth.js";
import { formatarDataBr, hoje } from "../lib/datas.js";
import { arredondar, formatarMoeda } from "../lib/dinheiro.js";
import { invalido, validar } from "../lib/erros.js";
import { obterConfiguracoes, regras } from "../services/configuracoes.js";
import { montarEndereco, serializarCobranca } from "../services/serializar.js";

export const rotasRelatorios = Router();

type Coluna = { titulo: string; largura: number; alinhar?: "left" | "right" | "center" };

const COR_TITULO = "#0f172a";
const COR_TEXTO = "#334155";
const COR_LINHA = "#e2e8f0";
const COR_CABECALHO = "#1e3a8a";

function gerarPdf(opts: {
  titulo: string;
  imobiliaria: string;
  usuario: string;
  filtros: Record<string, string>;
  colunas: Coluna[];
  linhas: string[][];
  totais?: [string, string][];
  paisagem?: boolean;
}) {
  const doc = new PDFDocument({ size: "A4", layout: opts.paisagem ? "landscape" : "portrait", margin: 36, bufferPages: true });
  const larguraUtil = doc.page.width - 72;
  const escala = larguraUtil / opts.colunas.reduce((s, c) => s + c.largura, 0);
  const colunas = opts.colunas.map((c) => ({ ...c, largura: c.largura * escala }));
  const emissao = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

  const cabecalho = () => {
    doc.fillColor(COR_CABECALHO).font("Helvetica-Bold").fontSize(15).text(opts.imobiliaria, 36, 30);
    doc.fillColor(COR_TITULO).fontSize(12).text(opts.titulo, 36, 50);
    doc.font("Helvetica").fontSize(8).fillColor(COR_TEXTO).text(`Emitido em ${emissao} por ${opts.usuario}`, 36, 30, {
      width: larguraUtil,
      align: "right",
    });
    doc.moveTo(36, 68).lineTo(36 + larguraUtil, 68).strokeColor(COR_CABECALHO).lineWidth(1).stroke();
    doc.y = 76;
  };

  const linhaTabela = (valores: string[], negrito = false, fundo?: string) => {
    doc.font(negrito ? "Helvetica-Bold" : "Helvetica").fontSize(8);
    const alturas = valores.map((v, i) => doc.heightOfString(v || "—", { width: colunas[i].largura - 6 }));
    const altura = Math.max(...alturas) + 8;
    if (doc.y + altura > doc.page.height - 50) {
      doc.addPage();
      cabecalho();
      if (!negrito) linhaTabela(colunas.map((c) => c.titulo), true, "#f1f5f9");
    }
    const y = doc.y;
    if (fundo) doc.rect(36, y, larguraUtil, altura).fill(fundo);
    let x = 36;
    valores.forEach((v, i) => {
      doc.fillColor(negrito ? COR_TITULO : COR_TEXTO).text(v || "—", x + 3, y + 4, {
        width: colunas[i].largura - 6,
        align: colunas[i].alinhar ?? "left",
      });
      x += colunas[i].largura;
    });
    doc.moveTo(36, y + altura).lineTo(36 + larguraUtil, y + altura).strokeColor(COR_LINHA).lineWidth(0.5).stroke();
    doc.y = y + altura;
  };

  cabecalho();
  const filtros = Object.entries(opts.filtros).filter(([, v]) => v && v !== "Todos");
  doc.font("Helvetica").fontSize(8.5).fillColor(COR_TEXTO);
  doc.text(
    `Filtros aplicados: ${filtros.length ? filtros.map(([k, v]) => `${k}: ${v}`).join("  •  ") : "nenhum"}   |   Registros: ${opts.linhas.length}`,
    36,
    doc.y,
    { width: larguraUtil }
  );
  doc.moveDown(0.6);

  linhaTabela(colunas.map((c) => c.titulo), true, "#f1f5f9");
  opts.linhas.forEach((l, i) => linhaTabela(l, false, i % 2 ? "#fafafa" : undefined));
  if (opts.linhas.length === 0) {
    doc.moveDown().font("Helvetica-Oblique").fontSize(9).text("Nenhum registro encontrado.", 36, doc.y, { width: larguraUtil, align: "center" });
  }

  if (opts.totais?.length) {
    doc.moveDown(0.8);
    for (const [rotulo, valor] of opts.totais) {
      doc.font("Helvetica-Bold").fontSize(9).fillColor(COR_TITULO).text(`${rotulo}: ${valor}`, 36, doc.y, { width: larguraUtil, align: "right" });
    }
  }

  // Rodapé com numeração de páginas
  const paginas = doc.bufferedPageRange();
  for (let i = 0; i < paginas.count; i++) {
    doc.switchToPage(i);
    const yRodape = doc.page.height - 30;
    doc.font("Helvetica").fontSize(7.5).fillColor("#94a3b8");
    doc.text(`${opts.imobiliaria} • Relatório gerado pelo sistema TaboãoCenter`, 36, yRodape, { width: larguraUtil, align: "left", lineBreak: false });
    doc.text(`Página ${i + 1} de ${paginas.count}`, 36, yRodape, { width: larguraUtil, align: "right", lineBreak: false });
  }
  doc.end();
  return doc;
}

const corpo = z.object({
  ids: z.array(z.string()).max(5000).optional(),
  filtros: z.record(z.string(), z.string()).optional(),
});

rotasRelatorios.post("/:tipo", async (req, res) => {
  const c = await exigirPermissao(req, "exportarRelatorios");
  const tipo = String(req.params.tipo);
  const { ids, filtros = {} } = validar(corpo, req.body ?? {});
  const usuario = req.usuario!.nome;
  let doc: PDFKit.PDFDocument;

  if (tipo === "cobrancas") {
    const r = regras(c);
    const base = db
      .select({ cob: schema.cobrancas, inq: schema.inquilinos })
      .from(schema.cobrancas)
      .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.cobrancas.inquilinoId));
    const linhasDb = await (ids ? base.where(inArray(schema.cobrancas.id, ids.length ? ids : ["-"])) : base).orderBy(desc(schema.cobrancas.vencimento));
    const lista = linhasDb.map(({ cob, inq }) => ({ ...serializarCobranca(cob, inq, r), nome: inq.nome, cpf: inq.cpf }));
    const soma = (f: (x: (typeof lista)[number]) => number) => formatarMoeda(arredondar(lista.reduce((s, x) => s + f(x), 0)));
    doc = gerarPdf({
      titulo: "Relatório de cobranças",
      imobiliaria: c.nomeImobiliaria,
      usuario,
      filtros,
      paisagem: true,
      colunas: [
        { titulo: "Inquilino", largura: 120 },
        { titulo: "CPF", largura: 70 },
        { titulo: "Referência", largura: 62 },
        { titulo: "Aluguel", largura: 58, alinhar: "right" },
        { titulo: "Água", largura: 48, alinhar: "right" },
        { titulo: "Luz", largura: 48, alinhar: "right" },
        { titulo: "IPTU", largura: 48, alinhar: "right" },
        { titulo: "Multa/Juros", largura: 55, alinhar: "right" },
        { titulo: "Total", largura: 62, alinhar: "right" },
        { titulo: "Vencimento", largura: 58 },
        { titulo: "Status", largura: 62 },
        { titulo: "Pagamento", largura: 70 },
      ],
      linhas: lista.map((x) => [
        x.nome,
        x.cpf,
        x.referencia,
        formatarMoeda(x.aluguel + x.condominio),
        x.agua === null ? "a lançar" : formatarMoeda(x.agua),
        x.luz === null ? "a lançar" : formatarMoeda(x.luz),
        x.iptu === null ? "a lançar" : formatarMoeda(x.iptu),
        formatarMoeda(x.multa + x.juros),
        formatarMoeda(x.total),
        formatarDataBr(x.vencimento),
        x.status,
        x.dataPagamento ? `${formatarDataBr(x.dataPagamento)} (${x.formaPagamento})` : "—",
      ]),
      totais: [
        ["Total geral", soma((x) => x.total)],
        ["Recebido", soma((x) => (x.status === "Paga" ? x.total : 0))],
        ["Em aberto", soma((x) => (x.status !== "Paga" ? x.total : 0))],
      ],
    });
  } else if (tipo === "inquilinos") {
    const base = db.select().from(schema.inquilinos);
    const lista = await (ids ? base.where(inArray(schema.inquilinos.id, ids.length ? ids : ["-"])) : base).orderBy(schema.inquilinos.nome);
    doc = gerarPdf({
      titulo: "Relatório de inquilinos",
      imobiliaria: c.nomeImobiliaria,
      usuario,
      filtros,
      paisagem: true,
      colunas: [
        { titulo: "Nome", largura: 120 },
        { titulo: "CPF", largura: 72 },
        { titulo: "Telefone", largura: 72 },
        { titulo: "E-mail", largura: 110 },
        { titulo: "Imóvel", largura: 80 },
        { titulo: "Tipo", largura: 60 },
        { titulo: "Endereço", largura: 140 },
        { titulo: "Aluguel", largura: 60, alinhar: "right" },
        { titulo: "Venc.", largura: 36, alinhar: "center" },
        { titulo: "Contrato", largura: 55 },
      ],
      linhas: lista.map((i) => [
        i.nome,
        i.cpf,
        i.telefone,
        i.email,
        i.imovel,
        i.tipoImovel,
        montarEndereco(i),
        formatarMoeda(i.aluguel),
        `Dia ${i.diaVencimento}`,
        i.arquivado ? "Arquivado" : i.statusContrato,
      ]),
      totais: [["Soma dos aluguéis", formatarMoeda(arredondar(lista.filter((i) => i.statusContrato !== "Encerrado").reduce((s, i) => s + i.aluguel, 0)))]],
    });
  } else if (tipo === "contratos") {
    const base = db
      .select({ ct: schema.contratos, inq: schema.inquilinos })
      .from(schema.contratos)
      .innerJoin(schema.inquilinos, eq(schema.inquilinos.id, schema.contratos.inquilinoId));
    const lista = await (ids ? base.where(inArray(schema.contratos.id, ids.length ? ids : ["-"])) : base).orderBy(desc(schema.contratos.dataInicio));
    const dataHoje = hoje();
    doc = gerarPdf({
      titulo: "Relatório de contratos",
      imobiliaria: c.nomeImobiliaria,
      usuario,
      filtros,
      paisagem: true,
      colunas: [
        { titulo: "Inquilino", largura: 130 },
        { titulo: "Imóvel", largura: 100 },
        { titulo: "Tipo", largura: 65 },
        { titulo: "Aluguel", largura: 65, alinhar: "right" },
        { titulo: "Condomínio", largura: 60, alinhar: "right" },
        { titulo: "Venc.", largura: 40, alinhar: "center" },
        { titulo: "Início", largura: 60 },
        { titulo: "Término", largura: 60 },
        { titulo: "Garantia", largura: 75 },
        { titulo: "Status", largura: 75 },
      ],
      linhas: lista.map(({ ct, inq }) => [
        inq.nome,
        ct.imovel || inq.imovel,
        ct.tipoContrato,
        formatarMoeda(ct.valorAluguel),
        formatarMoeda(ct.valorCondominio),
        `Dia ${ct.diaVencimento}`,
        formatarDataBr(ct.dataInicio),
        formatarDataBr(ct.dataFim),
        { caucao: "Caução", fiador: "Fiador", seguro_fianca: "Seguro fiança", sem_garantia: "Sem garantia" }[ct.tipoGarantia] ?? ct.tipoGarantia,
        ct.status === "Ativo" && ct.dataFim && ct.dataFim < dataHoje ? "Renovação pendente" : ct.status,
      ]),
      totais: [["Soma dos aluguéis ativos", formatarMoeda(arredondar(lista.filter(({ ct }) => ct.status === "Ativo").reduce((s, { ct }) => s + ct.valorAluguel, 0)))]],
    });
  } else {
    throw invalido("Tipo de relatório inválido.");
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="relatorio_${tipo}_${hoje()}.pdf"`);
  doc.pipe(res);
});
