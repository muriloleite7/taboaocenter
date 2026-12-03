// Teste de ponta a ponta do back-end: autenticação, permissões, inquilinos, contratos,
// geração automática de cobranças, Asaas (simulado), webhook, pagamentos, avisos e relatórios.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { Cliente, criarAsaasFalso, criarWhatsappFalso } from "./ajuda.js";

const URL_BANCO = process.env.DATABASE_URL_TESTE ?? "postgresql://postgres@localhost:5432/taboao_test";

function gerarCpf(semente: number) {
  const base = String(100000000 + semente * 7919).slice(0, 9).split("").map(Number);
  const dv = (nums: number[]) => {
    const s = nums.reduce((acc, n, i) => acc + n * (nums.length + 1 - i), 0);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(base);
  const d2 = dv([...base, d1]);
  return [...base, d1, d2].join("").replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
}

let servidor: Server;
let base = "";
let asaas: Awaited<ReturnType<typeof criarAsaasFalso>>;
let whats: Awaited<ReturnType<typeof criarWhatsappFalso>>;
let rotina: typeof import("../src/services/rotinaDiaria.js");
let datas: typeof import("../src/lib/datas.js");
let fecharPool: () => Promise<void>;

const admin = () => new Cliente(base);

before(async () => {
  // Banco limpo
  const c = new pg.Client({ connectionString: URL_BANCO });
  await c.connect();
  await c.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await c.end();

  asaas = await criarAsaasFalso();
  whats = await criarWhatsappFalso();
  Object.assign(process.env, {
    DATABASE_URL: URL_BANCO,
    ADMIN_EMAIL: "admin@teste.com",
    ADMIN_SENHA: "admin12345",
    ROTINA_INTERNA: "false",
    CRON_SECRET: "cron-secreto",
    ASAAS_API_KEY: "chave-teste",
    ASAAS_BASE_URL: asaas.url,
    ASAAS_WEBHOOK_TOKEN: "token-webhook-de-teste-123456789012",
    WHATSAPP_TOKEN: "token-whats",
    WHATSAPP_PHONE_NUMBER_ID: "12345",
    WHATSAPP_BASE_URL: whats.url,
    WHATSAPP_TEMPLATE_COBRANCA: "aviso_cobranca",
    WHATSAPP_TEMPLATE_ATRASO: "aviso_atraso",
    WHATSAPP_TEMPLATE_RENOVACAO: "aviso_renovacao",
  });

  const { aplicarMigracoes } = await import("../src/db/migrar.js");
  const { criarApp } = await import("../src/app.js");
  const { db, schema, pool } = await import("../src/db/index.js");
  const { hashSenha } = await import("../src/lib/auth.js");
  rotina = await import("../src/services/rotinaDiaria.js");
  datas = await import("../src/lib/datas.js");
  fecharPool = () => pool.end();

  await aplicarMigracoes();
  await db.insert(schema.usuarios).values({
    nome: "Admin Teste",
    email: "admin@teste.com",
    senhaHash: await hashSenha("admin12345"),
    cargo: "admin",
    status: "Ativo",
  });
  servidor = criarApp().listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});

after(async () => {
  servidor?.close();
  asaas?.fechar();
  whats?.fechar();
  await fecharPool?.();
});

const inquilinoBase = (sobrescrever: Record<string, unknown> = {}) => ({
  nome: "Maria Oliveira",
  cpf: gerarCpf(1),
  telefone: "(11) 98888-7777",
  email: "maria@email.com",
  imovel: "Casa 12",
  tipoImovel: "Residencial",
  aluguel: "1500",
  vencimento: "5",
  dataInicio: "2030-01-01",
  dataFim: "2031-01-01",
  aguaTipo: "variavel",
  aguaValor: "",
  luzTipo: "fixo",
  luzValor: "100",
  iptuTipo: "nao_cobra",
  iptuValor: "",
  ...sobrescrever,
});

describe("Autenticação e usuários", () => {
  test("login, sessão e logout real", async () => {
    const c = admin();
    assert.equal((await c.get("/api/auth/me")).status, 401);
    assert.equal((await c.post("/api/auth/login", { email: "admin@teste.com", senha: "errada" })).status, 401);
    await c.login("admin@teste.com", "admin12345");
    const me = await c.get("/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.dados.usuario.cargo, "admin");

    const cookieAntigo = c.cookie;
    assert.equal((await c.post("/api/auth/logout")).status, 200);
    // O mesmo cookie não vale mais depois do logout
    const outro = new Cliente(base);
    outro.cookie = cookieAntigo;
    assert.equal((await outro.get("/api/auth/me")).status, 401);
  });

  test("funcionário solicita acesso, aguarda aprovação e tem permissões limitadas", async () => {
    const f = new Cliente(base);
    const pedido = await f.post("/api/auth/solicitar-acesso", { nome: "João Func", email: "joao@teste.com", senha: "senha12345" });
    assert.equal(pedido.status, 201);
    const negado = await f.post("/api/auth/login", { email: "joao@teste.com", senha: "senha12345" });
    assert.equal(negado.status, 403);
    assert.match(negado.dados.erro, /análise/);

    const a = admin();
    await a.login("admin@teste.com", "admin12345");
    const lista = await a.get("/api/usuarios");
    const joao = lista.dados.find((u: any) => u.email === "joao@teste.com");
    assert.equal(joao.status, "Pendente");
    assert.equal((await a.patch(`/api/usuarios/${joao.id}`, { status: "Ativo" })).status, 200);

    await f.login("joao@teste.com", "senha12345");
    assert.equal((await f.get("/api/configuracoes")).status, 403);
    assert.equal((await f.get("/api/usuarios")).status, 403);
    const dash = await f.get("/api/dashboard");
    assert.equal(dash.status, 200);
    assert.equal(dash.dados.financeiro, undefined, "funcionário não vê dados financeiros");
  });

  test("não permite remover o último administrador", async () => {
    const a = admin();
    await a.login("admin@teste.com", "admin12345");
    const me = await a.get("/api/auth/me");
    const r = await a.patch(`/api/usuarios/${me.dados.usuario.id}`, { cargo: "funcionario" });
    assert.equal(r.status, 400);
  });

  test("admin cria funcionário já ativo", async () => {
    const a = admin();
    await a.login("admin@teste.com", "admin12345");
    const r = await a.post("/api/usuarios", { nome: "Ana Func", email: "ana@teste.com", senha: "senha12345", cargo: "funcionario" });
    assert.equal(r.status, 201);
    assert.equal(r.dados.status, "Ativo");
    assert.equal(r.dados.senhaHash, undefined);
  });
});

describe("Inquilinos, contratos e cobranças", () => {
  let a: Cliente;
  let func: Cliente;
  let inqA: any;
  let cobMarco: any;

  before(async () => {
    a = admin();
    await a.login("admin@teste.com", "admin12345");
    func = new Cliente(base);
    await func.login("ana@teste.com", "senha12345");
  });

  test("valida dados no servidor", async () => {
    const r = await a.post("/api/inquilinos", inquilinoBase({ cpf: "123.456.789-00" }));
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /CPF/);
    const r2 = await a.post("/api/inquilinos", inquilinoBase({ vencimento: "40" }));
    assert.equal(r2.status, 400);
  });

  test("cadastrar inquilino cria contrato ativo", async () => {
    const r = await func.post("/api/inquilinos", inquilinoBase());
    assert.equal(r.status, 201, JSON.stringify(r.dados));
    inqA = r.dados;
    assert.equal(inqA.tipoImovel, "Residencial");
    const det = await a.get(`/api/inquilinos/${inqA.id}`);
    assert.equal(det.dados.contratos.length, 1);
    assert.equal(det.dados.contratos[0].status, "Ativo");
    assert.equal(det.dados.contratos[0].valorAluguel, 1500);
  });

  test("funcionário não gerencia contratos; segundo contrato ativo é recusado", async () => {
    const corpo = { inquilinoId: inqA.id, valorAluguel: "1600", diaVencimento: "5", dataInicio: "2030-01-01" };
    assert.equal((await func.post("/api/contratos", corpo)).status, 403);
    assert.equal((await a.post("/api/contratos", corpo)).status, 409);
  });

  test("rotina diária gera a cobrança do mês uma única vez (idempotente)", async () => {
    const r1 = await rotina.executarRotinaDiaria("2030-03-01");
    assert.equal(r1.cobrancasCriadas, 1);
    const r2 = await rotina.executarRotinaDiaria("2030-03-01");
    assert.equal(r2.cobrancasCriadas, 0);

    const lista = await a.get(`/api/cobrancas?inquilinoId=${inqA.id}`);
    assert.equal(lista.dados.length, 1);
    cobMarco = lista.dados[0];
    assert.equal(cobMarco.referencia, "Março/2030");
    assert.equal(cobMarco.vencimento, "2030-03-05");
    assert.equal(cobMarco.status, "Despesas pendentes");
    assert.deepEqual(cobMarco.despesasPendentes, ["Água"]);
    assert.equal(cobMarco.luz, 100);
    assert.equal(cobMarco.iptu, 0);
    assert.equal(cobMarco.asaasPaymentId, "", "não envia ao Asaas com despesas pendentes");
  });

  test("bloqueio de despesas pendentes impede gerar no Asaas", async () => {
    const r = await a.post(`/api/cobrancas/${cobMarco.id}/gerar-asaas`);
    assert.equal(r.status, 400);
  });

  test("lançar despesas completa a cobrança e gerar no Asaas salva Pix, boleto e link", async () => {
    const r = await func.post("/api/cobrancas/lancar-despesas", {
      inquilinoId: inqA.id,
      referencia: "Março/2030",
      vencimento: "2030-03-05",
      agua: "80",
      luz: "100",
      iptu: "0",
      observacao: "Leitura de março",
    });
    assert.equal(r.status, 200, JSON.stringify(r.dados));
    assert.equal(r.dados.id, cobMarco.id, "atualiza a cobrança existente, não cria outra");
    assert.equal(r.dados.status, "Pendente");
    assert.equal(r.dados.total, 1680);

    const g = await a.post(`/api/cobrancas/${cobMarco.id}/gerar-asaas`);
    assert.equal(g.status, 200, JSON.stringify(g.dados));
    assert.match(g.dados.asaasPaymentId, /^pay_/);
    assert.match(g.dados.pixCopiaCola, /^PIXCOPIAECOLA/);
    assert.match(g.dados.boletoLinhaDigitavel, /^LINHA/);
    assert.match(g.dados.linkPagamento, /^https:/);
    assert.equal(g.dados.statusAsaas, "Aguardando pagamento");

    const criacao = asaas.chamadas.find((x) => x.metodo === "POST" && x.caminho === "/payments");
    assert.equal(criacao?.corpo.value, 1680);
    assert.equal(criacao?.corpo.externalReference, cobMarco.id);
    assert.equal(criacao?.corpo.fine.value, 2);
    assert.equal(asaas.clientes.length, 1);

    // Chamar de novo não duplica
    await a.post(`/api/cobrancas/${cobMarco.id}/gerar-asaas`);
    assert.equal(asaas.pagamentos.length, 1);
  });

  test("alterar despesa depois de gerada atualiza o valor no Asaas", async () => {
    const r = await a.put(`/api/cobrancas/${cobMarco.id}`, { agua: "90" });
    assert.equal(r.status, 200);
    assert.equal(r.dados.total, 1690);
    const put = asaas.chamadas.find((x) => x.metodo === "PUT");
    assert.equal(put?.corpo.value, 1690);
  });

  test("funcionário não altera o aluguel da cobrança", async () => {
    const r = await func.put(`/api/cobrancas/${cobMarco.id}`, { aluguel: "1" });
    assert.equal(r.status, 200);
    assert.equal(r.dados.aluguel, 1500);
  });

  test("rotina cria aviso de cobrança na fila (modo manual)", async () => {
    const r = await rotina.executarRotinaDiaria("2030-03-02");
    assert.ok(r.avisosCriados >= 1);
    const avisos = await func.get("/api/avisos");
    const aviso = avisos.dados.find((x: any) => x.cobrancaId === cobMarco.id);
    assert.ok(aviso, "aviso deve existir");
    assert.equal(aviso.canal, "manual");
    assert.match(aviso.mensagem, /Maria/);
    assert.match(aviso.mensagem, /https:\/\/sandbox\.asaas\.com/);
    assert.match(aviso.link, /^https:\/\/wa\.me\/5511988887777\?text=/);
    // Não duplica o aviso
    await rotina.executarRotinaDiaria("2030-03-03");
    const de_novo = await func.get("/api/avisos");
    assert.equal(de_novo.dados.filter((x: any) => x.cobrancaId === cobMarco.id).length, 1);
    assert.equal((await func.post(`/api/avisos/${aviso.id}/status`, { status: "Enviada" })).status, 200);
  });

  test("webhook do Asaas: exige token, baixa o pagamento e ignora repetições", async () => {
    const pagamento = asaas.pagamentos[0];
    const evento = {
      id: "evt_1",
      event: "PAYMENT_RECEIVED",
      payment: { id: pagamento.id, status: "RECEIVED", value: 1690, billingType: "PIX", paymentDate: "2030-03-04", externalReference: cobMarco.id },
    };
    const semToken = await new Cliente(base).post("/api/webhooks/asaas", evento);
    assert.equal(semToken.status, 401);

    const cab = { "asaas-access-token": "token-webhook-de-teste-123456789012" };
    const r = await new Cliente(base).post("/api/webhooks/asaas", evento, cab);
    assert.equal(r.status, 200);
    assert.equal(r.dados.resultado, "pagamento registrado");

    const repetido = await new Cliente(base).post("/api/webhooks/asaas", evento, cab);
    assert.equal(repetido.dados.duplicado, true);
    // Outro evento do mesmo pagamento (ex.: CONFIRMED) também não duplica
    const confirmado = await new Cliente(base).post("/api/webhooks/asaas", { ...evento, id: "evt_2", event: "PAYMENT_CONFIRMED" }, cab);
    assert.equal(confirmado.dados.resultado, "pagamento já registrado");

    const det = await a.get(`/api/cobrancas/${cobMarco.id}`);
    assert.equal(det.dados.status, "Paga");
    assert.equal(det.dados.dataPagamento, "2030-03-04");
    assert.equal(det.dados.formaPagamento, "Pix");
    assert.equal(det.dados.origemPagamento, "Automático");
    assert.equal(det.dados.pagamentos.length, 1);
    assert.equal(det.dados.multa, 0);
  });

  test("cobrança atrasada: multa, juros e tolerância calculados no servidor", async () => {
    const b = await a.post("/api/inquilinos", inquilinoBase({ nome: "Carlos Lima", cpf: gerarCpf(2), telefone: "(11) 97777-6666", dataInicio: "2026-01-01", dataFim: "" }));
    assert.equal(b.status, 201);
    const r = await a.post("/api/cobrancas/lancar-despesas", {
      inquilinoId: b.dados.id,
      referencia: "Fevereiro/2026",
      vencimento: "2026-02-10",
      agua: "50",
      luz: "100",
      iptu: "",
    });
    assert.equal(r.status, 201);
    const dias = datas.diasEntre("2026-02-10", datas.hoje());
    assert.equal(r.dados.status, "Atrasada");
    assert.equal(r.dados.diasAtraso, dias);
    assert.equal(r.dados.multa, 33); // 2% de 1650
    assert.equal(r.dados.juros, Math.round(1650 * 0.033 * dias) / 100);
    assert.equal(r.dados.total, Math.round((1650 + 33 + (1650 * 0.033 * dias) / 100) * 100) / 100);

    // Tolerância grande zera os encargos
    const conf = await a.get("/api/configuracoes");
    await a.put("/api/configuracoes", { ...conf.dados, diasTolerancia: 60, aplicarMultaAutomatica: false });
    if (dias <= 60) {
      const semMulta = await a.get(`/api/cobrancas/${r.dados.id}`);
      assert.equal(semMulta.dados.multa, 0);
    }
    await a.put("/api/configuracoes", { ...conf.dados });
  });

  test("pagamento manual respeita a permissão do funcionário", async () => {
    const lista = await a.get("/api/cobrancas?status=Atrasada");
    const cob = lista.dados[0];
    const conf = await a.get("/api/configuracoes");

    await a.put("/api/configuracoes", { ...conf.dados, funcionarioPodeRegistrarPagamentoManual: false });
    const negado = await func.post(`/api/cobrancas/${cob.id}/pagamento-manual`, { formaPagamento: "Dinheiro" });
    assert.equal(negado.status, 403);

    await a.put("/api/configuracoes", { ...conf.dados, funcionarioPodeRegistrarPagamentoManual: true });
    const ok = await func.post(`/api/cobrancas/${cob.id}/pagamento-manual`, { formaPagamento: "Dinheiro" });
    assert.equal(ok.status, 200, JSON.stringify(ok.dados));
    assert.equal(ok.dados.status, "Paga");
    assert.equal(ok.dados.origemPagamento, "Manual");
    assert.equal(ok.dados.valorPago, cob.total);

    const repetido = await func.post(`/api/cobrancas/${cob.id}/pagamento-manual`, { formaPagamento: "Dinheiro" });
    assert.equal(repetido.status, 409);
  });

  test("cancelar cobrança: permissão e cancelamento no Asaas", async () => {
    const r = await a.post("/api/cobrancas/lancar-despesas", { inquilinoId: inqA.id, referencia: "Abril/2030", agua: "70", luz: "100", iptu: "0" });
    assert.equal(r.status, 201);
    await a.post(`/api/cobrancas/${r.dados.id}/gerar-asaas`);
    assert.equal((await func.post(`/api/cobrancas/${r.dados.id}/cancelar`)).status, 403);
    const ok = await a.post(`/api/cobrancas/${r.dados.id}/cancelar`, { motivo: "teste" });
    assert.equal(ok.status, 200);
    assert.ok(asaas.chamadas.some((x) => x.metodo === "DELETE"));
    const lista = await a.get(`/api/cobrancas?inquilinoId=${inqA.id}`);
    assert.ok(!lista.dados.some((c: any) => c.id === r.dados.id), "canceladas ficam fora da lista padrão");
  });

  test("renovar e encerrar contrato", async () => {
    const det = await a.get(`/api/inquilinos/${inqA.id}`);
    const contrato = det.dados.contratos[0];
    const ren = await a.post(`/api/contratos/${contrato.id}/renovar`, {
      novoValor: "1650",
      novoVencimento: "8",
      novaDataInicio: "2031-01-02",
      novaDataFim: "2032-01-01",
      cobrancaAutomatica: "Sim",
      reajuste: "IPCA",
    });
    assert.equal(ren.status, 200, JSON.stringify(ren.dados));
    const c2 = await a.get(`/api/contratos/${contrato.id}`);
    assert.equal(c2.dados.historicoRenovacoes.length, 1);
    assert.equal(c2.dados.valorAluguel, 1650);
    const inq2 = await a.get(`/api/inquilinos/${inqA.id}`);
    assert.equal(inq2.dados.aluguel, 1650, "inquilino sincronizado com o contrato");

    const enc = await a.post(`/api/contratos/${contrato.id}/encerrar`);
    assert.equal(enc.dados.status, "Encerrado");
    assert.equal(enc.dados.cobrancaAutomatica, false);
    const r = await rotina.executarRotinaDiaria("2031-02-01");
    const lista = await a.get(`/api/cobrancas?inquilinoId=${inqA.id}`);
    assert.ok(!lista.dados.some((c: any) => c.referencia === "Fevereiro/2031"), "contrato encerrado não gera cobrança");
    assert.equal(typeof r.cobrancasCriadas, "number");
  });

  test("WhatsApp automático pela API oficial quando ligado", async () => {
    const conf = await a.get("/api/configuracoes");
    await a.put("/api/configuracoes", { ...conf.dados, whatsappAutomatico: true });
    const novo = await a.post("/api/inquilinos", inquilinoBase({ nome: "Paula Souza", cpf: gerarCpf(3), telefone: "(11) 96666-5555", dataInicio: "2026-01-01", dataFim: "" }));
    await a.post("/api/cobrancas/lancar-despesas", { inquilinoId: novo.dados.id, referencia: "Março/2026", agua: "10", luz: "100", iptu: "0" });
    await rotina.executarRotinaDiaria();
    const enviado = whats.enviados.find((e) => e.corpo.to === "5511966665555");
    assert.ok(enviado, "mensagem enviada à API");
    assert.equal(enviado.corpo.template.name, "aviso_atraso");
    assert.equal(enviado.auth, "Bearer token-whats");
    const avisos = await a.get("/api/avisos?status=Enviada");
    assert.ok(avisos.dados.some((x: any) => x.inquilinoId === novo.dados.id && x.canal === "api"));
    await a.put("/api/configuracoes", { ...conf.dados, whatsappAutomatico: false });
  });

  test("relatórios em PDF respeitam a permissão de exportação", async () => {
    const r = await a.post("/api/relatorios/cobrancas", { filtros: { Status: "Todos" } });
    assert.equal(r.status, 200);
    assert.match(r.tipo, /pdf/);
    assert.equal(Buffer.from(r.dados).subarray(0, 4).toString(), "%PDF");
    for (const tipo of ["inquilinos", "contratos"]) {
      const x = await a.post(`/api/relatorios/${tipo}`, {});
      assert.equal(x.status, 200);
    }
    const conf = await a.get("/api/configuracoes");
    await a.put("/api/configuracoes", { ...conf.dados, permitirExportacaoRelatorios: false });
    assert.equal((await func.post("/api/relatorios/cobrancas", {})).status, 403);
    assert.equal((await a.post("/api/relatorios/cobrancas", {})).status, 200, "admin sempre pode");
    await a.put("/api/configuracoes", { ...conf.dados });
  });

  test("rotina por agendador externo exige segredo", async () => {
    const anon = new Cliente(base);
    assert.equal((await anon.post("/api/rotinas/diaria")).status, 401);
    const ok = await anon.post("/api/rotinas/diaria", {}, { "x-cron-secret": "cron-secreto" });
    assert.equal(ok.status, 200);
    assert.ok("cobrancasCriadas" in ok.dados);
  });

  test("dashboard do admin mostra indicadores e financeiro", async () => {
    const d = await a.get("/api/dashboard");
    assert.equal(d.status, 200);
    assert.ok(d.dados.inquilinosAtivos >= 2);
    assert.ok(d.dados.financeiro);
  });

  test("configurações rejeitam valores inválidos e opções fictícias", async () => {
    const conf = await a.get("/api/configuracoes");
    assert.equal((await a.put("/api/configuracoes", { ...conf.dados, plataformaPagamento: "Mercado Pago" })).status, 400);
    assert.equal((await a.put("/api/configuracoes", { ...conf.dados, multaAtraso: "abc" })).status, 400);
    assert.equal(conf.dados.statusIntegracaoAsaas, "Conectada");
  });
});
