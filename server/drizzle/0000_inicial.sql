CREATE TABLE "auditorias" (
	"id" text PRIMARY KEY NOT NULL,
	"usuario_id" text,
	"entidade" text NOT NULL,
	"entidade_id" text NOT NULL,
	"acao" text NOT NULL,
	"detalhes" jsonb,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cobrancas" (
	"id" text PRIMARY KEY NOT NULL,
	"inquilino_id" text NOT NULL,
	"contrato_id" text,
	"referencia" text NOT NULL,
	"competencia" date NOT NULL,
	"aluguel" numeric(12, 2) DEFAULT 0 NOT NULL,
	"condominio" numeric(12, 2) DEFAULT 0 NOT NULL,
	"agua" numeric(12, 2),
	"luz" numeric(12, 2),
	"iptu" numeric(12, 2),
	"vencimento" date NOT NULL,
	"observacao" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'Pendente' NOT NULL,
	"forma_pagamento" text DEFAULT 'Aguardando pagamento' NOT NULL,
	"data_pagamento" date,
	"origem_pagamento" text DEFAULT 'Automático' NOT NULL,
	"valor_pago" numeric(12, 2),
	"plataforma_pagamento" text DEFAULT 'Asaas' NOT NULL,
	"status_asaas" text DEFAULT 'Aguardando geração' NOT NULL,
	"asaas_payment_id" text,
	"link_pagamento" text DEFAULT '' NOT NULL,
	"pix_copia_cola" text DEFAULT '' NOT NULL,
	"boleto_linha_digitavel" text DEFAULT '' NOT NULL,
	"boleto_url" text DEFAULT '' NOT NULL,
	"valor_enviado_asaas" numeric(12, 2),
	"erro_asaas" text DEFAULT '' NOT NULL,
	"data_envio_whatsapp" timestamp with time zone,
	"data_cancelamento" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cobrancas_asaas_payment_id_unique" UNIQUE("asaas_payment_id")
);
--> statement-breakpoint
CREATE TABLE "configuracoes" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"dados" jsonb NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contrato_renovacoes" (
	"id" text PRIMARY KEY NOT NULL,
	"contrato_id" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"valor_anterior" numeric(12, 2) NOT NULL,
	"novo_valor" numeric(12, 2) NOT NULL,
	"vencimento_anterior" integer NOT NULL,
	"novo_vencimento" integer NOT NULL,
	"data_inicio_anterior" date,
	"data_fim_anterior" date,
	"nova_data_inicio" date NOT NULL,
	"nova_data_fim" date NOT NULL,
	"observacoes" text DEFAULT '' NOT NULL,
	"usuario_id" text
);
--> statement-breakpoint
CREATE TABLE "contratos" (
	"id" text PRIMARY KEY NOT NULL,
	"inquilino_id" text NOT NULL,
	"imovel" text DEFAULT '' NOT NULL,
	"tipo_contrato" text DEFAULT 'Residencial' NOT NULL,
	"valor_aluguel" numeric(12, 2) NOT NULL,
	"valor_condominio" numeric(12, 2) DEFAULT 0 NOT NULL,
	"dia_vencimento" integer NOT NULL,
	"data_inicio" date NOT NULL,
	"data_fim" date,
	"tipo_garantia" text DEFAULT 'caucao' NOT NULL,
	"valor_garantia" numeric(12, 2) DEFAULT 0 NOT NULL,
	"cobranca_automatica" boolean DEFAULT true NOT NULL,
	"reajuste" text DEFAULT 'Anual' NOT NULL,
	"status" text DEFAULT 'Ativo' NOT NULL,
	"observacoes" text DEFAULT '' NOT NULL,
	"data_encerramento" timestamp with time zone,
	"data_ultima_renovacao" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eventos_webhook" (
	"id" text PRIMARY KEY NOT NULL,
	"tipo" text NOT NULL,
	"payload" jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"processado_em" timestamp with time zone,
	"erro" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inquilinos" (
	"id" text PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"cpf" text DEFAULT '' NOT NULL,
	"telefone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"emergencia_nome" text DEFAULT '' NOT NULL,
	"emergencia_tel" text DEFAULT '' NOT NULL,
	"imovel" text DEFAULT '' NOT NULL,
	"tipo_imovel" text DEFAULT 'Residencial' NOT NULL,
	"cep" text DEFAULT '' NOT NULL,
	"rua" text DEFAULT '' NOT NULL,
	"numero" text DEFAULT '' NOT NULL,
	"bairro" text DEFAULT '' NOT NULL,
	"cidade" text DEFAULT '' NOT NULL,
	"uf" text DEFAULT '' NOT NULL,
	"aluguel" numeric(12, 2) DEFAULT 0 NOT NULL,
	"dia_vencimento" integer DEFAULT 10 NOT NULL,
	"data_inicio" date,
	"data_fim" date,
	"agua_tipo" text DEFAULT 'variavel' NOT NULL,
	"agua_valor" numeric(12, 2) DEFAULT 0 NOT NULL,
	"luz_tipo" text DEFAULT 'variavel' NOT NULL,
	"luz_valor" numeric(12, 2) DEFAULT 0 NOT NULL,
	"iptu_tipo" text DEFAULT 'variavel' NOT NULL,
	"iptu_valor" numeric(12, 2) DEFAULT 0 NOT NULL,
	"status_contrato" text DEFAULT 'Ativo' NOT NULL,
	"arquivado" boolean DEFAULT false NOT NULL,
	"data_encerramento" timestamp with time zone,
	"data_arquivamento" timestamp with time zone,
	"asaas_customer_id" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "logs_integracao" (
	"id" text PRIMARY KEY NOT NULL,
	"origem" text NOT NULL,
	"acao" text NOT NULL,
	"sucesso" boolean NOT NULL,
	"detalhe" jsonb,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notificacoes" (
	"id" text PRIMARY KEY NOT NULL,
	"chave" text NOT NULL,
	"tipo" text NOT NULL,
	"canal" text DEFAULT 'manual' NOT NULL,
	"status" text DEFAULT 'Pendente' NOT NULL,
	"inquilino_id" text NOT NULL,
	"cobranca_id" text,
	"contrato_id" text,
	"telefone" text NOT NULL,
	"mensagem" text NOT NULL,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"erro" text DEFAULT '' NOT NULL,
	"retorno" jsonb,
	"enviado_em" timestamp with time zone,
	"enviado_por_id" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notificacoes_chave_unique" UNIQUE("chave")
);
--> statement-breakpoint
CREATE TABLE "pagamentos" (
	"id" text PRIMARY KEY NOT NULL,
	"cobranca_id" text NOT NULL,
	"valor" numeric(12, 2) NOT NULL,
	"data_pagamento" date NOT NULL,
	"forma" text NOT NULL,
	"origem" text NOT NULL,
	"asaas_payment_id" text,
	"chave" text NOT NULL,
	"registrado_por_id" text,
	"observacao" text DEFAULT '' NOT NULL,
	"estornado" boolean DEFAULT false NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pagamentos_chave_unique" UNIQUE("chave")
);
--> statement-breakpoint
CREATE TABLE "sessoes" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"usuario_id" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessoes_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "usuarios" (
	"id" text PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"email" text NOT NULL,
	"senha_hash" text NOT NULL,
	"cargo" text DEFAULT 'funcionario' NOT NULL,
	"status" text DEFAULT 'Pendente' NOT NULL,
	"ultimo_login" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usuarios_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "auditorias" ADD CONSTRAINT "auditorias_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_inquilino_id_inquilinos_id_fk" FOREIGN KEY ("inquilino_id") REFERENCES "public"."inquilinos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_contrato_id_contratos_id_fk" FOREIGN KEY ("contrato_id") REFERENCES "public"."contratos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contrato_renovacoes" ADD CONSTRAINT "contrato_renovacoes_contrato_id_contratos_id_fk" FOREIGN KEY ("contrato_id") REFERENCES "public"."contratos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contratos" ADD CONSTRAINT "contratos_inquilino_id_inquilinos_id_fk" FOREIGN KEY ("inquilino_id") REFERENCES "public"."inquilinos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notificacoes" ADD CONSTRAINT "notificacoes_inquilino_id_inquilinos_id_fk" FOREIGN KEY ("inquilino_id") REFERENCES "public"."inquilinos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notificacoes" ADD CONSTRAINT "notificacoes_cobranca_id_cobrancas_id_fk" FOREIGN KEY ("cobranca_id") REFERENCES "public"."cobrancas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notificacoes" ADD CONSTRAINT "notificacoes_contrato_id_contratos_id_fk" FOREIGN KEY ("contrato_id") REFERENCES "public"."contratos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_cobranca_id_cobrancas_id_fk" FOREIGN KEY ("cobranca_id") REFERENCES "public"."cobrancas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_registrado_por_id_usuarios_id_fk" FOREIGN KEY ("registrado_por_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auditorias_entidade_idx" ON "auditorias" USING btree ("entidade","entidade_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cobrancas_inquilino_competencia_uq" ON "cobrancas" USING btree ("inquilino_id","competencia");--> statement-breakpoint
CREATE INDEX "cobrancas_status_idx" ON "cobrancas" USING btree ("status");--> statement-breakpoint
CREATE INDEX "cobrancas_vencimento_idx" ON "cobrancas" USING btree ("vencimento");--> statement-breakpoint
CREATE INDEX "renovacoes_contrato_idx" ON "contrato_renovacoes" USING btree ("contrato_id");--> statement-breakpoint
CREATE INDEX "contratos_inquilino_idx" ON "contratos" USING btree ("inquilino_id");--> statement-breakpoint
CREATE INDEX "contratos_status_idx" ON "contratos" USING btree ("status");--> statement-breakpoint
CREATE INDEX "inquilinos_nome_idx" ON "inquilinos" USING btree ("nome");--> statement-breakpoint
CREATE INDEX "inquilinos_cpf_idx" ON "inquilinos" USING btree ("cpf");--> statement-breakpoint
CREATE INDEX "logs_origem_idx" ON "logs_integracao" USING btree ("origem","criado_em");--> statement-breakpoint
CREATE INDEX "notificacoes_status_idx" ON "notificacoes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pagamentos_cobranca_idx" ON "pagamentos" USING btree ("cobranca_id");--> statement-breakpoint
CREATE INDEX "sessoes_usuario_idx" ON "sessoes" USING btree ("usuario_id");