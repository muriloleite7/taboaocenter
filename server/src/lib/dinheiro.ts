/** Arredonda para centavos evitando erros de ponto flutuante. */
export function centavos(valor: number) {
  return Math.round((Number(valor) || 0) * 100);
}

export function arredondar(valor: number) {
  return centavos(valor) / 100;
}

/** Converte "2,50", "2.50", "R$ 1.500,00" ou number em número. */
export function numero(valor: unknown, padrao = 0): number {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : padrao;
  if (valor === null || valor === undefined) return padrao;
  let s = String(valor).trim().replace(/[R$\s%]/g, "");
  if (!s) return padrao;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : padrao;
}

export function formatarMoeda(valor: number) {
  return (Number(valor) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
