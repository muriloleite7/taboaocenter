import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { pool } from "./db/index.js";
import { env } from "./env.js";
import { autenticado } from "./lib/auth.js";
import { ErroHttp, tratadorDeErros } from "./lib/erros.js";
import { rotasAuth } from "./routes/auth.js";
import { rotasCobrancas } from "./routes/cobrancas.js";
import { rotasContratos } from "./routes/contratos.js";
import { rotasInquilinos } from "./routes/inquilinos.js";
import { rotasIntegracoes } from "./routes/integracoes.js";
import { rotasAvisos, rotasConfiguracoes, rotasDashboard } from "./routes/painel.js";
import { rotasRelatorios } from "./routes/relatorios.js";
import { rotasUsuarios } from "./routes/usuarios.js";

export function criarApp() {
  const app = express();
  app.set("trust proxy", 1); // Render/Heroku ficam atrás de proxy
  app.disable("x-powered-by");
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          connectSrc: ["'self'", "https://viacep.com.br"],
          imgSrc: ["'self'", "data:"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
        },
      },
    })
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  // Em desenvolvimento o front (Vite) roda em outra porta e usa o proxy do Vite; nada a liberar aqui.
  // Protege contra requisições de outros sites que tentem usar o cookie (CSRF).
  app.use("/api", (req, _res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !req.path.startsWith("/webhooks") && !req.path.startsWith("/rotinas")) {
      const origem = req.get("origin");
      const host = req.get("host");
      if (origem && host && new URL(origem).host !== host && origem !== env.urlPublica) {
        throw new ErroHttp(403, "Origem não permitida.");
      }
    }
    next();
  });

  app.get("/api/health", async (_req, res) => {
    await pool.query("select 1");
    res.json({ ok: true, horario: new Date().toISOString() });
  });

  app.use("/api", rotasIntegracoes);
  app.use("/api/auth", rotasAuth);
  app.use("/api/usuarios", autenticado, rotasUsuarios);
  app.use("/api/inquilinos", autenticado, rotasInquilinos);
  app.use("/api/contratos", autenticado, rotasContratos);
  app.use("/api/cobrancas", autenticado, rotasCobrancas);
  app.use("/api/dashboard", autenticado, rotasDashboard);
  app.use("/api/configuracoes", autenticado, rotasConfiguracoes);
  app.use("/api/avisos", autenticado, rotasAvisos);
  app.use("/api/relatorios", autenticado, rotasRelatorios);

  app.use("/api", (_req, _res, next) => next(new ErroHttp(404, "Rota não encontrada.")));

  // Em produção o próprio servidor entrega o front-end (pasta dist gerada pelo Vite)
  const pastaFront = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist");
  if (existsSync(pastaFront)) {
    app.use(express.static(pastaFront, { index: false, maxAge: "1h" }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(resolve(pastaFront, "index.html")));
  }

  app.use(tratadorDeErros);
  return app;
}
