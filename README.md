# TaboãoCenter — Sistema de gestão da imobiliária

Sistema para administrar inquilinos, contratos, cobranças, pagamentos e configurações, com login,
permissões (administrador/funcionário), integração com o **Asaas** (Pix, boleto e link de pagamento)
e avisos por **WhatsApp**.

- **Front-end:** React + TypeScript + Vite (pasta raiz `src/`)
- **Back-end:** Node.js + Express + TypeScript + Drizzle ORM (pasta `server/`)
- **Banco de dados:** PostgreSQL
- **Hospedagem sugerida (gratuita):** Render (site + API) + Neon (banco) + GitHub Actions (rotina diária)

---

## 1. Rodar no computador (desenvolvimento)

Pré-requisitos: Node.js 22+ e um PostgreSQL (local ou um banco gratuito do Neon).

```bash
# 1) Front-end
npm install

# 2) Back-end
cd server
npm install
cp .env.example .env      # edite DATABASE_URL, ADMIN_EMAIL e ADMIN_SENHA
npm run dev               # API em http://localhost:3333 (cria as tabelas sozinho)

# 3) Em outro terminal, na raiz do projeto
npm run dev               # site em http://localhost:5173
```

Entre com o `ADMIN_EMAIL` / `ADMIN_SENHA` configurados. O Vite encaminha as chamadas `/api` para o back-end.

Testes automatizados do back-end (usam um banco separado `taboao_test` e simulam Asaas e WhatsApp):

```bash
cd server
DATABASE_URL_TESTE=postgresql://postgres@localhost:5432/taboao_test npm test
```

---

## 2. Colocar no ar de graça

### 2.1 Banco (Neon)
1. Crie uma conta em https://neon.tech e um projeto (região São Paulo, se disponível).
2. Copie a *connection string* (começa com `postgresql://` e termina com `?sslmode=require`).

### 2.2 Site + API (Render)
1. Crie uma conta em https://render.com e conecte o GitHub.
2. **New > Blueprint** e escolha este repositório (o arquivo `render.yaml` já configura tudo).
3. Preencha as variáveis pedidas:
   - `DATABASE_URL` — a string do Neon
   - `URL_PUBLICA` — o endereço que o Render der (ex.: `https://taboaocenter.onrender.com`)
   - `ADMIN_EMAIL` e `ADMIN_SENHA` — primeiro administrador (mín. 8 caracteres)
   - `ASAAS_API_KEY` — pode deixar vazio no começo
4. Após o deploy, acesse a URL e faça login.

> O plano gratuito do Render "dorme" após ~15 min sem uso; o primeiro acesso depois disso leva até 1 minuto.

### 2.3 Rotina diária (GitHub Actions)
O arquivo `.github/workflows/rotina-diaria.yml` chama o sistema todo dia às 07:17.
No GitHub: **Settings > Secrets and variables > Actions > New repository secret**:
- `URL_SISTEMA` = URL do Render
- `CRON_SECRET` = o mesmo valor da variável `CRON_SECRET` do Render (veja em *Environment* no Render)

Teste em **Actions > Rotina diária > Run workflow**. Também é possível rodar pela tela
**Configurações > Executar rotina agora**.

### 2.4 Asaas
1. Crie uma conta de testes em https://sandbox.asaas.com e gere a chave de API (*Integrações*).
2. No Render, preencha `ASAAS_API_KEY` e mantenha `ASAAS_AMBIENTE=sandbox`.
3. No painel do Asaas, **Integrações > Webhooks**: cadastre
   - URL: `https://SEU-ENDERECO/api/webhooks/asaas` (aparece em Configurações > Integração Asaas)
   - Token de autenticação: o valor de `ASAAS_WEBHOOK_TOKEN` do Render
   - Eventos de cobrança (Payment): recebida, confirmada, estornada, removida, vencida
