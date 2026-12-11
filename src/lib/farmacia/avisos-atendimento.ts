import { sql } from "drizzle-orm";
import { z } from "zod";
import { agentePermiteDestinatario } from "../agent/destinatarios";
import { sendReply } from "../agent/providers";
import { systemUserId } from "../db/bootstrap";
import { linhas, type BancoSql, type TransacaoSql } from "../db/porta";
import { auditLogs, conversations } from "../db/schema";
import { avisosAtendimento } from "../db/schema/avisos-atendimento";
import { STATUS_AVISO_ATENDIMENTO } from "../db/schema/_enums";
import { travaDeColisao, vivos } from "../db/soft-delete";
import { configuracaoEnvio } from "../evolution/config-envio";
import { registrarEnvioIa } from "../operacao/atribuir-ia";
import { effectiveSettings } from "../settings/repository";
import type { IntegrationSettings } from "../settings/schema";
import { auditar } from "./comum";
import { atendimentoHumanoVigente } from "./atendimento-humano";
import { enfileirarAviso, identificarMensagemDeOrigem, solicitacaoPrecoSchema, telefoneDoAviso, type OrigemDoAviso } from "./fila-avisos-atendimento";

export { enfileirarAvisoAtendimento } from "./fila-avisos-atendimento";

const instanciasSchema = z.array(z.object({
  name: z.string(),
  ownerJid: z.string().nullable().optional(),
  connectionStatus: z.string().optional(),
})).max(100);
const jidProprio = /^([1-9]\d{6,14})(?::\d{1,6})?@s\.whatsapp\.net$/;
const tabela = avisosAtendimento;
const acaoAvisoPreco = "aviso_atendimento_preco_enfileirado";
export const acaoSolicitacaoPreco = "consulta_preco_equipe_notificada";

type EstadoAviso = (typeof STATUS_AVISO_ATENDIMENTO)[number];
type Aviso = { id: string; instancia: string; versao: number; status: EstadoAviso; atualizadoEm: Date | string };
type ConfiguracaoEnvio = Parameters<typeof sendReply>[0];

function motivoPrecoDoAviso() {
  return sql`EXISTS (SELECT 1 FROM ${auditLogs}
    WHERE ${auditLogs.entityId}=${tabela.id} AND ${auditLogs.entityType}='farmacia'
      AND ${auditLogs.action}=${acaoAvisoPreco} AND ${auditLogs.modifiedBy}=${systemUserId}
      AND ${vivos({ is_deleted: auditLogs.isDeleted })})`;
}

export async function notificarSolicitacaoDePreco(banco: BancoSql, instancia: string, numero: string, origem: OrigemDoAviso): Promise<boolean> {
  const validacao = solicitacaoPrecoSchema.safeParse({ instancia, numero, origem });
  if (!validacao.success) return false;
  return banco.transaction(async tx => {
    const recebida = await identificarMensagemDeOrigem(tx, validacao.data.instancia, validacao.data.origem,
      sql`c.remote_jid=${`${validacao.data.numero}@s.whatsapp.net`}`);
    if (!recebida) return false;
    const [existente] = linhas<{ preco: boolean }>(await tx.execute(sql`
      SELECT ${motivoPrecoDoAviso()} AS preco FROM ${tabela}
      WHERE ${tabela.origemId}=${recebida.id} AND ${vivos(tabela)}
    `));
    if (existente) return existente.preco && recebida.iaPausada;
    if (recebida.iaPausada) return false;
    const aviso = await enfileirarAviso(tx, recebida, validacao.data.instancia);
    if (!aviso) return false;
    await auditar(tx, systemUserId, aviso.id, acaoAvisoPreco);
    // A versão é a trava de colisão da tabela legada de conversas.
    const [atualizada] = linhas<{ id: string }>(await tx.execute(sql`UPDATE ${conversations} SET status='pending', human_takeover=true,
      assigned_to=CASE WHEN human_takeover_until<=clock_timestamp() THEN NULL ELSE assigned_to END,
      human_takeover_until=NULL, version=version+1,
      updated_at=clock_timestamp(), modified_by=${systemUserId}
      WHERE ${conversations.id}=${recebida.conversaId} AND ${conversations.version}=${recebida.versao}
        AND ${vivos({ is_deleted: conversations.isDeleted })} RETURNING id`));
    if (!atualizada) throw new Error("A conversa mudou antes de registrar a consulta de preço.");
    await tx.execute(sql`INSERT INTO ${auditLogs} (action, entity_type, entity_id, changed_fields, modified_by)
      VALUES (${acaoSolicitacaoPreco}, 'conversa', ${recebida.conversaId}, '["status","human_takeover"]'::jsonb, ${systemUserId})`);
    return true;
  });
}

