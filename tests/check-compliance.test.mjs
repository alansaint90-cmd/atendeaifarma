#!/usr/bin/env node
/**
 * Trava do check-compliance.
 *
 * O auditor precisa reconhecer os helpers da base (`...colunasAuditoria`,
 * `vivos()`) e as excecoes escritas (marcadores, `src/components/ui/`) SEM
 * virar um carimbo que aprova qualquer coisa. Este teste prova as duas metades:
 * o que e correto passa, o que e violacao continua sendo acusado.
 *
 * Portao que da falso positivo em codigo correto e portao que a equipe aprende
 * a ignorar. E o inverso tambem vale: excecao sem trava vira escape hatch.
 *
 * As fixtures sao montadas em tempo de execucao (concatenando os nomes) para
 * que este proprio arquivo nao seja lido como codigo de verdade pelo auditor.
 *
 * Uso: node tests/check-compliance.test.mjs
 */
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const AQUI = dirname(fileURLToPath(import.meta.url));
const AUDITOR = resolve(AQUI, "../scripts/check-compliance.mjs");

const PG = "pg" + "Table";
const TS = "tim" + "estamp";

/** Tabela na forma objeto. */
const tabela = (nome, corpo) =>
  `export const ${nome} = ${PG}("${nome}", { id: text("id").primaryKey(), ${corpo} });`;

/** Consulta com o `.from(` montado em tempo de execucao. */
const consulta = (onde) =>
  `export async function listar() { return db.se` + `lect().fr` + `om(t)${onde}; }`;

/** Arquivo com `linhas` linhas de codigo inofensivo. */
const arquivoLongo = (linhas) =>
  Array.from({ length: linhas }, (_, i) => `export const constante${i} = ${i};`).join("\n");

const QUATRO = 'created_at: x, updated_at: x, deleted_at: x, is_deleted: x';