4. Para valer de verdade: troque para a chave da conta real e `ASAAS_AMBIENTE=producao`.

As taxas do Asaas por boleto/Pix são cobradas da conta da imobiliária.

### 2.5 WhatsApp
- **Padrão (gratuito):** o sistema prepara as mensagens e elas aparecem em **Avisos WhatsApp**. O funcionário
  clica em *Enviar* e o WhatsApp abre com o texto pronto. Também há o botão "Enviar pelo WhatsApp" em cada cobrança.
- **Automático (pago, API oficial da Meta):** crie um app no Meta for Developers com o produto WhatsApp,
  aprove 3 modelos de mensagem (categoria *Utilidade*) e preencha no Render:
  `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_COBRANCA`, `WHATSAPP_TEMPLATE_ATRASO`,
  `WHATSAPP_TEMPLATE_RENOVACAO`. Depois ligue **Configurações > WhatsApp automático**.
  Variáveis dos modelos, nesta ordem:
  - cobrança e atraso: `{{1}}` nome, `{{2}}` referência, `{{3}}` vencimento, `{{4}}` valor, `{{5}}` link de pagamento
  - renovação: `{{1}}` nome, `{{2}}` imóvel, `{{3}}` data de término

---

## 3. Como o sistema funciona

### Perfis e permissões (verificadas no servidor)
| Ação | Administrador | Funcionário |
|---|---|---|
| Inquilinos: consultar, cadastrar, editar | ✅ | ✅ |
| Encerrar contrato / arquivar inquilino | ✅ | ❌ |
| Contratos: criar, editar, renovar, encerrar | ✅ | ❌ (só consulta) |
| Lançar despesas (água, luz, IPTU) | ✅ | ✅ |
| Alterar aluguel/condomínio de uma cobrança | ✅ | ❌ |
| Registrar pagamento manual | ✅ | se liberado em Configurações |
| Cancelar cobrança | ✅ | se liberado em Configurações |
| Exportar relatórios (CSV/PDF) | ✅ | se liberado em Configurações |
| Ver financeiro na Home, Configurações, Usuários | ✅ | ❌ |

Novos colaboradores podem **Solicitar acesso** na tela de login; a conta fica "Pendente" até um administrador
aprovar em **Usuários**. O administrador também pode cadastrar usuários diretamente, desativar contas e
redefinir senhas. Cada usuário troca a própria senha em **Minha conta** (clicando no nome, no menu).

### Cadastro de inquilino
Ao cadastrar um inquilino, o sistema cria automaticamente o **contrato ativo** com o aluguel, dia de vencimento
e datas informados. Para quem já tem contrato, use **Renovar**. "Novo contrato" serve para inquilinos cujo
contrato foi encerrado. O tipo de imóvel é **Residencial** (casa/apartamento) ou **Comercial**.

### Rotina diária (automática)
1. Para cada contrato ativo com cobrança automática, cria a cobrança do mês (e a do mês seguinte quando estiver
   dentro da antecedência configurada). **Nunca duplica**: existe uma trava no banco (inquilino + mês).
2. Despesas "fixas" entram com o valor fixo; "variáveis" ficam pendentes até serem lançadas
   (status **Despesas pendentes**).
3. Atualiza as cobranças vencidas para **Atrasada** (respeitando os dias de tolerância).
4. Gera no Asaas as cobranças prontas (sem despesas pendentes, se o bloqueio estiver ligado).
5. Prepara/envia os avisos de cobrança, atraso e renovação de contrato (cada aviso uma única vez).
6. Reprocessa eventos do Asaas que falharam (reconciliação).

### Pagamentos
- **Asaas:** quando o inquilino paga, o Asaas chama o webhook e a cobrança vira **Paga** automaticamente.
  Eventos repetidos são ignorados (o mesmo pagamento nunca conta duas vezes).
- **Manual:** na tela da cobrança, "Registrar pagamento recebido por fora". Se a cobrança já existir no Asaas,
  ela também é baixada lá, para o inquilino não pagar duas vezes.
