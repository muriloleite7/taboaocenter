// Rotas públicas protegidas por segredo: webhook do Asaas e disparo da rotina diária.
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { Router } from "express";
import { db, schema } from "../db/index.js";
import { env } from "../env.js";
import { ErroHttp } from "../lib/erros.js";
import { logIntegracao } from "../lib/registro.js";
import { executarRotinaDiaria } from "../services/rotinaDiaria.js";
import { processarEvento, salvarEvento } from "../services/webhookAsaas.js";

export const rotasIntegracoes = Router();

function segredoConfere(recebido: unknown, esperado: string) {
  if (!esperado || typeof recebido !== "string") return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

rotasIntegracoes.post("/webhooks/asaas", async (req, res) => {
  if (!segredoConfere(req.get("asaas-access-token"), env.asaas.webhookToken)) {
    await logIntegracao("webhook", "token_invalido", false, { ip: req.ip });
    throw new ErroHttp(401, "Token do webhook inválido.");
  }
  const evento = req.body;
  if (!evento?.id || !evento?.event) throw new ErroHttp(400, "Evento inválido.");

  const novo = await salvarEvento(evento);
  if (!novo) {
    res.json({ ok: true, duplicado: true });
    return;
  }
  try {
    const resultado = await processarEvento(evento);
    await db.update(schema.eventosWebhook).set({ processadoEm: new Date(), erro: "" }).where(eq(schema.eventosWebhook.id, evento.id));
    await logIntegracao("webhook", evento.event, true, { eventoId: evento.id, resultado });
    res.json({ ok: true, resultado });
  } catch (e) {
    // O evento fica salvo com o erro e é reprocessado pela rotina diária (reconciliação)
    await db.update(schema.eventosWebhook).set({ erro: (e as Error).message }).where(eq(schema.eventosWebhook.id, evento.id));
    await logIntegracao("webhook", evento.event, false, { eventoId: evento.id, erro: (e as Error).message });
    res.json({ ok: true, reprocessar: true });
  }
});

// Chamado pelo agendador (GitHub Actions) uma vez por dia. Exige o cabeçalho x-cron-secret.
rotasIntegracoes.post("/rotinas/diaria", async (req, res) => {
  if (!segredoConfere(req.get("x-cron-secret"), env.cronSecret)) throw new ErroHttp(401, "Não autorizado.");
  res.json(await executarRotinaDiaria());
});
