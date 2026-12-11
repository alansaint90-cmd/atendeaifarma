#!/usr/bin/env node
// @ts-check
/**
 * check-compliance.mjs — Auditor de conformidade da Estrutura Base. Uso:
 *   node scripts/check-compliance.mjs                # escaneia src/ (ou cwd)
 *   node scripts/check-compliance.mjs --file <path>  # escaneia um arquivo
 *   node scripts/check-compliance.mjs --json         # saida JSON (CI/IA)
 *   node scripts/check-compliance.mjs --quiet        # so erros (esconde avisos)
 *   node scripts/check-compliance.mjs --help — exit 1 para ERROS, 0 caso contrário.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, extname, relative, basename, resolve } from "node:path";
import { colunasDasFabricas } from "./colunas-fabricas.mjs";
import { regrasCampanhas } from "./regras-campanhas.mjs"; import { regrasConversas } from "./regras-conversas.mjs"; const ROOT = process.cwd(); const MAX_LINES = 500;
/**
 * Excecao de caminho do limite de linhas. `src/components/ui/` e codigo de
 * terceiro vendorizado pelo CLI do shadcn, que a regra proibe editar. Vale SO
 * para `arquivo-grande` — as demais regras continuam valendo la dentro.
 */
const ISENTOS_DE_TAMANHO = ["src/components/ui/"];
const IGNORE_DIRS = new Set([
  "node_modules", ".next", ".git", "dist", "build", "coverage",
  ".turbo", "out", ".vercel", ".lixo-quarentena",
  "templates", // padroes-ouro com imports de exemplo, nao escanear
  "migrations", "drizzle", // SQL gerado por drizzle-kit
]);

const CODE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]); const JSX_EXT = new Set([".tsx", ".jsx"]); const SQL_EXT = new Set([".sql"]);
// Os proprios scripts de auditoria contem os padroes proibidos como DEFINICAO
// de regra (ex.: o regex que detecta Prisma). Nunca auto-sinalizar.
const SKIP_FILES = new Set(["check-compliance.mjs", "project-map.mjs"]);
/**
 * `vale_em_comentario`: a regra dispara mesmo em linha de comentario.
 * @type {{id:string,level:'error'|'warn',re:RegExp,msg:string,ext?:Set<string>,vale_em_comentario?:boolean}[]}
 */
