// Avisos por WhatsApp.
// - Modo manual (padrão, gratuito): o sistema monta a mensagem e o funcionário clica para enviar (link wa.me).
// - Modo automático: usa a API oficial (WhatsApp Cloud API da Meta), com modelos aprovados pela Meta.
import { env, whatsappApiConfigurada } from "../env.js";

export type VariaveisMensagem = {
  nome: string;
  referencia?: string;
  data?: string;
  valor?: string;
  link_pagamento?: string;
  imovel?: string;
  pix?: string;
  imobiliaria?: string;
};

/** Substitui [nome], [referencia], [data], [valor], [link_pagamento], [imovel], [pix], [imobiliaria]. */
export function montarMensagem(modelo: string, v: VariaveisMensagem) {
  return modelo
    .replace(/\[(\w+)\]/g, (trecho, chave: string) => {
      const valor = (v as Record<string, string | undefined>)[chave];
      if (valor === undefined) return trecho;
      if (chave === "link_pagamento" && !valor) return "(link será enviado em breve)";
      return valor;
    })
    .trim();
}

/** Normaliza para o formato internacional (55 + DDD + número). */
export function normalizarTelefone(telefone: string) {
  const d = telefone.replace(/\D/g, "");
  if (!d) return "";
  if (d.length === 10 || d.length === 11) return `55${d}`;
  return d;
}

export function linkWhatsapp(telefone: string, mensagem: string) {
  return `https://wa.me/${normalizarTelefone(telefone)}?text=${encodeURIComponent(mensagem)}`;
}

export function templateDoTipo(tipo: string) {
  if (tipo === "cobranca") return env.whatsapp.templateCobranca;
  if (tipo === "atraso") return env.whatsapp.templateAtraso;
  if (tipo === "renovacao") return env.whatsapp.templateRenovacao;
  return "";
}

/** Parâmetros enviados ao modelo da Meta, nesta ordem: {{1}} nome, {{2}} referência/imóvel, {{3}} data, {{4}} valor, {{5}} link. */
export function parametrosTemplate(tipo: string, v: VariaveisMensagem) {
  if (tipo === "renovacao") return [v.nome, v.imovel ?? "", v.data ?? ""];
  return [v.nome, v.referencia ?? "", v.data ?? "", v.valor ?? "", v.link_pagamento || "-"];
}

/** Envia um modelo aprovado pela API oficial. Lança erro em caso de falha. */
export async function enviarPelaApi(telefone: string, tipo: string, v: VariaveisMensagem) {
  if (!whatsappApiConfigurada()) throw new Error("API do WhatsApp não configurada.");
  const template = templateDoTipo(tipo);
  if (!template) throw new Error(`Modelo de mensagem "${tipo}" não configurado (WHATSAPP_TEMPLATE_*).`);
  const para = normalizarTelefone(telefone);
  if (para.length < 12) throw new Error("Telefone do inquilino inválido.");

  const resposta = await fetch(`${env.whatsapp.baseUrl}/${env.whatsapp.apiVersion}/${env.whatsapp.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.whatsapp.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: para,
      type: "template",
      template: {
        name: template,
        language: { code: env.whatsapp.idioma },
        components: [
          {
            type: "body",
            parameters: parametrosTemplate(tipo, v).map((text) => ({ type: "text", text: String(text) })),
          },
        ],
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await resposta.json().catch(() => null);
  if (!resposta.ok) throw new Error(json?.error?.message ?? `HTTP ${resposta.status}`);
  return json;
}
