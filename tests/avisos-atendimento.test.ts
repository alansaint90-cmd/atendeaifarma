import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { digest } from "../src/lib/agent/message";
import type { sendReply } from "../src/lib/agent/providers";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { linhas, type BancoSql } from "../src/lib/db/porta";
import type { EvolutionEvent } from "../src/lib/evolution/schema";
import { acaoSolicitacaoPreco, enfileirarAvisoAtendimento, notificarSolicitacaoDePreco, processarAvisoAtendimento } from "../src/lib/farmacia/avisos-atendimento";
import { consultarAvisosSonoros } from "../src/lib/farmacia/avisos-sonoros";
import { assumirConversa } from "../src/lib/farmacia/atendimento";
import { registrarEnvioIa } from "../src/lib/operacao/atribuir-ia";
import { receberOperacao } from "../src/lib/operacao/receber";
import { transferirAtendimento } from "../src/lib/operacao/transferir";
import type { IntegrationSettings } from "../src/lib/settings/schema";

const clienteFicticio = "5511999990021";
const chipFicticio = "5511999990033";
let indiceClienteNomeado = 50;

async function preparar(banco: BancoSql, conteudo = "Histórico privado de teste", nome?: string,
  timestamp = Math.floor(Date.now() / 1_000) - 1) {
  const instancia = `aviso-teste-${randomUUID()}`;
  const origemId = randomUUID();
  const numero = nome ? `551199999${String(indiceClienteNomeado++).padStart(4, "0")}` : clienteFicticio;
  await receberOperacao(banco, { event: "messages.upsert", instance: instancia, data: {
    key: { id: origemId, fromMe: false, remoteJid: `${numero}@s.whatsapp.net` },
    pushName: nome, messageTimestamp: timestamp, message: { conversation: conteudo },
  } });
  const [conversa] = linhas<{ id: string }>(await banco.execute(sql`
    SELECT c.id FROM atendeia_conversations c JOIN atendeia_channels ch ON ch.id=c.channel_id
    WHERE ch.instance_name=${instancia} AND c.is_deleted=false AND ch.is_deleted=false
  `));
  const entrada = { conversaId: conversa.id, instancia, origem: { identidade: digest(`${instancia}:${origemId}`), instante: timestamp } };
  const configuracao: IntegrationSettings = { EVOLUTION_INSTANCE_NAME: instancia, EVOLUTION_API_URL: "https://evolution.exemplo.invalid", EVOLUTION_API_KEY: "chave-teste" };
  return { entrada, configuracao, banco, numero };
}

async function pendencia(cenario: Awaited<ReturnType<typeof preparar>>) {
  await cenario.banco.execute(sql`
    UPDATE atendeia_conversations SET status='pending', human_takeover=true
    WHERE id=${cenario.entrada.conversaId} AND is_deleted=false
  `);
}

async function estado(cenario: Awaited<ReturnType<typeof preparar>>) {
  return linhas<{ status: string; codigo: string | null }>(await cenario.banco.execute(sql`
    SELECT status, codigo FROM atendeia_atendimento_avisos WHERE conversa_id=${cenario.entrada.conversaId} AND is_deleted=false
  `))[0];
}

function proprietario(instancia: string, jid = `${chipFicticio}@s.whatsapp.net`) {
  return { name: instancia, connectionStatus: "open", ownerJid: jid };
}

function consultarProprietario(instancia: string, resultado = [proprietario(instancia)]): typeof fetch {
  return async (entrada, init) => {
    const url = new URL(String(entrada));
    assert.equal(url.origin, "https://evolution.exemplo.invalid");
    assert.equal(url.pathname, "/instance/fetchInstances");
    assert.equal(url.searchParams.get("instanceName"), instancia);
    assert.equal(new Headers(init?.headers).get("apikey"), "chave-teste");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    return Response.json(resultado);
  };
}

const naoEnviar: typeof sendReply = async () => assert.fail("O aviso não deveria ser enviado.");
const naoConsultarProprietario: typeof fetch = async () => assert.fail("A Evolution não deveria ser consultada.");