const LINE_RULES = [
  {
    id: "prisma",
    level: "error",
    re: /@prisma\/client|new\s+PrismaClient|from\s+["']prisma["']|require\(["']@prisma\/client["']\)/,
    msg: "Prisma detectado. Este projeto usa Drizzle ORM. Remova o Prisma.",
  },
  {
    id: "sqlite",
    level: "error",
    re: /better-sqlite3|drizzle-orm\/better-sqlite3|from\s+["']sqlite3?["']|:memory:/,
    msg: "SQLite detectado. Este projeto usa PostgreSQL em todos os ambientes.",
  },
  {
    id: "delete-fisico",
    level: "error",
    // `tx.delete(` (dentro de transacao) e `DELETE FROM` (SQL cru) sao os dois
    // caminhos que o codigo novo usaria sem perceber.
    re: /\b(db|tx|trx)\.delete\s*\(|\.deleteMany\s*\(|\bdrizzle[\w.]*\.delete\s*\(|\bDELETE\s+FROM\b/i,
    msg: "Delete fisico detectado. Use soft delete (marcaDeExclusao em src/lib/db/soft-delete.ts).",
  },
  {
    id: "drop-destrutivo",
    level: "error",
    ext: SQL_EXT,
    re: /\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i,
    msg: "DROP destrutivo em SQL. Proibido dropar estruturas de dados.",
  },
  {
    id: "segredo",
    level: "error",
    vale_em_comentario: true,
    // `sk-ant-…`/`sk-proj-…` tem hifen no meio; PKCS#8 comeca sem o algoritmo.
    re: /sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN\s+((RSA|EC|DSA|OPENSSH|ENCRYPTED)\s+)?PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}/,
    msg: "Possivel segredo/credencial hardcoded. Mova para variavel de ambiente.",
  },
  {
    id: "timestamp-cru",
    level: "error",
    ext: CODE_EXT,
    // O Postgres guarda microssegundo; o Date do JS, milissegundo. Sem
    // precision 3, `eq(updated_at, valorDaTela)` nunca bate e toda edicao
    // legitima e recusada como colisao.
    re: /\btimestamp\s*\(\s*["'`][^"'`]+["'`]\s*\)/,
    msg: "timestamp() sem opcoes. Use instante() de src/lib/db/schema/_compartilhado.ts (timestamptz(3)).",
  },
  {
    id: "fk-sem-ondelete",
    level: "error",
    ext: CODE_EXT,
    re: /\.references\s*\(\s*\(\s*\)\s*=>\s*[\w.]+\s*\)/,
    msg: 'FK sem regra explicita. Use .references(() => pai.id, { onDelete: "restrict", onUpdate: "restrict" }).',
  },
  {
    id: "texto-cru",
    level: "error",
    ext: CODE_EXT,
    vale_em_comentario: true,
    // Mojibake: arquivo UTF-8 lido como cp1252 e regravado (acento vira `Ã` + outro).
    re: /[\u00C3\u00C2][\u0080-\u00BF]|\u00E2\u20AC/,
    msg: "Texto acentuado quebrado (mojibake). Os arquivos sao UTF-8: reescreva o caractere acentuado.",
  },
  {
    id: "texto-cru",
    level: "error",
    ext: JSX_EXT,
    // Em texto JSX o escape nao e interpretado: a tela mostra a barra e o codigo, nao o acento.
    re: /\\u00[c-fC-F][0-9a-fA-F]/,
    msg: "Escape unicode literal em .tsx/.jsx. Escreva o caractere acentuado direto.",
  },
  {
    id: "cascade",
    level: "warn",
    re: /onDelete:\s*["']cascade["']/i,
    msg: "CASCADE em FK. Preferir RESTRICT para dados criticos.",
  },
  {
    id: "onupdate-updated-at",
    level: "warn",
    re: /updated_at.*\$onUpdate|\$onUpdate.*updated_at/,
    msg: "$onUpdate em updated_at: todo UPDATE de sistema envelhece a trava de colisao. Grave updated_at na action.",
  },
];

// ---------------------------------------------------------------------------
// Coleta de arquivos
// ---------------------------------------------------------------------------

/** @param {string} dir @param {string[]} acc */
function walk(dir, acc) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (IGNORE_DIRS.has(e.name)) continue;
      walk(full, acc);
    } else if (e.isFile()) {
      if (SKIP_FILES.has(e.name)) continue;
      const ext = extname(e.name);
      if (CODE_EXT.has(ext) || SQL_EXT.has(ext)) acc.push(full);
    }
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Checagem de tabelas Drizzle (pgTable sem colunas de auditoria)
// ---------------------------------------------------------------------------

const AUDIT_COLS = ["created_at", "updated_at", "deleted_at", "is_deleted"];
/** Coluna de autoria: basta uma das duas. */
const RASTREIO = ["modified_by", "user_id"];
const TODAS = [...AUDIT_COLS, ...RASTREIO];

/**
 * Marcadores de excecao, escritos em comentario nas linhas acima do pgTable,
 * SEMPRE com a justificativa ao lado. Nao sao escape hatch generico.
 *
 * - `compliance:append-only`: a trilha de auditoria. Log que pode ser alterado
 *   ou "soft deletado" nao e trilha — ela nao tem updated_at/deleted_at/is_deleted.
 * - `compliance:framework`: tabela governada pela biblioteca de auth (ex.: o
 *   Better Auth apaga sessao e verificacao fisicamente e nao tem soft delete).
 *   `is_deleted = false` numa linha que a lib vai apagar e mentira gravada.
 */
const MARCADORES = ["compliance:append-only", "compliance:framework"];

/**
 * Devolve o trecho `{ ... }` que comeca em `openIdx`, balanceando as chaves.
 * @param {string} content @param {number} openIdx @returns {string|null}
 */
function corpoDoObjeto(content, openIdx) {
  if (content[openIdx] !== "{") return null;
  let depth = 0;
  for (let i = openIdx; i < content.length; i++) {
    const c = content[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return content.slice(openIdx, i + 1);
    }
  }
  return null;
}

/**
 * Objetos que EMPACOTAM colunas de auditoria para serem espalhados nas tabelas
 * (`...colunasAuditoria`). Mapeia nome do pacote -> colunas que ele fornece.
 * Sem isto, o padrao que a propria base recomenda seria acusado em toda tabela.
 * @type {Map<string, Set<string>>}
 */
const PACOTES_AUDITORIA = new Map();

/**
 * Pre-passada: acha `const NOME = { ... }` que declare colunas de auditoria.
 * @param {string[]} files
 */
function coletarPacotesDeAuditoria(files) {
  for (const file of files) {
    if (!CODE_EXT.has(extname(file))) continue;
    let content;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const re = /(?:export\s+)?const\s+(\w+)\s*=\s*\{/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      const nome = m[1];
      const corpo = corpoDoObjeto(content, m.index + m[0].length - 1);
      if (!corpo) continue;
      const fornece = TODAS.filter((c) => corpo.includes(c));
      if (fornece.length === 0) continue;
      const acumulado = PACOTES_AUDITORIA.get(nome) ?? new Set();
      for (const c of fornece) acumulado.add(c);
      PACOTES_AUDITORIA.set(nome, acumulado);
    }
  }
}

/**
 * Extrai o corpo de cada pgTable('nome', { ... }) — ou da forma callback
 * pgTable('nome', (t) => ({ ... })) — e verifica as colunas.
 * @param {string} content @param {string} file @param {Finding[]} findings
 */
function checkDrizzleTables(content, file, findings) {
  const fabricas = colunasDasFabricas(content, TODAS);
  const re = /pgTable\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*(?:\(?\s*\w*\s*\)?\s*=>\s*\(\s*)?\{/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const tableName = m[1];
    // Janela acima da declaracao: o marcador precisa estar perto da tabela.
    const janela = content.slice(Math.max(0, m.index - 600), m.index);
    if (MARCADORES.some((mk) => janela.includes(mk))) continue;
    const body = corpoDoObjeto(content, m.index + m[0].length - 1);
    if (!body) continue;

    // So conta o pacote que REALMENTE declara a coluna: espalhar um objeto
    // qualquer nao isenta a tabela.
    const viaPacote = new Set();
    for (const s of body.matchAll(/\.\.\.(\w+)(\s*\(\s*\))?/g)) {
      const pacote = s[2] ? fabricas.get(s[1]) : PACOTES_AUDITORIA.get(s[1]);
      for (const col of pacote ?? []) viaPacote.add(col);
    }
    const tem = (col) => body.includes(col) || viaPacote.has(col);

    const missing = AUDIT_COLS.filter((col) => !tem(col));
    if (!RASTREIO.some(tem)) missing.push("modified_by (ou user_id)");
    if (missing.length > 0) {
      const line = content.slice(0, m.index).split("\n").length;
      findings.push({
        level: "error",
        id: "tabela-sem-auditoria",
        file,
        line,
        msg: `Tabela "${tableName}" sem colunas de auditoria: ${missing.join(", ")}.`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Checagem heuristica: query sem filtro is_deleted
// ---------------------------------------------------------------------------

// Helpers que JA aplicam o filtro de soft delete. Registre aqui o helper novo
// que o projeto adotar — nome fora desta lista vira aviso falso.
const HELPERS_SOFT_DELETE =
  /\b(vivos|travaDeColisao|marcaDeExclusao|ativo|ativos|ativoPorId|contarAtivos)\s*\(/;

const RE_FIND = /\.query\.\w+\.find(Many|First)\s*\(/;

/** @param {string} content @param {string} file @param {Finding[]} findings */
function checkSoftDeleteFilter(content, file, findings) {
  const temSelect = /\.from\s*\(/.test(content) && /\.select\s*\(/.test(content);
  const temFind = RE_FIND.test(content);
  if (!temSelect && !temFind) return;
  // `is_deleted` e o nome da coluna; `isDeleted` e o nome em camelCase.
  if (/is_deleted|isDeleted/.test(content)) return;
  if (HELPERS_SOFT_DELETE.test(content)) return;
  const idx = temSelect ? content.search(/\.from\s*\(/) : content.search(RE_FIND);
  const line = content.slice(0, idx).split("\n").length;
  findings.push({
    level: "warn",
    id: "query-sem-filtro",
    file,
    line,
    msg: "Arquivo consulta o banco mas nunca filtra is_deleted. Use vivos() de src/lib/db/soft-delete.ts.",
  });
}

// ---------------------------------------------------------------------------
// Analise de um arquivo
// ---------------------------------------------------------------------------

/**
 * @typedef {{level:'error'|'warn',id:string,file:string,line:number,msg:string}} Finding
 * @param {string} file @returns {Finding[]}
 */
function analyzeFile(file) {
  /** @type {Finding[]} */
  const findings = [];
  if (SKIP_FILES.has(basename(file))) return findings; // vale tambem no modo --file
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    return findings;
  }
  const ext = extname(file);
  const rel = relative(ROOT, file).replace(/\\/g, "/"); findings.push(...regrasCampanhas(rel, content), ...regrasConversas(rel, content));
  const lines = content.split("\n");

  const isentoDeTamanho = ISENTOS_DE_TAMANHO.some((p) => rel.startsWith(p));
  if (lines.length > MAX_LINES && !isentoDeTamanho) {
    findings.push({
      level: "error",
      id: "arquivo-grande",
      file: rel,
      line: lines.length,
      msg: `Arquivo com ${lines.length} linhas (limite ${MAX_LINES}). Quebre em modulos.`,
    });
  }

  lines.forEach((text, i) => {
    // ignora linhas de comentario para reduzir falso-positivo de exemplos
    const trimmed = text.trim();
    const isComment = trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
    for (const rule of LINE_RULES) {
      if (rule.ext && !rule.ext.has(ext)) continue;
      if (isComment && !rule.vale_em_comentario) continue;
      if (rule.re.test(text)) {
        findings.push({ level: rule.level, id: rule.id, file: rel, line: i + 1, msg: rule.msg });
      }
    }
  });
  if (CODE_EXT.has(ext)) {
    checkDrizzleTables(content, rel, findings);
    checkSoftDeleteFilter(content, rel, findings);
  }
  if (["src/app/api/settings/integrations/route.ts", "src/app/api/settings/agent/route.ts"].includes(rel)) {
    const get = content.match(/export\s+async\s+function\s+GET\s*\([^)]*\)\s*\{([\s\S]*?)(?=\nexport\s+(?:async\s+)?function\s+|$)/)?.[1] ?? "";
    if (!/await\s+administradorHttp\s*\(\s*\)/.test(get)) {
      findings.push({ level: "error", id: "config-super-admin", file: rel, line: 1,
        msg: "A leitura de Configurações deve exigir super administrador via administradorHttp()." });
    }
  }
  if (rel === "src/lib/chatbots/defaults.ts" && !/context\s*:\s*["']{2}/.test(content)) {
    findings.push({ level: "error", id: "prompt-legado", file: rel, line: 1,
      msg: "O modelo inicial do chatbot não pode trazer um roteiro comercial embutido." });
  }
  if (rel === "src/lib/consultas/coleta.ts" && /const endereco = [^\n]*"uf"/.test(content)) {
    findings.push({ level: "error", id: "consulta-uf", file: rel, line: 1,
      msg: "O cadastro não deve solicitar estado/UF como dado pendente." });
  }
  if (rel === "src/lib/consultas/fluxo.ts" && (!/interpretarEscolha\(entrada/.test(content) || !/HORARIOS_CONSULTA\.some/.test(content) || !/=== escolha\.dia/.test(content))) {
    findings.push({ level: "error", id: "consulta-escolha", file: rel, line: 1,
      msg: "Escolhas naturais devem validar horário permitido e preservar a data solicitada." });
  }
  if (rel === "src/lib/consultas/fluxo.ts" && (!/camposPendentes/.test(content) || !/perguntaLocal/.test(content) || !/porta.extrair/.test(content) || !/menuDeVagas \|\| conferencia/.test(content) || !/partes\[1\] === avisoChegada/.test(content))) {
    findings.push({ level: "error", id: "consulta-coleta", file: rel, line: 1,
      msg: "Coleta exige campos pendentes, escolha de unidade e divisão do menu e da conferência em mensagens." });
  }
  if (rel === "src/lib/consultas/repository.ts" && (!/reservaConsultaSchema.parse/.test(content) || !/FOR UPDATE/.test(content) || !/await auditar\(tx, id, "consulta_confirmada"/.test(content))) {
    findings.push({ level: "error", id: "consulta-confirmacao", file: rel, line: 1,
      msg: "Reservas exigem cadastro completo validado, trava da vaga e auditoria na mesma transação." });
  }
  if (rel === "src/lib/agent/processor.ts" && (!/deveConsultarAgenda\([^\n]+, historico\)/.test(content) || !/if \(consulta\) partes = mensagensDaConsulta\(reply\)/.test(content))) {
    findings.push({ level: "error", id: "consulta-disponibilidade", file: rel, line: 1,
      msg: "Pedidos diretos consultam a agenda antes da resposta e enviam o menu em partes registradas." });
  }
  if (rel === "src/components/chatbots/page.tsx" && /\b(?:localStorage|loadChatbots|storageKey)\b/.test(content)) {
    findings.push({ level: "error", id: "prompt-legado", file: rel, line: 1,
      msg: "A página não pode importar prompts antigos do navegador automaticamente." });
  }
  if (rel === "src/lib/chatbots/prompt-servidor.ts" && /\b(?:contextoGeral|AI_SYSTEM_PROMPT)\b/.test(content)) {
    findings.push({ level: "error", id: "orquestrador-legado", file: rel, line: 1,
      msg: "O contexto geral legado não pode compor as instruções do chatbot." });
  }
  if (rel === "src/lib/chatbots/prompt-servidor.ts" && !/ESTOQUE REAL/.test(content)) {
    findings.push({ level: "error", id: "estoque-real", file: rel, line: 1,
      msg: "O agente deve exigir estoque real e confirmação autorizada." });
  }
  if (rel === "src/lib/farmacia/interpretar.ts" && (!/instrucoesInterpretacaoFarmacia\(config\.AI_SYSTEM_PROMPT/.test(content) || !/parallel_tool_calls\s*:\s*false/.test(content) || !/tool_choice\s*:\s*\{type:"function",name:"atender_farmacia"\}/.test(content) || !/strict\s*:\s*true/.test(content))) {
    findings.push({ level: "error", id: "farmacia-prompt", file: rel, line: 1,
      msg: "O agente da farmácia deve usar o prompt salvo com uma operação estrita, sem resposta comercial livre." });
  }
  if (rel === "src/lib/agent/processor.ts" && (!/\bextrairNomeInformado\b[\s\S]*\brespostaComNome\b/.test(content) || !/turno.revisao === revisao/.test(content) || !/await port.registrarParte/.test(content) || !/config\.perguntarNome/.test(content))) {
    findings.push({ level: "error", id: "nome-cliente", file: rel, line: 1,
      msg: "O processador deve respeitar a configuração de perguntar nome, filtrar revisões antigas e registrar cada balão da abertura." });
  }
  if (rel === "src/lib/agent/store.ts" && !/\bcontactName\b[\s\S]*\brememberName\b/.test(content)) {
    findings.push({ level: "error", id: "nome-cliente", file: rel, line: 1,
      msg: "O nome confirmado deve sobreviver ao histórico curto da conversa." });
  }
  if ((rel === "src/lib/agent/worker.ts" && (!/\bpausaManualAtiva\b/.test(content) || !/\bpausarTransferencia\b/.test(content))) || (rel === "src/lib/agent/pausa.ts" && !/duracaoPausaManual = 30 \* 60 \* 1000/.test(content))) {
    findings.push({ level: "error", id: "pausa-manual", file: rel, line: 1,
      msg: "O worker deve verificar a pausa por atendimento humano antes de responder." });
  }
  if (rel === "src/lib/agent/worker.ts" && (!/agentePermiteDestinatario\(settings, message\.number\)/.test(content) ||
    !/agentePermiteDestinatario\(vigentes, mensagem\.number\)/.test(content) ||
    !/agentePermiteDestinatario\(settings, job\.number\)/.test(content) || !/agentePermiteDestinatario\(currentSettings, job\.number\)/.test(content))) {
    findings.push({ level: "error", id: "agente-modo-teste", file: rel, line: 1,
      msg: "Respostas e follow-ups devem validar o destinatário do Modo teste ao processar a fila e antes do envio." });
  }
    if ((rel === "src/lib/agent/worker.ts" && (!/settingsDaInstancia\(settings, instancia\)/.test(content) || !/dependencies.chatbot\(instancia\)/.test(content))) || (rel === "src/lib/evolution/instancias.ts" && !/EVOLUTION_THIRD_INSTANCE_NAME[\s\S]*FOLLOW_UP_THIRD_CONFIG/.test(content)) || (rel === "src/lib/agendamentos/worker.ts" && !/configuracaoEnvio\(await configuracoes\(\), instancia\)/.test(content))) {
    findings.push({ level: "error", id: "isolamento-instancias", file: rel, line: 1,
      msg: "Os três chips devem ter configuração própria e seleção da origem antes de responder, agendar ou enviar follow-ups." });
  }
  if (rel === "src/lib/evolution/queue.ts" && !/\bpausasManuaisParaEvento\b/.test(content)) {
    findings.push({ level: "error", id: "pausa-manual", file: rel, line: 1,
      msg: "O webhook deve registrar a pausa manual junto com o evento autenticado." });
  }
  if (rel === "src/components/agent-settings.tsx" && /\bAI_SYSTEM_PROMPT\b/.test(content)) {
    findings.push({ level: "error", id: "orquestrador-legado", file: rel, line: 1,
      msg: "Configurações não pode exibir nem editar o prompt legado do orquestrador." });
  }

  if ((rel === "src/lib/farmacia/oferta-local.ts" && (!/disponibilidade:\s*"disponivel"/.test(content) || !/mensagens:\s*\[\],\s*transferirEstoque:\s*true/.test(content) || !/ofertados/.test(content) || !/acompanharOferta:\s*true/.test(content))) || (rel === "src/lib/farmacia/catalogo.ts" && !/const identificador\s*=\s*termos\.length===1/.test(content)))
    findings.push({ level:"error", id:"farmacia-oferta-disponivel", file:rel, line:1, msg:"Oferta exige apresentações disponíveis, marca de acompanhamento e busca composta." });
  if (rel === "src/lib/agent/consulta-estoque.ts" && (!/esperaConsultaEstoque = 15000/.test(content) || !/prazo: agora\(\) \+ esperaConsultaEstoque/.test(content) || !/await port\.registrarParte/.test(content) || !/partes = transferencia && !motivo \? \[\]/.test(content) || !/const prefixo = estado.estoque!\.continuidade/.test(content) || !/"estoque_indisponivel"/.test(content) || /setTimeout|sleep\(/.test(content)))
    findings.push({level:"error",id:"farmacia-consulta-em-etapas",file:rel,line:1,msg:"Consulta exige prazo inicial persistente, continuação sem repetir aviso, checkpoint por saída e encaminhamento interno, sem sleep."});
  if ((rel === "src/lib/farmacia/tekfarma/catalogo.ts" && (!/FROM "PRODUTO_ONLINE"/.test(content) || !/consultar\(conexao, sql, filtros\.map/.test(content)
    || !/STARTING WITH CAST\(\? AS VARCHAR/.test(content) || !/consultar\(conexao, sqlNominal, \[nome, nome\]\)/.test(content)
    || !/CONTAINING CAST\(\? AS VARCHAR/.test(content) || !/consultar\(conexao, sqlGrafia, trechos\)/.test(content)
    || !/TRIM\(LEADING '-' FROM TRIM/.test(content) || !/apresentacaoDoNomeTekFarma\(candidata\.data\.DESCRICAO, nome\)/.test(content)
    || !/candidatas\.length >= limiteGrafias/.test(content) || !/porNome\.size !== 1/.test(content)
    || !/nominal && erro instanceof ErroDeTextoFirebird/.test(content) || !/lerEstoqueAoVivoTekFarma\(\{ ambiente, consultar \}\)/.test(content)
    || /tekfarma\/copia|from "\.\/copia"/.test(content)))
    || (rel === "src/lib/farmacia/tekfarma/identificacao.ts" && (!/completa\.startsWith\(prefixo\)/.test(content)
      || !/normalizarNomeTekFarma\(anotacao\[1\]\) === normalizarNomeTekFarma\(busca\)/.test(content)
      || !/associacao\.test\(complemento\)/.test(content)))
    || (rel === "src/lib/farmacia/tekfarma/firebird.ts" && (!/readOnly: true/.test(content) || !/\[\.\.\.parametros\]/.test(content))))
    findings.push({level:"error",id:"tekfarma-somente-leitura",file:rel,line:1,msg:"A consulta TekFarma exige visão fixa, nome completo, valores parametrizados e transação somente leitura."});
  if ((rel === "src/lib/farmacia/tekfarma/resposta.ts" || rel === "src/lib/farmacia/oferta-local.ts") && !/mensagensDeApresentacoes\(/.test(content)
    || (rel === "src/lib/farmacia/escolha-apresentacao.ts" && !/return \[tituloDasApresentacoes, lista, perguntaApresentacao\]/.test(content)))
    findings.push({level:"error",id:"farmacia-oferta-tres-baloes",file:rel,line:1,msg:"Ofertas com várias apresentações usam balões separados para abertura, lista e pergunta de escolha."});
  if ((rel === "src/lib/agent/worker.ts" && (!/scheduleOferta\(message, instancia, state\.configHash, state\.ofertaConfirmadaEm\)/.test(content)
      || !/confirmarSilencio: \(\) => dependencies\.ofertaSemResposta\(instancia, job\.number, origem\)/.test(content)))
    || (rel === "src/lib/followups/queue.ts" && (!/ofertaConfirmadaEm \+ atrasoLembreteOfertaMs/.test(content)
      || !/followup-atividade:/.test(content) || !/redis\.call\('XLEN', KEYS\[4\]\)/.test(content))))
    findings.push({level:"error",id:"farmacia-lembrete-oferta",file:rel,line:1,msg:"Lembrete de oferta exige aceite registrado, verificação de respostas e reserva na fila real."});
  if ((rel === "src/lib/farmacia/agente.ts" && (!/if\(opcoes\.length\) return await guardarOferta\(opcoes,mensagens(?:,[^)]*)?\)/.test(content)
    || !/lerRespostaCompraAssistida\(banco,contexto\.conversaId,origemDaCompra\(m\)\)/.test(content)))
    || (rel === "src/lib/farmacia/compra-assistida/repositorio.ts" && (!/m\.direction='inbound'/.test(content)
    || !/FOR UPDATE OF c/.test(content) || !/travaDeColisao\(compra,/.test(content)
    || !/atualizarCompraAssistida[\s\S]*?banco\.transaction[\s\S]*?autorizar\(tx,[\s\S]*?auditar\(tx,/.test(content)))
    || (rel === "src/lib/farmacia/compra-assistida/fluxo.ts" && !/compra\.fase === "pagamento"[\s\S]*?fase: "encaminhada"[\s\S]*?encaminharEntrega: true/.test(content)))
    findings.push({level:"error",id:"farmacia-compra-assistida",file:rel,line:1,msg:"Oferta positiva mantém a conversa aberta. A compra assistida exige origem, trava, versão, auditoria e encaminhamento após os dados de entrega e pagamento."});
  if ((rel === "src/lib/farmacia/agente.ts" && (!/selecaoDoCliente\(/.test(content) || !/confirmarFechamento/.test(content)
      || !/versaoConfirmada:/.test(content)))
    || (rel === "src/lib/farmacia/selecao-pedido.ts" && (!/quantidadeCurtaDoPedido\(/.test(content) || !/separarPedidoComAcrescimo\(/.test(content) || !/limparMarcadoresDeAcrescimo\(/.test(content)))
    || (rel === "src/lib/farmacia/compra-assistida/fluxo.ts" &&
      (!/quantidadeCurtaDoPedido\(/.test(content) || !/separarPedidoComAcrescimo\(/.test(content) || !/limparMarcadoresDeAcrescimo\(/.test(content)
        || !/if \(compra\.confirmandoItens\)[\s\S]{0,240}return coletarEntrega\(compra\)/.test(content)
        || !/consultasPendentes/.test(content)))
  )
    findings.push({level:"error",id:"farmacia-quantidade-fechamento",file:rel,line:1,msg:"Quantidade curta e acréscimos usam a interpretação compartilhada. A confirmação da lista atual antecede endereço e pagamento."});
  if ((rel === "src/lib/agent/processor.ts" && (!/termosAdicionaisEstoqueSchema\.parse\(/.test(content) || !/detalhesConsultaEstoqueSchema\.parse\(/.test(content)))
    || (rel === "src/lib/farmacia/oferta-lista.ts" && (!/buscarProdutoComercial\(/.test(content) || !/limitarApresentacoes\(resultados\)[\s\S]*?registrarConsultaLocal\(/.test(content) || !/atualizarCompraAssistida\(/.test(content)
      || !/registrarConsultaAssistida\(/.test(content))))
    findings.push({level:"error",id:"farmacia-oferta-lista",file:rel,line:1,msg:"Nomes de uma lista de compras são consultados individualmente, com limite no checkpoint e uma única decisão auditada para ofertas assistidas."});
  if ((rel === "src/lib/farmacia/agente.ts" && (!/interpretarIntencaoComercial\(texto,m\.fragmentos\)/.test(content) || !/encaminharPreco:\s*true/.test(content)
      || !/termoDeProdutoDeclarado\(/.test(content) || /consultar\(texto\)/.test(content)))
    || (rel === "src/lib/farmacia/edicao-pedido-local.ts" && (!/resolverReferenciasCarrinho\(/.test(content)
      || !/travarEstoque\(tx\)[\s\S]*?travaDeColisao\(pedidos,/.test(content) || !/marcaDeExclusao\(/.test(content) || !/await evento\(/.test(content))))
    findings.push({level:"error",id:"farmacia-intencao-comercial",file:rel,line:1,msg:"A consulta usa somente produtos declarados. Perguntas de preço seguem para a equipe e a edição conserva a lista até resolver a escolha e gravar com trava e auditoria."});
  if (rel === "src/lib/farmacia/avisos-atendimento.ts" && !/notificarSolicitacaoDePreco[\s\S]*?banco\.transaction[\s\S]*?identificarMensagemDeOrigem[\s\S]*?enfileirarAviso[\s\S]*?acaoSolicitacaoPreco/.test(content))
    findings.push({level:"error",id:"farmacia-aviso-preco",file:rel,line:1,msg:"A fila de avisos de preço exige origem autenticada e auditoria."});
  if ((rel === "src/lib/operacao/transferir.ts" && !/banco\.transaction[\s\S]*?FOR UPDATE OF c[\s\S]*?enfileirarAvisoAtendimento\(tx,[\s\S]*?UPDATE atendeia_conversations[\s\S]*?fora_escopo_pendente/.test(content))
    || (rel === "src/lib/operacao/atribuir-ia.ts" && !/encaminharEntrega[\s\S]*?enfileirarAvisoAtendimento\(tx,[\s\S]*?entrega_encaminhada_equipe/.test(content))
    || (rel === "src/lib/farmacia/fila-avisos-atendimento.ts" && !/m\.direction='inbound'[\s\S]*?FOR UPDATE OF c[\s\S]*?ON CONFLICT DO NOTHING[\s\S]*?aviso_atendimento_enfileirado/.test(content)))
    findings.push({level:"error",id:"farmacia-aviso-atendimento",file:rel,line:1,msg:"Encaminhamentos automáticos exigem origem comprovada e aviso idempotente na transação da pausa e da auditoria."});
  if ((rel === "src/lib/farmacia/tekfarma/estoque.ts" && (!/FROM "PRODUTO_ONLINE"/.test(content)
    || !/consultar\(conexao, sql, \[\], "estoque"\)/.test(content) || !/const truncado = linhas\.length > LIMITE_ESTOQUE_TEKFARMA/.test(content)))
    || (rel === "src/lib/farmacia/tekfarma/copia.ts" && (!/vivos\(tabela\)/.test(content) || !/travaDeColisao\(tabela,/.test(content)
    || !/lerCopiaTekFarma[\s\S]*?autorizar\(tx, ator, "operador"\)/.test(content)
    || !/salvarCopiaTekFarma[\s\S]*?banco\.transaction[\s\S]*?autorizar\(tx, ator, "operador", true\)[\s\S]*?auditar\(tx, autor,/.test(content)))
    || (rel === "src/lib/farmacia/tekfarma/painel.ts" && !/!resultado\.truncado && resultado\.linhasInvalidas === 0[\s\S]*await fontes\.salvar/.test(content))
    || (rel === "src/lib/farmacia/agente.ts" && /tekfarma\/(?:copia|estoque|painel)["']/.test(content)))
    findings.push({level:"error",id:"tekfarma-copia-painel",file:rel,line:1,msg:"A cópia do TekFarma é exclusiva do painel e exige leitura integral da visão, publicação autorizada e auditoria transacional."});
  if ((rel === "src/lib/farmacia/tekfarma/atualizacao.ts" && (!/intervaloAtualizacao = 30 \* 60_000/.test(content)
    || !/redis\.set\(chaveDaJanela,[^\n]*"PX", intervaloAtualizacao, "NX"\)/.test(content)
    || !/atualizarCopiaTekFarma\(db\(\), \{ sistema: true \}\)/.test(content)))
    || (rel === "src/instrumentation.ts" && !/await ensureDatabase\(\);[\s\S]*?TEKFARMA_ATIVO[^\n]*=== "true"[\s\S]*?iniciarAtualizacaoTekFarma\(\)/.test(content)))
    findings.push({level:"error",id:"tekfarma-atualizacao-automatica",file:rel,line:1,msg:"Atualização TekFarma ativa depois das migrações e usa janela Redis de 30 minutos e publicação auditada."});
  if (rel === "src/lib/farmacia/catalogo.ts" && (!/const ordem = sql`\$\{chaveAlfabetica\(sql`nome`\)/.test(content) || /filtro\.ordenar/.test(content)))
    findings.push({ level:"error", id:"farmacia-ordem-alfabetica", file:rel, line:1, msg:"Estoque deve manter ordem alfabética normalizada antes da paginação, sem alternativa por quantidade." });
  if (rel === "src/lib/farmacia/estoque-painel.ts" && !/periodoMovimentosSchema\.parse[\s\S]*autorizar\(tx,ator,"operador"\)[\s\S]*America\/Sao_Paulo[\s\S]*is_deleted=false/.test(content))
    findings.push({level:"error",id:"estoque-grafico-real",file:rel,line:1,msg:"Gráfico exige período validado, autorização e movimentos vivos agregados em Brasília."});
  if (rel === "src/lib/farmacia/agente.ts" && (/\$\{p\.numero\}|Reserva válida até/.test(content) || !/registrarEtapaPedido/.test(content))) findings.push({level:"error",id:"farmacia-pedido-cliente",file:rel,line:1,msg:"Pedido no WhatsApp não expõe número ou prazo interno e persiste preferência de pagamento."});
  if ((rel === "src/lib/farmacia/agente.ts" && !/pediuChavePix\(texto\)\s*\?\s*respostaChavePix\(\)/.test(content))
    || (rel === "src/lib/farmacia/pagamento.ts" && !/function respostaChavePix\(\)[\s\S]{0,450}process\.env\.FARMACIA_PIX_CHAVE[\s\S]{0,400}process\.env\.FARMACIA_PIX_RECEBEDOR[\s\S]{0,500}mensagens:\s*\[cnpj, "CNPJ", recebedor\]/.test(content))
    || (rel === "src/lib/farmacia/compra-assistida/fluxo.ts" && !/pagamento === "pix" \? respostaChavePix\(\)[\s\S]{0,260}mensagens: orientacaoPix\?\.mensagens/.test(content)))
    findings.push({level:"error",id:"farmacia-pix-consulta-chave",file:rel,line:1,msg:"O pedido explícito da chave e a escolha de Pix na compra assistida usam a chave CNPJ e o recebedor configurados."});
  if (rel === "src/lib/farmacia/importacao.ts" && !/importacaoSchema\.parse[\s\S]*banco\.transaction[\s\S]*travarEstoque\(tx\)[\s\S]*autorizar\(tx[\s\S]*salvarProdutoNaTransacao\(tx/.test(content)) {
    findings.push({ level:"error", id:"farmacia-importacao", file:rel, line:1, msg:"Importação exige validação, transação única, trava, autorização e cadastro auditado compartilhado." });
  }
  if ((rel === "src/lib/operacao/limites.ts" && !/LIMITE_CONTATOS\s*=\s*150\b/.test(content)) || (rel === "src/lib/operacao/consultas.ts" && !/LIMIT \$\{LIMITE_CONTATOS\}/.test(content)))
    findings.push({level:"error",id:"contatos-limite-150",file:rel,line:1,msg:"Listagem deve usar o limite compartilhado de 150 contatos, preservando o total de cadastros."});
  if (rel === "src/lib/farmacia/consultas.ts" && !/periodoFarmaciaSchema\.parse[\s\S]*America\/Sao_Paulo[\s\S]*confirmadoNoPeriodo[\s\S]*sent_at>=/.test(content)) findings.push({level:"error",id:"farmacia-painel-periodo",file:rel,line:1,msg:"Dashboard exige período validado em Brasília e filtros de confirmação e envio."});
  if (rel === "src/lib/farmacia/consultas.ts" && !/buscaPedidosSchema\.parse[\s\S]*autorizar\(tx,ator,"operador",true\)[\s\S]*America\/Sao_Paulo[\s\S]*const \[resumo\][\s\S]*WHERE \$\{filtro\} ORDER BY/.test(content)) findings.push({level:"error",id:"pedidos-filtros-reais",file:rel,line:1,msg:"Pedidos exigem validação, autorização, período em Brasília, contagem real e filtros antes da paginação."});
  if ((rel === "src/lib/farmacia/atendimento.ts" && (!/configurarCanalManual/.test(content)||!/validarMidiaManual/.test(content)||/agentBaseConfigSchema/.test(content)))
    || (rel === "src/lib/farmacia/midia-manual.ts" && !/\[[^\]]*"video"[^\]]*"document"[^\]]*"sticker"[^\]]*\]/.test(content)))
    findings.push({level:"error",id:"farmacia-envio-humano",file:rel,line:1,msg:"Envio humano exige canal próprio e mídia validada, inclusive vídeo, documento e figurinha."});
  if ((rel === "src/app/api/farmacia/midia/[id]/route.ts" && (!/administradorHttp\("operador"\)/.test(content) || !/no-store/.test(content)))
    || (rel === "src/app/api/farmacia/midia/[id]/leitura/route.ts" && (!/administradorHttp\("operador"\)/.test(content) || !/origemHttpPermitida\(request\)/.test(content) || !/no-store/.test(content)))
    || (rel === "src/lib/farmacia/midia-historico.ts" && (!/autorizar\(tx, ator, "operador"\)/.test(content) || !/m\.is_deleted=false[\s\S]*?c\.is_deleted=false[\s\S]*?ch\.is_deleted=false[\s\S]*?p\.is_deleted=false/.test(content) || !/await revalidar\(\)/.test(content)))
    || (rel === "src/lib/farmacia/leitura-imagem.ts" && !/await imagem\.revalidar\(\)/.test(content)))
    findings.push({level:"error",id:"farmacia-midia-historica",file:rel,line:1,msg:"Mídia privada e OCR exigem acesso de operador, registros vivos, origem protegida e revalidação antes da entrega."});
  return findings;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(readFileSync(new URL(import.meta.url)).toString().split("\n").slice(3, 27).join("\n").replace(/^ \* ?/gm, ""));
    process.exit(0);
  }
  const asJson = args.includes("--json");
  const quiet = args.includes("--quiet");
  const fileFlag = args.indexOf("--file");

  const srcDir = join(ROOT, "src");
  const scanRoot = existsSync(srcDir) ? srcDir : ROOT;
  const todosOsArquivos = walk(scanRoot, []);

  let files = [];
  if (fileFlag !== -1 && args[fileFlag + 1]) {
    const target = resolve(args[fileFlag + 1]);
    if (existsSync(target) && statSync(target).isFile()) files = [target];
  } else {
    files = todosOsArquivos;
  }

  // Pre-passada sempre sobre o projeto INTEIRO, mesmo com --file: o pacote de
  // colunas mora em outro arquivo (`_compartilhado.ts`).
  coletarPacotesDeAuditoria(todosOsArquivos);

  let findings = [];
  for (const f of files) findings = findings.concat(analyzeFile(f));

  const errors = findings.filter((f) => f.level === "error");
  const warns = findings.filter((f) => f.level === "warn");

  if (asJson) {
    console.log(JSON.stringify({
      ok: errors.length === 0,
      scanned: files.length,
      errors: errors.length,
      warnings: warns.length,
      findings,
    }, null, 2));
    process.exit(errors.length === 0 ? 0 : 1);
  }

  const show = quiet ? errors : findings;
  if (show.length === 0) {
    console.log(`OK — ${files.length} arquivo(s) escaneado(s), nenhuma violacao.`);
    process.exit(0);
  }

  /** @type {Map<string,Finding[]>} */
  const byFile = new Map();
  for (const f of show) {
    const arr = byFile.get(f.file) || [];
    arr.push(f);
    byFile.set(f.file, arr);
  }
  for (const [file, fs] of byFile) {
    console.log(`\n${file}`);
    for (const f of fs.sort((a, b) => a.line - b.line)) {
      const tag = f.level === "error" ? "ERRO " : "AVISO";
      console.log(`  ${tag} L${f.line}  [${f.id}] ${f.msg}`);
    }
  }
  console.log(`\n${"-".repeat(60)}`);
  console.log(`Escaneados: ${files.length} | Erros: ${errors.length} | Avisos: ${warns.length}`);
  process.exit(errors.length === 0 ? 0 : 1);
}
main();