const CASOS = {
  "src/lib/operacao/excluir-contato.ts": "export const inseguro = true;",
  "src/components/operacao/acoes-contato.tsx": "export const inseguro = true;",
  "src/lib/farmacia/campanhas/schema.ts": "export const intervalo = 0;",
  "src/lib/operacao/apagar-conversa.ts": "export const inseguro = true;",
  "src/lib/agent/worker.ts": "export const inseguro = true;",
  "src/components/operacao/acoes-conversa.tsx": "export const inseguro = true;",
  "src/lib/farmacia/campanhas/repository.ts": "export const inseguro = true;",
  "src/lib/agendamentos/fila-followups.ts": "export const inseguro = true;",
  "src/lib/agendamentos/fila-repository.ts": "export const inseguro = true;",
  "src/lib/evolution/config-envio.ts": "export const inseguro = true;",
  "src/lib/farmacia/midia-manual.ts": "export const tipos = ['image','audio'];",
  "src/app/api/farmacia/midia/[id]/leitura/route.ts": 'export const POST = () => Response.json({ texto: "privado" });',
  "src/lib/farmacia/midia-historico.ts": "export const recuperar = () => 'sem verificar operador ou registros vivos';",
  "src/lib/farmacia/atendimento.ts": "export const enviarManual = () => 'sem validação';",
  "src/lib/farmacia/consultas.ts": "export const painelFarmacia = () => 'sem período';",
  "src/lib/operacao/limites.ts": "export const LIMITE_CONTATOS = 100;",
  "src/lib/operacao/consultas.ts": "export const listar = () => 'LIMIT 100';",
  "src/lib/farmacia/agente.ts": "export function responder(produtos) { return produtos.map(p => p.nome); }",
  "src/lib/farmacia/catalogo.ts": "export function buscar(termo) { return consultarNomeESkuJuntos(termo); }",
  "src/lib/farmacia/tekfarma/catalogo.ts": 'export const sql = `SELECT DESCRICAO FROM "PRODUTO_ONLINE" WHERE DESCRICAO CONTAINING ${termo}`;',
  "src/lib/farmacia/tekfarma/resposta.ts": 'export const responder = () => ["Temos em estoque. É só isso mesmo ou gostaria de algo mais?"];',
  "src/lib/farmacia/escolha-apresentacao.ts": 'export const mensagensDeApresentacoes = (lista) => [lista + perguntaApresentacao];',
  "src/lib/farmacia/compra-assistida/repositorio.ts": 'export function salvar(compra) { return compra; }',
  "src/lib/farmacia/compra-assistida/fluxo.ts": 'export const oferecer = () => ({ encaminharEntrega: true });',
  "src/lib/operacao/transferir.ts": 'export async function transferirAtendimento() { return true; }',
  "src/lib/farmacia/tekfarma/copia.ts": 'export async function salvarCopia() { return guardar("sem autorização"); }',
  "src/lib/farmacia/tekfarma/painel.ts": 'export async function atualizar(fontes) { return fontes.salvar(await fontes.consultar()); }',
  "src/lib/farmacia/tekfarma/atualizacao.ts": 'export async function atualizar() { return consultarFirebird(); }',
  "src/lib/farmacia/importacao.ts": "export async function importarProdutos() { return 'importado'; }",
  "src/lib/consultas/fluxo.ts": "export function escolher() { return 'qualquer data'; }",
  "src/lib/consultas/repository.ts": "export async function reservarConsulta() { return 'confirmada'; }",
  "src/fabrica-boa.ts": `const datas = () => ({ ${QUATRO} }); const audit = () => ({ ...datas(), modified_by: x }); ${tabela("fabrica_boa", "...audit()")}`,
  "src/fabrica-incompleta.ts": `const audit = () => ({ ${QUATRO} }); ${tabela("fabrica_incompleta", "...audit()")}`,
  "src/fabrica-falsa.ts": `const audit = () => ({ observacao: "modified_by created_at updated_at deleted_at is_deleted" }); ${tabela("fabrica_falsa", "...audit()")}`,
  "src/fabrica-desconhecida.ts": tabela("fabrica_desconhecida", "...audit()"),
  "src/pacote.ts": [
    "export const colunasAuditoria = {",
    '  created_at: instante("created_at").notNull().defaultNow(),',
    '  updated_at: instante("updated_at").notNull().defaultNow(),',
    '  deleted_at: instante("deleted_at"),',
    '  is_deleted: boolean("is_deleted").notNull().default(false),',
    '  modified_by: uuid("modified_by").notNull(),',
    "};",
    'export const naoEAuditoria = { foo: text("foo"), bar: text("bar") };',
  ].join("\n"),

  // --- tabelas ---
  "src/boa.ts": tabela("boa", "...colunasAuditoria"),
  "src/boa-callback.ts":
    `export const cb = ${PG}("cb", (t) => ({ id: t.text("id"), ...colunasAuditoria }));`,
  "src/ruim-sem-nada.ts": tabela("ruim", 'nome: text("nome")'),
  "src/ruim-spread-falso.ts": tabela("disfarcada", "...naoEAuditoria"),
  "src/ruim-sem-autoria.ts": tabela("sem_autoria", QUATRO),
  "src/boa-user-id.ts": tabela("com_user_id", `${QUATRO}, user_id: x`),
  "src/ruim-callback.ts": `export const cb2 = ${PG}("cb2", (t) => ({ id: t.text("id") }));`,
  "src/framework-marcada.ts": [
    "// compliance:framework — a lib de auth apaga a sessao fisicamente;",
    "// o ciclo de vida fica na trilha de eventos de login.",
    tabela("usuarios_sessoes", 'token: text("token").notNull()'),
  ].join("\n"),
  "src/framework-sem-marcador.ts": tabela("usuarios_totp", 'segredo: text("segredo")'),

  // --- consultas ---
  "src/query-ruim.ts": consulta(""),
  "src/query-helper.ts": consulta(".where(vivos(t))"),
  "src/query-camel.ts": consulta(".where(eq(t.isDeleted, false))"),
  "src/query-find-ruim.ts": "export const f = () => db.qu" + "ery.usuarios.findMany();",

  // --- linha a linha ---
  "src/delete-tx.ts": "export const apagar = (tx, t) => tx.del" + "ete(t);",
  "src/delete-sql.ts": "export const q = sql`DEL" + "ETE FROM usuarios`;",
  "src/timestamp-cru.ts": `export const c = { criado: ${TS}("criado") };`,
  "src/timestamp-bom.ts": `export const c = { criado: ${TS}("criado", { precision: 3, withTimezone: true }) };`,
  "src/fk-sem-regra.ts": "export const c = uuid('pai_id').refer" + "ences(() => pais.id);",
  "src/fk-com-regra.ts":
    "export const c = uuid('pai_id').refer" + 'ences(() => pais.id, { onDelete: "restrict", onUpdate: "restrict" });',
  "src/mojibake.ts": `export const titulo = "Automa${String.fromCharCode(0xc3, 0xa7)}${String.fromCharCode(0xc3, 0xb5)}es";`,
  "src/escape.tsx": "export const T = () => <p>Automa" + "\\" + "u00e7" + "oes</p>;",
  "src/acento-ok.tsx": "export const T = () => <p>Automações</p>;",
  "src/app/api/settings/integrations/route.ts": "export async function GET() { const acesso = await administradorHttp(\"admin\"); return acesso; }",
  "src/app/api/settings/agent/route.ts": "export async function GET() { const acesso = await administradorHttp(); return acesso; }",
  "src/lib/chatbots/defaults.ts": "export const chatbotExample = { context: 'Roteiro antigo' };",
  "src/components/chatbots/page.tsx": "export const importar = () => localStorage.getItem('antigo');",
  "src/lib/chatbots/prompt-servidor.ts": "export const montar = (contextoGeral) => contextoGeral;",
  "src/lib/farmacia/interpretar.ts": "export const interpretar = () => ({ instructions: 'Ignora o prompt salvo' });",
  "src/lib/farmacia/oferta-local.ts": "export const ofertar = (produtos) => produtos.map(p => p.nome);",
  "src/lib/farmacia/oferta-lista.ts": "export const consultarLista = (nomes) => nomes.join(' e ');",
  "src/lib/farmacia/avisos-atendimento.ts": "export const notificarSolicitacaoDePreco = async () => true;",
  "src/lib/farmacia/fila-avisos-atendimento.ts": "export const enfileirarAvisoAtendimento = async () => true;",
  "src/lib/operacao/atribuir-ia.ts": "export const registrarEnvioIa = async () => true;",
  "src/lib/farmacia/edicao-pedido-local.ts": "export const manterItensPedidoLocal = async () => true;",
  "src/lib/farmacia/estoque-painel.ts": "export const consultarMovimentacao = () => [{ variacao: 999 }];",
  "src/lib/agent/processor.ts": "export const processar = (resposta) => enviar(resposta);",
  "src/lib/agent/consulta-estoque.ts": "export const consultar = () => enviar('Sem produto');",
  "src/lib/agent/store.ts": "export const historico = (cliente) => cliente.lrange('history', 0, -1);",
  "src/lib/agent/worker.ts": "export const runAgentTick = async () => true;",
  "src/lib/agent/turno-texto.ts": "export const prepararTurno = (texto) => texto;",
  "src/lib/evolution/instancias.ts": "export const instanciasConfiguradas = () => [];",
  "src/lib/agendamentos/worker.ts": "export const processarAgendamento = async () => true;",
  "src/lib/evolution/queue.ts": "export const enqueueEvolutionEvent = async () => true;",
  "src/components/agent-settings.tsx": "export const T = () => <textarea name='AI_SYSTEM_PROMPT' />;",
};