test("fila de avisos do atendimento vincula a origem e envia apenas para o número do chip", async t => {
  const cliente = new PGlite();
  const banco = drizzlePGlite(cliente);
  try {
    await applyMigrations(banco);
    await t.test("modo teste valida origem, consulta instância exata e registra aceite do chip", async () => {
      const c = await preparar(banco);
      const outra = await preparar(banco);
      assert.equal(await banco.transaction(tx => enfileirarAvisoAtendimento(tx, { ...c.entrada, origem: outra.entrada.origem })), false);
      assert.equal(await banco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada)), true);
      assert.equal(await banco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada)), false);
      await pendencia(c);
      const configuracoes = async (): Promise<IntegrationSettings> => ({ ...c.configuracao, AI_TEST_MODE: "true", AI_TEST_WHATSAPP_NUMBER: `+${clienteFicticio}` });
      let envios = 0;
      const enviar: typeof sendReply = async (config, destino, mensagem) => {
        envios++;
        assert.equal(config.EVOLUTION_INSTANCE_NAME, c.entrada.instancia);
        assert.equal(destino, chipFicticio);
        assert.equal(mensagem, `Atendimento humano pendente.\nCliente: Nome não informado\nTelefone: +${clienteFicticio}\nReferência da conversa: ${c.entrada.conversaId}\nAbra Conversas no Atende Farma e busque pelo telefone.`);
        assert.doesNotMatch(mensagem, /Histórico privado/);
        return "aceite-id-ficticio";
      };
      const buscar = consultarProprietario(c.entrada.instancia, [proprietario(outra.entrada.instancia, "5511999990055@s.whatsapp.net"), proprietario(c.entrada.instancia)]);
      await processarAvisoAtendimento(banco, configuracoes, enviar, buscar);
      await processarAvisoAtendimento(banco, configuracoes, enviar, buscar);
      assert.equal(envios, 1);
      assert.deepEqual(await estado(c), { status: "enviado", codigo: null });
      const [aceite] = linhas<{ id: string }>(await banco.execute(sql`
        SELECT id FROM atendeia_envios_ia WHERE instance_name=${c.entrada.instancia}
          AND provider_message_id='aceite-id-ficticio' AND is_deleted=false
      `));
      assert.ok(aceite);
    });

    await t.test("não usa número sem prova, outros chips ou o próprio cliente", async () => {
      const clientesInvalidos = [
        (instancia: string) => [proprietario(instancia, "5511999990033@lid")],
        (instancia: string) => [proprietario(instancia, "5511999990033@g.us")],
        (instancia: string) => [proprietario(`${instancia}-outra`)],
        (instancia: string) => [proprietario(instancia), proprietario(instancia, "5511999990044@s.whatsapp.net")],
        (instancia: string) => [proprietario(instancia, `${clienteFicticio}@s.whatsapp.net`)],
        (instancia: string) => [proprietario(instancia, `${clienteFicticio.slice(0, 4)}${clienteFicticio.slice(5)}@s.whatsapp.net`)],
      ];
      for (const invalido of clientesInvalidos) {
        const c = await preparar(banco);
        await banco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada));
        await pendencia(c);
        await processarAvisoAtendimento(banco, async () => c.configuracao, naoEnviar,
          consultarProprietario(c.entrada.instancia, invalido(c.entrada.instancia)));
        assert.deepEqual(await estado(c), { status: "bloqueado", codigo: "sem_destinatario_comprovado" });
      }
    });

    await t.test("pergunta de preço pausa a IA, preserva o responsável e gera aviso ao próprio chip e ao sino", async () => {
      const c = await preparar(banco, "Qual o valor que fica tudo?", "Cliente\n Fictício");
      const outra = await preparar(banco);
      const responsavel = randomUUID();
      await banco.execute(sql`INSERT INTO atendeia_users(id,name,role,enabled,modified_by)
        VALUES (${responsavel},'Operador fictício','operador',true,${systemUserId})`);
      await banco.execute(sql`UPDATE atendeia_conversations SET assigned_to=${responsavel}
        WHERE id=${c.entrada.conversaId} AND is_deleted=false`);

      assert.equal(await notificarSolicitacaoDePreco(banco, c.entrada.instancia, c.numero, outra.entrada.origem), false);
      assert.equal(await notificarSolicitacaoDePreco(banco, c.entrada.instancia, chipFicticio, c.entrada.origem), false);
      assert.equal(await estado(c), undefined);
      const avisar = () => notificarSolicitacaoDePreco(banco, c.entrada.instancia, c.numero, c.entrada.origem);
      assert.equal(await avisar(), true);
      assert.equal(await avisar(), true);

      const [conversa] = linhas(await banco.execute(sql`
        SELECT status,human_takeover,ai_paused,assigned_to FROM atendeia_conversations WHERE id=${c.entrada.conversaId} AND is_deleted=false
      `));
      assert.deepEqual(conversa, { status: "pending", human_takeover: true, ai_paused: false, assigned_to: responsavel });
      const auditoria = linhas<{ id: string }>(await banco.execute(sql`
        SELECT id FROM atendeia_audit_logs WHERE action=${acaoSolicitacaoPreco} AND entity_id=${c.entrada.conversaId} AND is_deleted=false
      `));
      assert.equal(auditoria.length, 1);
      const sino = await consultarAvisosSonoros(banco, { userId: responsavel, papel: "operador" });
      assert.ok(sino.some(aviso => aviso.id === `atendimento:${auditoria[0].id}`));

      let envios = 0;
      const enviar: typeof sendReply = async (config, destino, mensagem) => {
        envios++;
        assert.equal(config.EVOLUTION_INSTANCE_NAME, c.entrada.instancia);
        assert.equal(destino, chipFicticio);
        assert.ok(mensagem.startsWith(`Atendimento humano pendente.\nMotivo: Cliente quer saber o valor.\nCliente: Cliente Fictício\nTelefone: +${c.numero}\n`));
        assert.doesNotMatch(mensagem, /Qual o valor que fica tudo\?/u);
        return "aceite-preco-ficticio";
      };
      await processarAvisoAtendimento(banco, async () => c.configuracao, enviar, consultarProprietario(c.entrada.instancia));
      assert.equal(await avisar(), true);
      await processarAvisoAtendimento(banco, async () => c.configuracao, naoEnviar, naoConsultarProprietario);
      assert.equal(envios, 1);
      assert.deepEqual(await estado(c), { status: "enviado", codigo: null });
    });

    await t.test("nova solicitação após o vencimento abre pendência sem retomar mensagens antigas", async () => {
      const agora = Math.floor(Date.now() / 1_000);
      const antiga = await preparar(banco, "Quanto custa?", undefined, agora - 40);
      const nova = await preparar(banco, "Quanto custa?");
      const responsavel = randomUUID();
      await banco.execute(sql`INSERT INTO atendeia_users(id,name,role,enabled,modified_by)
        VALUES (${responsavel},'Operador fictício','operador',true,${systemUserId})`);
      await banco.execute(sql`UPDATE atendeia_conversations SET human_takeover=true, assigned_to=${responsavel},
        human_takeover_until=to_timestamp(${agora - 20})
        WHERE id IN (${antiga.entrada.conversaId}, ${nova.entrada.conversaId}) AND is_deleted=false`);

      const avisar = (c: typeof nova) => notificarSolicitacaoDePreco(banco, c.entrada.instancia, c.numero, c.entrada.origem);
      assert.equal(await avisar(antiga), false);
      assert.equal(await estado(antiga), undefined);
      assert.equal(await avisar(nova), true);
      const [pendente] = linhas(await banco.execute(sql`SELECT status,human_takeover,human_takeover_until,assigned_to
        FROM atendeia_conversations WHERE id=${nova.entrada.conversaId} AND is_deleted=false`));
      assert.deepEqual(pendente, { status: "pending", human_takeover: true, human_takeover_until: null, assigned_to: null });
      await processarAvisoAtendimento(banco, async () => nova.configuracao, async () => "aceite-ato-expirado",
        consultarProprietario(nova.entrada.instancia));
      assert.deepEqual(await estado(nova), { status: "enviado", codigo: null });
    });

    await t.test("transferências automáticas notificam sem recriar pendência depois da devolução", async () => {
      const responsavel = randomUUID();
      await banco.execute(sql`INSERT INTO atendeia_users(id,name,role,enabled,modified_by)
        VALUES (${responsavel},'Operador fictício','operador',true,${systemUserId})`);
      for (const motivo of [undefined, "estoque_indisponivel", "estoque_tekfarma", "fora_escopo", "falha_atendimento"] as const) {
        const c = await preparar(banco, "Mensagem não deve constar no aviso", "Cliente Teste");
        const outro = await preparar(banco);
        const transferir = (origem = c.entrada.origem) =>
          transferirAtendimento(banco, c.entrada.instancia, c.numero, "Suporte", motivo, origem);
        assert.equal(await transferir(outro.entrada.origem), false);
        assert.equal(await estado(c), undefined);
        await transferir();
        assert.equal((await estado(c)).status, "pendente");
        let envios = 0;
        const enviar: typeof sendReply = async (_, destino, mensagem) => {
          envios++;
          assert.equal(destino, chipFicticio);
          assert.match(mensagem, /^Atendimento humano pendente\./u);
          assert.ok(mensagem.includes(`\nCliente: Cliente Teste\nTelefone: +${c.numero}\n`));
          assert.doesNotMatch(mensagem, /Mensagem não deve constar|quer saber o valor/u);
          return `aceite-${c.entrada.instancia}`;
        };
        await processarAvisoAtendimento(banco, async () => c.configuracao, enviar, consultarProprietario(c.entrada.instancia));
        assert.equal((await estado(c)).status, "enviado");
        await assumirConversa(banco, { userId: responsavel, papel: "operador" }, { id: c.entrada.conversaId, assumir: false });
        assert.equal(await transferir(), false);
        await processarAvisoAtendimento(banco, async () => c.configuracao, naoEnviar, naoConsultarProprietario);
        assert.equal(envios, 1);
      }
    });

    await t.test("foto recebida transfere ao humano e o próprio chip recebe só um aviso", async () => {
      const c = await preparar(banco, "Bom dia", "Cliente Fictício");
      const legenda = "Legenda privada da foto";
      const timestamp = Math.floor(Date.now() / 1_000);
      const foto = { key: { id: randomUUID(), fromMe: false, remoteJid: `${c.numero}@s.whatsapp.net` },
        messageTimestamp: timestamp, message: { imageMessage: { caption: legenda } } };
      const receber = (data: EvolutionEvent["data"]) =>
        receberOperacao(banco, { event: "messages.upsert", instance: c.entrada.instancia, data });

      await receber({ ...foto, key: { ...foto.key, id: randomUUID(), fromMe: true } });
      await receberOperacao(banco, { event: "messages.upsert", instance: c.entrada.instancia,
        data: { ...foto, key: { ...foto.key, id: randomUUID() }, message: { stickerMessage: {} } } });
      assert.equal(await estado(c), undefined);

      const segunda = { ...foto, key: { ...foto.key, id: randomUUID() }, message: { imageMessage: {} } };
      await receber([foto, segunda]);
      await receber(foto);
      const idConversa = c.entrada.conversaId;
      const [conversa] = linhas(await banco.execute(sql`
        SELECT status,human_takeover,assigned_to FROM atendeia_conversations WHERE id=${idConversa} AND is_deleted=false
      `));
      assert.deepEqual(conversa, { status: "pending", human_takeover: true, assigned_to: null });
      const imagens = linhas<{ provider_message_id: string }>(await banco.execute(sql`
        SELECT provider_message_id FROM atendeia_messages WHERE conversation_id=${idConversa}
          AND direction='inbound' AND message_type='image' AND is_deleted=false
      `));
      assert.equal(imagens.length, 2);
      assert.deepEqual(new Set(imagens.map(imagem => imagem.provider_message_id)), new Set([foto.key.id, segunda.key.id]));

      const avisos = linhas(await banco.execute(sql`
        SELECT a.status,m.provider_message_id FROM atendeia_atendimento_avisos a JOIN atendeia_messages m ON m.id=a.origem_id
        WHERE a.conversa_id=${idConversa} AND a.is_deleted=false AND m.is_deleted=false
      `));
      assert.deepEqual(avisos, [{ status: "pendente", provider_message_id: foto.key.id }]);
      const auditoria = linhas<{ id: string }>(await banco.execute(sql`
        SELECT id FROM atendeia_audit_logs WHERE action='atendimento_transferido' AND entity_id=${idConversa} AND is_deleted=false
      `));
      assert.equal(auditoria.length, 1);

      const configuracoes = async (): Promise<IntegrationSettings> => ({ ...c.configuracao, AI_ENABLED: "false" });
      let envios = 0;
      const enviar: typeof sendReply = async (_, destino, mensagem) => {
        envios++;
        assert.equal(destino, chipFicticio);
        assert.match(mensagem, /^Atendimento humano pendente\./u);
        assert.ok(mensagem.includes(`\nCliente: Cliente Fictício\nTelefone: +${c.numero}\n`));
        assert.ok(!mensagem.includes(legenda));
        return "aceite-foto-ficticia";
      };
      await processarAvisoAtendimento(banco, configuracoes, enviar, consultarProprietario(c.entrada.instancia));
      assert.deepEqual(await estado(c), { status: "enviado", codigo: null });
      await processarAvisoAtendimento(banco, configuracoes, naoEnviar, naoConsultarProprietario);
      assert.equal(envios, 1);
    });

    await t.test("foto em conversa já assumida permanece com o atendente sem outra pendência", async () => {
      const c = await preparar(banco, "Tem esse produto?");
      const operador = { userId: randomUUID(), papel: "operador" as const };
      await banco.execute(sql`INSERT INTO atendeia_users(id,name,role,enabled,modified_by)
        VALUES (${operador.userId},'Operador fictício','operador',true,${systemUserId})`);
      await assumirConversa(banco, operador, { id: c.entrada.conversaId, assumir: true });
      await receberOperacao(banco, { event: "messages.upsert", instance: c.entrada.instancia, data: {
        key: { id: randomUUID(), fromMe: false, remoteJid: `${c.numero}@s.whatsapp.net` },
        messageTimestamp: Math.floor(Date.now() / 1_000), message: { imageMessage: {} },
      } });
      const [conversa] = linhas(await banco.execute(sql`
        SELECT status,human_takeover,assigned_to FROM atendeia_conversations WHERE id=${c.entrada.conversaId} AND is_deleted=false
      `));
      assert.deepEqual(conversa, { status: "open", human_takeover: true, assigned_to: operador.userId });
      assert.equal(await estado(c), undefined);
    });

    await t.test("último balão confirmado da entrega enfileira aviso humano uma vez", async () => {
      const c = await preparar(banco, "Entrega fictícia", "Cliente Teste");
      const texto = "A equipe vai dar continuidade.";
      const registrarEntrega = () => registrarEnvioIa(banco, c.entrada.instancia, "entrega-ficticia", {
        numero: c.numero, origem: c.entrada.origem, texto, encaminharEntrega: true,
      });
      await registrarEntrega();
      await registrarEntrega();
      assert.equal((await estado(c)).status, "pendente");
      const enviar: typeof sendReply = async (_, destino, mensagem) => {
        assert.equal(destino, chipFicticio);
        assert.ok(mensagem.includes(`\nCliente: Cliente Teste\nTelefone: +${c.numero}\n`));
        return "aceite-entrega-ficticia";
      };
      await processarAvisoAtendimento(banco, async () => c.configuracao, enviar, consultarProprietario(c.entrada.instancia));
      assert.equal((await estado(c)).status, "enviado");
      await processarAvisoAtendimento(banco, async () => c.configuracao, naoEnviar, naoConsultarProprietario);
    });

    await t.test("pausa manual preserva o registro do balão já aceito sem abrir outra pendência", async () => {
      const c = await preparar(banco, "Entrega fictícia");
      await banco.execute(sql`UPDATE atendeia_conversations SET ai_paused=true
        WHERE id=${c.entrada.conversaId} AND is_deleted=false`);
      const provedor = "entrega-aceita-antes-da-pausa";
      const texto = "A equipe vai dar continuidade.";
      const registrar = () => registrarEnvioIa(banco, c.entrada.instancia, provedor, {
        numero: c.numero, origem: c.entrada.origem, texto, encaminharEntrega: true,
      });
      await registrar();
      await registrar();
      assert.equal(await estado(c), undefined);
      const baloes = linhas(await banco.execute(sql`SELECT content,sender_type FROM atendeia_messages
        WHERE conversation_id=${c.entrada.conversaId} AND provider_message_id=${provedor} AND is_deleted=false`));
      assert.deepEqual(baloes, [{ content: texto, sender_type: "bot" }]);
    });

    await t.test("revalida modo teste e conversa antes da tentativa e depois de consultar o chip", async () => {
      const c = await preparar(banco);
      await banco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada));
      await pendencia(c);
      await processarAvisoAtendimento(banco, async () => ({ ...c.configuracao, AI_TEST_MODE: "true", AI_TEST_WHATSAPP_NUMBER: `+${chipFicticio}` }),
        naoEnviar, naoConsultarProprietario);
      assert.deepEqual(await estado(c), { status: "bloqueado", codigo: "canal_ou_origem_nao_autorizados" });

      const atendida = await preparar(banco);
      await banco.transaction(tx => enfileirarAvisoAtendimento(tx, atendida.entrada));
      await pendencia(atendida);
      await processarAvisoAtendimento(banco, async () => atendida.configuracao, naoEnviar, async (...args) => {
        await banco.execute(sql`
          UPDATE atendeia_conversations SET status='open', human_takeover=false
          WHERE id=${atendida.entrada.conversaId} AND is_deleted=false
        `);
        return consultarProprietario(atendida.entrada.instancia)(...args);
      });
      assert.equal((await estado(atendida)).status, "bloqueado");
    });

    await t.test("falha externa ou interrupção da reserva não reenvia", async () => {
      const c = await preparar(banco);
      await banco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada));
      await pendencia(c);
      let envios = 0;
      const falhar: typeof sendReply = async () => { envios++; throw new Error("Timeout simulado."); };
      await processarAvisoAtendimento(banco, async () => c.configuracao, falhar, consultarProprietario(c.entrada.instancia));
      await processarAvisoAtendimento(banco, async () => c.configuracao, naoEnviar, naoConsultarProprietario);
      assert.deepEqual(await estado(c), { status: "incerto", codigo: "envio_incerto" });
      assert.equal(envios, 1);

      const interrompida = await preparar(banco);
      await banco.transaction(tx => enfileirarAvisoAtendimento(tx, interrompida.entrada));
      await pendencia(interrompida);
      await banco.execute(sql`
        UPDATE atendeia_atendimento_avisos SET status='enviando', iniciado_em=now()-interval '6 minutes'
        WHERE conversa_id=${interrompida.entrada.conversaId} AND is_deleted=false
      `);
      await processarAvisoAtendimento(banco, async () => interrompida.configuracao, naoEnviar, naoConsultarProprietario);
      assert.deepEqual(await estado(interrompida), { status: "incerto", codigo: "processamento_interrompido" });
    });
  } finally {
    await cliente.close();
  }
});

