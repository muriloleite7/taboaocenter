// Utilitários de data. Datas de negócio são strings "YYYY-MM-DD" no fuso da imobiliária.
import { env } from "../env.js";

export const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

/** Data de hoje (YYYY-MM-DD) no fuso configurado. */
export function hoje(agora = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: env.fusoHorario,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
  return partes; // en-CA já formata como YYYY-MM-DD
}

export function ehDataValida(data: string | null | undefined): data is string {
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return false;
  const [a, m, d] = data.split("-").map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Aceita "YYYY-MM-DD", ISO completo ou "DD/MM/YYYY" e devolve "YYYY-MM-DD" (ou null). */
export function normalizarData(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const s = String(valor).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = s.slice(0, 10);
    return ehDataValida(d) ? d : null;
  }
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) {
    const d = `${br[3]}-${br[2]}-${br[1]}`;
    return ehDataValida(d) ? d : null;
  }
  return null;
}

function paraUtc(data: string) {
  const [a, m, d] = data.split("-").map(Number);
  return Date.UTC(a, m - 1, d);
}

function deUtc(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function somarDias(data: string, dias: number) {
  return deUtc(paraUtc(data) + dias * 86_400_000);
}

/** Diferença em dias (b - a). */
export function diasEntre(a: string, b: string) {
  return Math.round((paraUtc(b) - paraUtc(a)) / 86_400_000);
}

export function ultimoDiaDoMes(ano: number, mes1a12: number) {
  return new Date(Date.UTC(ano, mes1a12, 0)).getUTCDate();
}

/** Primeiro dia do mês (competência) a partir de ano/mês. */
export function competencia(ano: number, mes1a12: number) {
  return `${ano}-${String(mes1a12).padStart(2, "0")}-01`;
}

/** "Maio/2026" a partir de uma competência "2026-05-01". */
export function referenciaDe(competenciaData: string) {
  const [a, m] = competenciaData.split("-").map(Number);
  return `${MESES[m - 1]}/${a}`;
}

/** Converte "Maio/2026" (ou "05/2026", "2026-05") em competência "2026-05-01". */
export function competenciaDeReferencia(referencia: string): string | null {
  const s = referencia.trim();
  const nome = s.match(/^([A-Za-zÀ-ÿ]+)\s*\/\s*(\d{4})$/);
  if (nome) {
    const idx = MESES.findIndex((m) => m.toLowerCase() === nome[1].toLowerCase());
    if (idx >= 0) return competencia(Number(nome[2]), idx + 1);
  }
  const num = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (num && Number(num[1]) >= 1 && Number(num[1]) <= 12) return competencia(Number(num[2]), Number(num[1]));
  const iso = s.match(/^(\d{4})-(\d{2})/);
  if (iso && Number(iso[2]) >= 1 && Number(iso[2]) <= 12) return competencia(Number(iso[1]), Number(iso[2]));
  return null;
}

/** Data de vencimento num mês, ajustando dia 29/30/31 para o último dia em meses curtos. */
export function vencimentoNoMes(competenciaData: string, diaVencimento: number) {
  const [a, m] = competenciaData.split("-").map(Number);
  const dia = Math.min(Math.max(1, diaVencimento), ultimoDiaDoMes(a, m));
  return `${a}-${String(m).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

export function adicionarMeses(competenciaData: string, meses: number) {
  const [a, m] = competenciaData.split("-").map(Number);
  const total = a * 12 + (m - 1) + meses;
  return competencia(Math.floor(total / 12), (total % 12) + 1);
}

export function competenciaDe(data: string) {
  return `${data.slice(0, 7)}-01`;
}

export function formatarDataBr(data: string | null | undefined) {
  if (!data) return "—";
  const [a, m, d] = data.slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
}

/** Extrai um número de dias de textos como "5 dias". */
export function diasDeTexto(valor: unknown, padrao: number) {
  const n = parseInt(String(valor ?? ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : padrao;
}