- **Conciliação:** o administrador pode clicar em "Consultar situação no Asaas" se um aviso de pagamento não chegar.

### Multa e juros
Calculados no servidor: multa (%) uma vez sobre o valor da cobrança + juros (%) por dia de atraso, após os dias
de tolerância. Não se aplicam a cobranças pagas ou canceladas. No Asaas, os juros são enviados como % ao mês
(juros ao dia × 30).

### Relatórios
Cobranças, inquilinos e contratos podem ser exportados em **CSV** e **PDF** (com nome da imobiliária, data de
emissão, filtros aplicados, totais e numeração de páginas). Os PDFs são gerados no servidor com dados do banco.

### Segurança
- Senhas com hash bcrypt; sessão em cookie `httpOnly` guardada no banco (logout invalida na hora).
- Limite de tentativas de login; proteção contra requisições de outros sites.
- Chaves do Asaas/WhatsApp só em variáveis de ambiente do servidor.
- Webhook do Asaas exige o token configurado.
- Histórico de alterações (auditoria) de cobranças, contratos, inquilinos, usuários e configurações.
- Registro das integrações em **Configurações > Ver registro de integrações**.
- Backup: o Neon mantém histórico de restauração automático; para cópias extras use `pg_dump` com a `DATABASE_URL`.

---

## 4. Estrutura

```
src/                     Front-end (React)
  services/api.ts        Cliente da API
  auth/AuthContext.tsx   Login, sessão e permissões
  pages/                 Telas
server/
  src/db/schema.ts       Tabelas do banco
  drizzle/               Migrações SQL (aplicadas ao iniciar o servidor)
  src/routes/            Endpoints da API
  src/services/          Regras: cálculo, rotina diária, Asaas, WhatsApp, pagamentos
  test/                  Testes de ponta a ponta
render.yaml              Deploy no Render
.github/workflows/       Rotina diária
```

Alterou `server/src/db/schema.ts`? Gere uma nova migração com `cd server && npm run db:gerar`.

### Principais endpoints (`/api`)
| Método | Caminho | Descrição |
|---|---|---|
| POST | `/auth/login`, `/auth/logout`, `/auth/solicitar-acesso`, `/auth/trocar-senha` | Autenticação |
| GET | `/auth/me` | Usuário logado e permissões |
| GET/POST/PATCH | `/usuarios` | Usuários (admin) |
| GET/POST/PUT | `/inquilinos`, `/inquilinos/:id` | Inquilinos |
| POST | `/inquilinos/:id/encerrar`, `/inquilinos/:id/arquivar` | Encerrar / arquivar |
| GET/POST/PUT | `/contratos`, `/contratos/:id` | Contratos |
| POST | `/contratos/:id/renovar`, `/contratos/:id/encerrar`, `/contratos/:id/whatsapp` | Ações |
| GET/PUT | `/cobrancas?inquilinoId=&referencia=&status=`, `/cobrancas/:id` | Cobranças |
| POST | `/cobrancas/lancar-despesas` | Lançar despesas do mês |
| POST | `/cobrancas/:id/pagamento-manual`, `/cancelar`, `/gerar-asaas`, `/sincronizar-asaas`, `/whatsapp` | Ações |
| GET | `/dashboard` | Indicadores da Home |
| GET/PUT | `/configuracoes` | Configurações (admin) |
| POST | `/configuracoes/executar-rotina` | Rodar a rotina agora (admin) |
| GET/POST | `/avisos`, `/avisos/:id/status` | Fila de avisos do WhatsApp |
| POST | `/relatorios/:tipo` | PDF de cobranças, inquilinos ou contratos |
| POST | `/webhooks/asaas` | Webhook do Asaas |
| POST | `/rotinas/diaria` | Rotina diária (cabeçalho `x-cron-secret`) |