const dir = mkdtempSync(join(tmpdir(), "compliance-"));
try {
  for (const [nome, conteudo] of Object.entries(CASOS)) {
    mkdirSync(dirname(join(dir, nome)), { recursive: true });
    writeFileSync(join(dir, nome), conteudo, "utf8");
  }
  // Primitivo vendorizado do shadcn: passa do limite e NAO e acusado.
  mkdirSync(join(dir, "src", "components", "ui"), { recursive: true });
  writeFileSync(join(dir, "src", "components", "ui", "grande.tsx"), arquivoLongo(600), "utf8");
  // Codigo nosso do mesmo tamanho: continua reprovando.
  mkdirSync(join(dir, "src", "components", "comum"), { recursive: true });
  writeFileSync(join(dir, "src", "components", "comum", "grande.tsx"), arquivoLongo(600), "utf8");

  const execucao = spawnSync(process.execPath, [AUDITOR, "--json"], { cwd: dir, encoding: "utf8" });
  assert.ok(execucao.stdout, execucao.stderr || execucao.error?.message || `Auditor nao retornou JSON. status=${execucao.status ?? "nulo"} signal=${execucao.signal ?? "nulo"}`);
  const saida = execucao.stdout; // exit 1 quando ha erro: esperado, o relatorio vem no stdout
  const r = JSON.parse(saida);
  const ids = (arquivo) => r.findings.filter((f) => f.file.endsWith(arquivo)).map((f) => f.id);
  const passa = (arquivo) => () => assert.deepEqual(ids(arquivo), [], `${arquivo} foi acusado`);
  const reprova = (arquivo, id) => () =>
    assert.ok(ids(arquivo).includes(id), `${arquivo} passou batido (esperado ${id})`);

  /** @type {[string, () => void][]} */
  const CHECAGENS = [
    ["contato sem versão, permissão e auditoria reprova", reprova("operacao/excluir-contato.ts", "conversa-exclusao-segura")],
    ["contato sem confirmação bloqueada reprova", reprova("operacao/acoes-contato.tsx", "conversa-exclusao-segura")],
    ["campanha sem limite de intervalo reprova", reprova("farmacia/campanhas/schema.ts", "campanha-intervalo")],
    ["exclusão sem papel, versão e auditoria reprova", reprova("operacao/apagar-conversa.ts", "conversa-exclusao-segura")],
    ["agente sem proteção de conversa apagada reprova", reprova("agent/worker.ts", "conversa-exclusao-segura")],
    ["agrupamento de texto exige prazo e guarda atômica", reprova("agent/turno-texto.ts", "agente-agrupamento-texto")],
    ["exclusão sem confirmação bloqueada reprova", reprova("operacao/acoes-conversa.tsx", "conversa-exclusao-segura")],
    ["mídia sem vídeo, documento e figurinha reprova", reprova("farmacia/midia-manual.ts", "farmacia-envio-humano")],
    ["histórico de mídia sem operador e registros vivos reprova", reprova("farmacia/midia-historico.ts", "farmacia-midia-historica")],
    ["leitura de imagem sem operador e origem protegida reprova", reprova("api/farmacia/midia/[id]/leitura/route.ts", "farmacia-midia-historica")],
    ["envio humano sem canal próprio e validação de mídia reprova", reprova("farmacia/atendimento.ts", "farmacia-envio-humano")],
    ["dashboard sem período validado em Brasília reprova", reprova("farmacia/consultas.ts", "farmacia-painel-periodo")],
    ["pedidos sem filtros e indicadores reais reprovam", reprova("farmacia/consultas.ts", "pedidos-filtros-reais")],
    ["oferta sem filtro de disponíveis e marca de acompanhamento reprova", reprova("farmacia/oferta-local.ts", "farmacia-oferta-disponivel")],
    ["campanha sem elegibilidade e trava reprova", reprova("farmacia/campanhas/repository.ts", "campanha-elegibilidade")],
    ["follow-up sem fila real e auditoria reprova", reprova("agendamentos/fila-followups.ts", "fila-followup-real")],
    ["restauração sem cancelamento seguro reprova", reprova("agendamentos/fila-repository.ts", "fila-restauracao-segura")],
    ["configuração de envio sem projeção e chip reprova", reprova("evolution/config-envio.ts", "envio-configuracao-estrita")],
    ["pedido sem fluxo persistido reprova", reprova("farmacia/agente.ts", "farmacia-pedido-cliente")],
    ["consulta de chave Pix sem resposta própria reprova", reprova("farmacia/agente.ts", "farmacia-pix-consulta-chave")],
    ["Pix na compra assistida sem usar a chave configurada reprova", reprova("farmacia/compra-assistida/fluxo.ts", "farmacia-pix-consulta-chave")],
    ["limite de contatos diferente de 150 reprova", reprova("operacao/limites.ts", "contatos-limite-150")],
    ["consulta sem limite compartilhado reprova", reprova("operacao/consultas.ts", "contatos-limite-150")],
    ["busca sem separar identificador de apresentação reprova", reprova("farmacia/catalogo.ts", "farmacia-oferta-disponivel")],
    ["busca TekFarma livre sem nome completo e parametrização reprova", reprova("farmacia/tekfarma/catalogo.ts", "tekfarma-somente-leitura")],
    ["oferta TekFarma sem formatação em três balões reprova", reprova("farmacia/tekfarma/resposta.ts", "farmacia-oferta-tres-baloes")],
    ["formatação que não separa a lista da pergunta reprova", reprova("farmacia/escolha-apresentacao.ts", "farmacia-oferta-tres-baloes")],
    ["lembrete de oferta sem confirmação e verificação de resposta reprova", reprova("agent/worker.ts", "farmacia-lembrete-oferta")],
    ["compra assistida sem origem e trilha transacional reprova", reprova("farmacia/compra-assistida/repositorio.ts", "farmacia-compra-assistida")],
    ["oferta que encaminha antes do pagamento reprova", reprova("farmacia/compra-assistida/fluxo.ts", "farmacia-compra-assistida")],
    ["pedido local sem reconhecimento de quantidade curta reprova", reprova("farmacia/agente.ts", "farmacia-quantidade-fechamento")],
    ["compra assistida sem reconhecer pedido de acréscimo reprova", reprova("farmacia/compra-assistida/fluxo.ts", "farmacia-quantidade-fechamento")],
    ["lista de compras sem consultar separadamente e gravar as ofertas assistidas reprova", reprova("farmacia/oferta-lista.ts", "farmacia-oferta-lista")],
    ["agente sem intenção, cotação e termo declarado reprova", reprova("farmacia/agente.ts", "farmacia-intencao-comercial")],
    ["edição sem resolver apresentações, trava e auditoria reprova", reprova("farmacia/edicao-pedido-local.ts", "farmacia-intencao-comercial")],
    ["aviso de preço sem mensagem de origem e fila real reprova", reprova("farmacia/avisos-atendimento.ts", "farmacia-aviso-preco")],
    ["encaminhamento fora da farmácia sem pausa e fila transacionais reprova", reprova("operacao/transferir.ts", "farmacia-aviso-atendimento")],
    ["fila de encaminhamento sem origem autenticada reprova", reprova("farmacia/fila-avisos-atendimento.ts", "farmacia-aviso-atendimento")],
    ["entrega encaminhada sem aviso na transação reprova", reprova("operacao/atribuir-ia.ts", "farmacia-aviso-atendimento")],
    ["cópia TekFarma sem autorização, versão e auditoria reprova", reprova("farmacia/tekfarma/copia.ts", "tekfarma-copia-painel")],
    ["cópia TekFarma baseada em leitura incompleta reprova", reprova("farmacia/tekfarma/painel.ts", "tekfarma-copia-painel")],
    ["atualização TekFarma sem janela Redis e publicação auditada reprova", reprova("farmacia/tekfarma/atualizacao.ts", "tekfarma-atualizacao-automatica")],
    ["estoque sem ordem alfabética normalizada reprova", reprova("farmacia/catalogo.ts", "farmacia-ordem-alfabetica")],
      ["gráfico sem período, autorização e movimentos reais reprova", reprova("farmacia/estoque-painel.ts", "estoque-grafico-real")],
    ["importação sem transação única e validação reprova", reprova("farmacia/importacao.ts", "farmacia-importacao")],
    ["consulta sem validação, trava e auditoria reprova", reprova("consultas/repository.ts", "consulta-confirmacao")],
    ["escolha sem preservar data e horário permitido reprova", reprova("consultas/fluxo.ts", "consulta-escolha")],
    ["fábricas locais compostas passam", passa("fabrica-boa.ts")],
    ["fábrica incompleta reprova", reprova("fabrica-incompleta.ts", "tabela-sem-auditoria")],
    ["texto não substitui colunas", reprova("fabrica-falsa.ts", "tabela-sem-auditoria")],
    ["fábrica de outro arquivo não isenta tabela", reprova("fabrica-desconhecida.ts", "tabela-sem-auditoria")],
    ["tabela com ...colunasAuditoria passa", passa("src/boa.ts")],
    ["tabela na forma callback com pacote passa", passa("src/boa-callback.ts")],
    ["tabela com user_id como autoria passa", passa("src/boa-user-id.ts")],
    ["tabela sem auditoria reprova", reprova("ruim-sem-nada.ts", "tabela-sem-auditoria")],
    ["spread de objeto qualquer reprova", reprova("ruim-spread-falso.ts", "tabela-sem-auditoria")],
    ["tabela sem modified_by reprova", reprova("ruim-sem-autoria.ts", "tabela-sem-auditoria")],
    ["tabela callback sem auditoria reprova", reprova("ruim-callback.ts", "tabela-sem-auditoria")],
    ["tabela marcada compliance:framework passa", passa("framework-marcada.ts")],
    ["tabela de framework sem marcador reprova", reprova("framework-sem-marcador.ts", "tabela-sem-auditoria")],

    ["consulta com vivos() passa", passa("query-helper.ts")],
    ["consulta com isDeleted passa", passa("query-camel.ts")],
    ["consulta sem filtro avisa", reprova("query-ruim.ts", "query-sem-filtro")],
    ["findMany sem filtro avisa", reprova("query-find-ruim.ts", "query-sem-filtro")],

    ["tx.delete reprova", reprova("delete-tx.ts", "delete-fisico")],
    ["DELETE FROM reprova", reprova("delete-sql.ts", "delete-fisico")],
    ["timestamp sem precision reprova", reprova("timestamp-cru.ts", "timestamp-cru")],
    ["timestamp com precision passa", passa("timestamp-bom.ts")],
    ["FK sem onDelete reprova", reprova("fk-sem-regra.ts", "fk-sem-ondelete")],
    ["FK com onDelete passa", passa("fk-com-regra.ts")],
    ["mojibake reprova", reprova("mojibake.ts", "texto-cru")],
    ["escape unicode em .tsx reprova", reprova("escape.tsx", "texto-cru")],
    ["acento escrito direto passa", passa("acento-ok.tsx")],
    ["configurações não aceitam leitura de gerente", reprova("settings/integrations/route.ts", "config-super-admin")],
    ["leitura de configurações por super administrador passa", passa("settings/agent/route.ts")],
    ["modelo inicial com roteiro comercial reprova", reprova("chatbots/defaults.ts", "prompt-legado")],
    ["importação automática do navegador reprova", reprova("chatbots/page.tsx", "prompt-legado")],
    ["orquestrador no prompt do chatbot reprova", reprova("chatbots/prompt-servidor.ts", "orquestrador-legado")],
    ["instrução de estoque real ausente reprova", reprova("chatbots/prompt-servidor.ts", "estoque-real")],
    ["agente da farmácia sem prompt salvo e operação estrita reprova", reprova("farmacia/interpretar.ts", "farmacia-prompt")],
    ["resposta sem tratamento de nome reprova", reprova("agent/processor.ts", "nome-cliente")],
    ["consulta sem prazo persistente e encaminhamento interno reprova", reprova("agent/consulta-estoque.ts", "farmacia-consulta-em-etapas")],
    ["resposta sem consulta direta da agenda reprova", reprova("agent/processor.ts", "consulta-disponibilidade")],
    ["nome sem persistência separada reprova", reprova("agent/store.ts", "nome-cliente")],
    ["worker sem pausa manual reprova", reprova("agent/worker.ts", "pausa-manual")],
    ["worker sem revalidação do Modo teste reprova", reprova("agent/worker.ts", "agente-modo-teste")],
    ["worker sem seleção da instância reprova", reprova("agent/worker.ts", "isolamento-instancias")],
    ["configuração sem terceiro chip reprova", reprova("evolution/instancias.ts", "isolamento-instancias")],
    ["agendamento sem revalidar chip reprova", reprova("agendamentos/worker.ts", "isolamento-instancias")],
    ["webhook sem registro da pausa reprova", reprova("evolution/queue.ts", "pausa-manual")],
    ["orquestrador na tela de configurações reprova", reprova("agent-settings.tsx", "orquestrador-legado")],

    ["primitivo de 600 linhas em components/ui passa", passa("components/ui/grande.tsx")],
    ["arquivo de 600 linhas fora de ui reprova", reprova("components/comum/grande.tsx", "arquivo-grande")],
  ];

  for (const [nome, checar] of CHECAGENS) {
    checar();
    console.log(`  ok  ${nome}`);
  }
  console.log(`OK — ${CHECAGENS.length}/${CHECAGENS.length} checagens do check-compliance.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