async function registrarEstado(tx: TransacaoSql, aviso: Aviso, status: EstadoAviso,
  codigo: string | null = null, provedorId: string | null = null): Promise<Aviso | undefined> {
  const [alterado] = linhas<Aviso>(await tx.execute(sql`
    UPDATE ${tabela} SET status=${status}, versao=versao+1, updated_at=clock_timestamp(),
      iniciado_em=${status === "enviando" ? sql`clock_timestamp()` : sql`iniciado_em`},
      codigo=${codigo}, provedor_id=${provedorId}, modified_by=${systemUserId}
    WHERE ${travaDeColisao(tabela, aviso.id, new Date(aviso.atualizadoEm))}
      AND versao=${aviso.versao} AND status=${aviso.status}
    RETURNING id, instancia, versao, status, updated_at AS "atualizadoEm"
  `));
  if (alterado) await auditar(tx, systemUserId, aviso.id, codigo === "sem_destinatario_comprovado"
    ? "aviso_atendimento_sem_destinatario" : `aviso_atendimento_${status}`);
  return alterado;
}

async function reservarAviso(banco: BancoSql): Promise<Aviso | undefined> {
  return banco.transaction(async tx => {
    const expirados = linhas<Aviso>(await tx.execute(sql`
      SELECT id, instancia, versao, status, updated_at AS "atualizadoEm" FROM ${tabela}
      WHERE ${vivos(tabela)} AND status='enviando' AND iniciado_em<now()-interval '5 minutes'
      ORDER BY iniciado_em, id LIMIT 25 FOR UPDATE SKIP LOCKED
    `));
    for (const expirado of expirados) await registrarEstado(tx, expirado, "incerto", "processamento_interrompido");

    const [pendente] = linhas<Aviso>(await tx.execute(sql`
      SELECT id, instancia, versao, status, updated_at AS "atualizadoEm" FROM ${tabela}
      WHERE ${vivos(tabela)} AND status='pendente'
      ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    `));
    return pendente ? registrarEstado(tx, pendente, "enviando") : undefined;
  });
}

async function identificarOrigem(banco: BancoSql, aviso: Aviso) {
  const [origem] = linhas<{ conversaId: string; jid: string; nome: string | null; preco: boolean }>(await banco.execute(sql`
    SELECT c.id AS "conversaId", c.remote_jid AS jid, p.name AS nome, ${motivoPrecoDoAviso()} AS preco FROM ${tabela}
    JOIN atendeia_conversations c ON c.id=${tabela.conversaId} AND c.channel_id=${tabela.canalId}
    JOIN atendeia_channels ch ON ch.id=${tabela.canalId} AND ch.instance_name=${tabela.instancia}
    JOIN atendeia_contacts p ON p.id=c.contact_id
    JOIN atendeia_messages m ON m.id=${tabela.origemId} AND m.conversation_id=c.id
    WHERE ${tabela.id}=${aviso.id} AND ${vivos(tabela)} AND ${tabela.versao}=${aviso.versao}
      AND ${tabela.status}='enviando' AND c.status='pending' AND (${atendimentoHumanoVigente} OR ${motivoPrecoDoAviso()}) AND c.is_deleted=false
      AND ch.provider='evolution' AND ch.is_deleted=false AND p.is_deleted=false
      AND m.direction='inbound' AND m.is_deleted=false
  `));
  const numero = origem && telefoneDoAviso.exec(origem.jid)?.[1];
  if (!origem || !numero) return;
  const nome = origem.nome?.replace(/[\p{C}\s]+/gu, " ").trim();
  return { conversaId: origem.conversaId, numero, nome: !nome || nome === `+${numero}` || nome === numero ? "Nome não informado" : nome,
    preco: origem.preco };
}

