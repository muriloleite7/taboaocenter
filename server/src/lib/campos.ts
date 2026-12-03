// Validadores reutilizáveis que aceitam os formatos enviados pelos formulários (strings vazias, "1.500,00" etc.).
import { z } from "zod";
import { normalizarData } from "./datas.js";
import { numero } from "./dinheiro.js";

export const textoOpc = (max = 300) =>
  z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? "" : String(v).trim()))
    .pipe(z.string().max(max));

export const dinheiroCampo = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v) => numero(v, 0))
  .pipe(z.number().min(0, "valor não pode ser negativo").max(10_000_000));

/** Valor monetário opcional: vazio/null vira null (ex.: despesa ainda não lançada). */
export const dinheiroOuNulo = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v) => (v === null || v === undefined || String(v).trim() === "" ? null : numero(v, NaN)))
  .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "valor inválido");

export const diaVencimentoCampo = z.coerce
  .number({ message: "informe o dia do vencimento" })
  .int()
  .min(1, "o dia de vencimento deve estar entre 1 e 31")
  .max(31, "o dia de vencimento deve estar entre 1 e 31");

export const dataOpc = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v ? String(v).trim() : ""))
  .refine((v) => v === "" || normalizarData(v) !== null, "data inválida")
  .transform((v) => (v ? normalizarData(v) : null));

export const dataObrig = z
  .string({ message: "informe a data" })
  .refine((v) => normalizarData(v) !== null, "data inválida")
  .transform((v) => normalizarData(v)!);

export const tipoDespesa = z.enum(["nao_cobra", "fixo", "variavel"]).default("variavel");
export const tipoImovelCampo = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (String(v ?? "").toLowerCase().startsWith("com") ? "Comercial" : "Residencial"));

export const booleanoCampo = z
  .union([z.boolean(), z.string(), z.null()])
  .optional()
  .transform((v) => v === true || v === "true" || v === "Sim" || v === "sim");

export function cpfValido(cpf: string) {
  const d = cpf.replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const calc = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}
