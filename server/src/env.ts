// Variáveis de ambiente. Segredos (chaves de API, tokens) ficam SOMENTE aqui, nunca no front.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Carrega server/.env em desenvolvimento (no Render as variáveis vêm do painel).
const arquivoEnv = resolve(process.cwd(), ".env");
if (existsSync(arquivoEnv)) {
  for (const linha of readFileSync(arquivoEnv, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

function texto(nome: string, padrao = "") {
  return (process.env[nome] ?? padrao).trim();
}

const ambienteAsaas = texto("ASAAS_AMBIENTE", "sandbox").toLowerCase() === "producao" ? "producao" : "sandbox";

export const env = {
  producao: texto("NODE_ENV") === "production",
  porta: Number(texto("PORT", "3333")),
  databaseUrl: texto("DATABASE_URL"),
  // Usado para montar links (ex.: webhook) e liberar CORS em desenvolvimento
  urlPublica: texto("URL_PUBLICA", "http://localhost:5173"),
  fusoHorario: texto("FUSO_HORARIO", "America/Sao_Paulo"),

  // Primeiro administrador (criado automaticamente se ainda não existir nenhum admin)
  adminEmail: texto("ADMIN_EMAIL").toLowerCase(),
  adminSenha: texto("ADMIN_SENHA"),
  adminNome: texto("ADMIN_NOME", "Administrador"),

  // Segredo exigido para disparar a rotina diária por agendador externo (GitHub Actions)
  cronSecret: texto("CRON_SECRET"),
  // Se "true", o próprio servidor executa a rotina a cada X horas enquanto estiver acordado
  rotinaInterna: texto("ROTINA_INTERNA", "true") === "true",

  asaas: {
    ambiente: ambienteAsaas as "sandbox" | "producao",
    apiKey: texto("ASAAS_API_KEY"),
    webhookToken: texto("ASAAS_WEBHOOK_TOKEN"),
    baseUrl:
      texto("ASAAS_BASE_URL") ||
      (ambienteAsaas === "producao" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3"),
  },

  whatsapp: {
    // API oficial (WhatsApp Cloud API da Meta). Sem isso, o sistema usa o botão "Enviar pelo WhatsApp".
    token: texto("WHATSAPP_TOKEN"),
    phoneNumberId: texto("WHATSAPP_PHONE_NUMBER_ID"),
    apiVersion: texto("WHATSAPP_API_VERSION", "v21.0"),
    baseUrl: texto("WHATSAPP_BASE_URL", "https://graph.facebook.com"),
    idioma: texto("WHATSAPP_TEMPLATE_IDIOMA", "pt_BR"),
    templateCobranca: texto("WHATSAPP_TEMPLATE_COBRANCA"),
    templateAtraso: texto("WHATSAPP_TEMPLATE_ATRASO"),
    templateRenovacao: texto("WHATSAPP_TEMPLATE_RENOVACAO"),
  },
};

export const asaasConfigurado = () => Boolean(env.asaas.apiKey);
export const whatsappApiConfigurada = () => Boolean(env.whatsapp.token && env.whatsapp.phoneNumberId);
