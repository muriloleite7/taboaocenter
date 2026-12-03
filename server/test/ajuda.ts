// Ambiente de teste: banco separado + Asaas e WhatsApp simulados (nada sai para a internet).
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Chamada = { metodo: string; caminho: string; corpo: any };

function lerCorpo(req: IncomingMessage): Promise<any> {
  return new Promise((ok) => {
    let dados = "";
    req.on("data", (c) => (dados += c));
    req.on("end", () => {
      try {
        ok(dados ? JSON.parse(dados) : null);
      } catch {
        ok(dados);
      }
    });
  });
}

function ouvir(servidor: Server) {
  return new Promise<number>((ok) => servidor.listen(0, "127.0.0.1", () => ok((servidor.address() as AddressInfo).port)));
}

/** Asaas falso, com o mínimo do comportamento real. */
export async function criarAsaasFalso() {
  const chamadas: Chamada[] = [];
  const clientes: any[] = [];
  const pagamentos: any[] = [];
  let falharCriacao = false;
  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const corpo = await lerCorpo(req);
    const caminho = url.pathname.replace(/^\/v3/, "");
    chamadas.push({ metodo: req.method!, caminho: caminho + url.search, corpo });
    const responder = (status: number, json: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    if (req.headers["access_token"] !== "chave-teste") return responder(401, { errors: [{ description: "chave inválida" }] });

    if (req.method === "GET" && caminho === "/customers") {
      return responder(200, { data: clientes.filter((c) => c.cpfCnpj === url.searchParams.get("cpfCnpj")) });
    }
    if (req.method === "POST" && caminho === "/customers") {
      const c = { id: `cus_${clientes.length + 1}`, ...corpo };
      clientes.push(c);
      return responder(200, c);
    }
    if (req.method === "GET" && caminho === "/payments") {
      return responder(200, { data: pagamentos.filter((p) => p.externalReference === url.searchParams.get("externalReference")) });
    }
    if (req.method === "POST" && caminho === "/payments") {
      if (falharCriacao) return responder(400, { errors: [{ description: "falha simulada" }] });
      const p = {
        id: `pay_${pagamentos.length + 1}`,
        status: "PENDING",
        invoiceUrl: `https://sandbox.asaas.com/i/${pagamentos.length + 1}`,
        bankSlipUrl: `https://sandbox.asaas.com/b/${pagamentos.length + 1}`,
        deleted: false,
        ...corpo,
      };
      pagamentos.push(p);
      return responder(200, p);
    }
    const m = caminho.match(/^\/payments\/([^/]+)(\/.*)?$/);
    if (m) {
      const p = pagamentos.find((x) => x.id === m[1]);
      if (!p) return responder(404, { errors: [{ description: "não encontrado" }] });
      if (m[2] === "/pixQrCode") return responder(200, { payload: `PIXCOPIAECOLA-${p.id}`, encodedImage: "" });
      if (m[2] === "/identificationField") return responder(200, { identificationField: `LINHA-${p.id}` });
      if (m[2] === "/receiveInCash") {
        p.status = "RECEIVED_IN_CASH";
        return responder(200, p);
      }
      if (req.method === "PUT") {
        Object.assign(p, { value: corpo.value, dueDate: corpo.dueDate });
        return responder(200, p);
      }
      if (req.method === "DELETE") {
        p.deleted = true;
        return responder(200, { deleted: true, id: p.id });
      }
      return responder(200, p);
    }
    responder(404, { errors: [{ description: "rota falsa inexistente" }] });
  });
  const porta = await ouvir(servidor);
  return {
    url: `http://127.0.0.1:${porta}/v3`,
    chamadas,
    pagamentos,
    clientes,
    falhar: (v: boolean) => (falharCriacao = v),
    fechar: () => servidor.close(),
  };
}

export async function criarWhatsappFalso() {
  const enviados: any[] = [];
  const servidor = createServer(async (req, res) => {
    const corpo = await lerCorpo(req);
    enviados.push({ caminho: req.url, auth: req.headers.authorization, corpo });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ messages: [{ id: `wamid.${enviados.length}` }] }));
  });
  const porta = await ouvir(servidor);
  return { url: `http://127.0.0.1:${porta}`, enviados, fechar: () => servidor.close() };
}

/** Cliente HTTP simples que guarda o cookie de sessão. */
export class Cliente {
  cookie = "";
  constructor(private base: string) {}

  async req(metodo: string, caminho: string, corpo?: unknown, cabecalhos: Record<string, string> = {}) {
    const r = await fetch(this.base + caminho, {
      method: metodo,
      headers: { "content-type": "application/json", ...(this.cookie ? { cookie: this.cookie } : {}), ...cabecalhos },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const setCookie = r.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    const tipo = r.headers.get("content-type") ?? "";
    const dados = tipo.includes("json") ? await r.json() : await r.arrayBuffer();
    return { status: r.status, dados: dados as any, tipo };
  }
  get = (c: string) => this.req("GET", c);
  post = (c: string, b?: unknown, h?: Record<string, string>) => this.req("POST", c, b ?? {}, h);
  put = (c: string, b: unknown) => this.req("PUT", c, b);
  patch = (c: string, b: unknown) => this.req("PATCH", c, b);

  async login(email: string, senha: string) {
    const r = await this.post("/api/auth/login", { email, senha });
    if (r.status !== 200) throw new Error(`login falhou: ${JSON.stringify(r.dados)}`);
    return r;
  }
}