test("PostgreSQL 16: réplicas reservam uma vez o mesmo aviso interno", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/atendefarma_test");
  const primeiroCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const segundoCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const primeiroBanco = drizzlePostgres(primeiroCliente);
  const segundoBanco = drizzlePostgres(segundoCliente);
  try {
    assert.match((await primeiroCliente`SHOW server_version`)[0].server_version, /^16\./);
    await primeiroCliente`SELECT pg_advisory_lock(hashtextextended('test:fila_avisos_atendimento', 0))`;
    await applyMigrations(primeiroBanco);
    const c = await preparar(primeiroBanco);
    await primeiroBanco.transaction(tx => enfileirarAvisoAtendimento(tx, c.entrada));
    await pendencia(c);
    let envios = 0;
    const enviar: typeof sendReply = async () => { envios++; return "aceite-concorrente-ficticio"; };
    const configuracoes = async () => c.configuracao;
    const request = consultarProprietario(c.entrada.instancia);
    await Promise.all([
      processarAvisoAtendimento(primeiroBanco, configuracoes, enviar, request),
      processarAvisoAtendimento(segundoBanco, configuracoes, enviar, request),
    ]);
    assert.equal(envios, 1);
    assert.equal((await estado(c)).status, "enviado");

    const preco = await preparar(primeiroBanco, "Qual o total da compra?");
    const resultados = await Promise.all([primeiroBanco, segundoBanco].map(banco =>
      notificarSolicitacaoDePreco(banco, preco.entrada.instancia, clienteFicticio, preco.entrada.origem)));
    assert.deepEqual(resultados, [true, true]);
    const [reserva] = linhas<{ total: number }>(await primeiroBanco.execute(sql`
      SELECT count(*)::int AS total FROM atendeia_atendimento_avisos
      WHERE conversa_id=${preco.entrada.conversaId} AND is_deleted=false
    `));
    assert.equal(reserva.total, 1);
    await processarAvisoAtendimento(primeiroBanco, async () => preco.configuracao, enviar, consultarProprietario(preco.entrada.instancia));
    assert.equal((await estado(preco)).status, "enviado");
  } finally {
    await Promise.all([primeiroCliente.end(), segundoCliente.end()]);
  }
});