async function consultarNumeroDoChip(configuracao: ConfiguracaoEnvio, request: typeof fetch): Promise<string | undefined> {
  try {
    const url = new URL(`${configuracao.EVOLUTION_API_URL.replace(/\/$/, "")}/instance/fetchInstances`);
    url.searchParams.set("instanceName", configuracao.EVOLUTION_INSTANCE_NAME);
    const resposta = await request(url, { method: "GET", headers: { apikey: configuracao.EVOLUTION_API_KEY },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!resposta.ok) return undefined;
    const instancias = instanciasSchema.safeParse(await resposta.json());
    if (!instancias.success) return undefined;
    const exatas = instancias.data.filter(instancia => instancia.name === configuracao.EVOLUTION_INSTANCE_NAME);
    const [encontrada] = exatas;
    if (exatas.length !== 1 || encontrada.connectionStatus !== "open" || !encontrada.ownerJid) return undefined;
    return jidProprio.exec(encontrada.ownerJid)?.[1];
  } catch {
    return undefined;
  }
}

function mesmosNumeros(a: string, b: string): boolean {
  return agentePermiteDestinatario({ AI_TEST_MODE: "true", AI_TEST_WHATSAPP_NUMBER: `+${a}` }, b)
    || agentePermiteDestinatario({ AI_TEST_MODE: "true", AI_TEST_WHATSAPP_NUMBER: `+${b}` }, a);
}

export async function processarAvisoAtendimento(banco: BancoSql, configuracoes: () => Promise<IntegrationSettings> = effectiveSettings,
  enviar: typeof sendReply = sendReply, request: typeof fetch = fetch): Promise<void> {
  const aviso = await reservarAviso(banco);
  if (!aviso) return;
  const concluir = (status: EstadoAviso, codigo?: string, provedorId?: string) =>
    banco.transaction(tx => registrarEstado(tx, aviso, status, codigo, provedorId));

  const origem = await identificarOrigem(banco, aviso);
  if (!origem) { await concluir("bloqueado", "conversa_indisponivel"); return; }
  const inicial = await configuracoes();
  const configuracao = configuracaoEnvio(inicial, aviso.instancia);
  if (!configuracao.success || !agentePermiteDestinatario(inicial, origem.numero)) {
    await concluir("bloqueado", "canal_ou_origem_nao_autorizados"); return;
  }
  const destinatario = await consultarNumeroDoChip(configuracao.data, request);
  if (!destinatario || mesmosNumeros(destinatario, origem.numero)) {
    await concluir("bloqueado", "sem_destinatario_comprovado"); return;
  }

  const vigente = await configuracoes();
  const canal = configuracaoEnvio(vigente, aviso.instancia);
  const origemAtual = await identificarOrigem(banco, aviso);
  if (!canal.success || JSON.stringify(canal.data) !== JSON.stringify(configuracao.data)
    || !origemAtual || origemAtual.numero !== origem.numero || origemAtual.preco !== origem.preco
    || !agentePermiteDestinatario(vigente, origem.numero)) {
    await concluir("bloqueado", "canal_ou_origem_nao_autorizados"); return;
  }

  const motivo = origemAtual.preco ? "\nMotivo: Cliente quer saber o valor." : "";
  const mensagem = `Atendimento humano pendente.${motivo}\nCliente: ${origemAtual.nome}\nTelefone: +${origemAtual.numero}\nReferência da conversa: ${origemAtual.conversaId}\nAbra Conversas no Atende Farma e busque pelo telefone.`;
  let id: string;
  try {
    id = await enviar(canal.data, destinatario, mensagem, request);
    await registrarEnvioIa(banco, aviso.instancia, id);
  } catch {
    await concluir("incerto", "envio_incerto"); return;
  }
  await concluir("enviado", undefined, id);
}
