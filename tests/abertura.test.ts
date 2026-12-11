import test from "node:test";
import assert from "node:assert/strict";
import { processMessage, type DeliveryState, type ProcessingPort } from "../src/lib/agent/processor";
import { configurarAgente } from "../src/lib/agent/config";
import { chatbotExample } from "../src/lib/chatbots/defaults";
import { incomingMessage } from "../src/lib/agent/message";
import { extrairNomeInformado, respostaComNome } from "../src/lib/agent/nome";
import type { Turn } from "../src/lib/agent/providers";

const abertura = ["Olá, bem-vindo à LevLava Lavanderia Express em Vilas do Atlântico.",
  "Nós estamos abertos 24 horas. Qual é o seu nome para que eu possa te atender melhor?"];
const config = configurarAgente({ AI_ENABLED: "true", OPENAI_API_KEY: "sk-test-only", OPENAI_MODEL: "modelo",
  EVOLUTION_API_URL: "https://example.invalid", EVOLUTION_API_KEY: "teste", EVOLUTION_INSTANCE_NAME: "levaelava",
  REDIS_URL: "redis://localhost:6379" }, { ...chatbotExample, context: "Prompt do painel", openingMessages: abertura }).data!;
const mensagem = incomingMessage({ instance: "levaelava", event: "messages.upsert", data: {
  key: { id: "teste", fromMe: false, remoteJid: "5511999999999@s.whatsapp.net" },
  messageTimestamp: 1700000000, message: { conversation: "Oi" } } }, "levaelava", 1700000000000)!;
function fixture() {
  let estado: DeliveryState | null = null;
  const envios: string[] = [], registrados: string[] = [], historico: Turn[] = [];
  const port: ProcessingPort = {
    read: async () => estado, write: async valor => { estado = structuredClone(valor); },
    history: async () => historico, enabled: async () => true,
    generate: async () => "Resposta do prompt. Qual seu nome?",
    send: async (_config, _numero, texto) => { envios.push(texto); return `id-${envios.length}`; },
    registrarParte: async id => { registrados.push(id); },
    complete: async (valor, turnos) => { estado = valor; historico.push(...turnos); },
  };
  return { port, envios, registrados, historico, estado: () => estado };
}
test("qual seu nome não recebe pergunta duplicada e reconhece a resposta seguinte", () => {
  for (const pergunta of ["Qual seu nome para eu te atender melhor?", "Qual é o seu nome?", "Como prefere ser chamado?"]) {
    assert.equal(respostaComNome(pergunta, null), pergunta);
    assert.equal(extrairNomeInformado("Alan", [{ role: "assistant", content: pergunta }]), "Alan");
  }
});
test("abertura envia dois balões literais em ordem, registra todos os IDs e não chama a IA", async () => {
  const f = fixture(); f.port.generate = async () => { throw new Error("Não gerar a abertura fixa"); };
  assert.equal(await processMessage(mensagem, config, f.port), "enviada");
  assert.deepEqual(f.envios, abertura); assert.deepEqual(f.registrados, ["id-1", "id-2"]);
  assert.equal(f.historico[1].content, abertura.join("\n\n"));
  assert.equal(await processMessage(mensagem, config, f.port), "enviada");
  assert.equal(f.envios.length, 2);
});
test("pausa humana entre balões interrompe a sequência sem reenviar o primeiro", async () => {
  const f = fixture(); f.port.enabled = async () => f.envios.length === 0;
  assert.equal(await processMessage(mensagem, config, f.port), "pausada");
  assert.deepEqual(f.envios, [abertura[0]]);
  f.port.enabled = async () => true;
  assert.equal(await processMessage(mensagem, config, f.port), "enviada");
  assert.deepEqual(f.envios, abertura);
});
test("falha no segundo balão não repete nenhum envio, nem após reinício", async () => {
  const f = fixture(); const enviar = f.port.send;
  f.port.send = async (...args) => { if (f.envios.length) throw new Error("Timeout"); return enviar(...args); };
  assert.equal(await processMessage(mensagem, config, f.port), "incerta");
  assert.equal(await processMessage(mensagem, config, f.port), "incerta");
  assert.deepEqual(f.envios, [abertura[0]]);
});
test("assunto fora do escopo mantém pendência se a recepção tiver entrega incerta", async () => {
  const f = fixture();
  const tentativas: string[] = [], encaminhamentos: string[] = [];
  f.port.enabled = async () => !encaminhamentos.length;
  f.port.generate = async () => ({ foraEscopo: true, recepcao: "Olá! Aqui é a Débora, da Farmácia WE. Como posso ajudar?" });
  f.port.send = async (_config, _numero, texto) => { tentativas.push(texto); throw new Error("Timeout"); };
  f.port.transferir = async (_destino, motivo) => { if (motivo) encaminhamentos.push(motivo); };
  const entrada = { ...mensagem, text: "Qual é o placar do jogo?" };
  assert.equal(await processMessage(entrada, config, f.port), "incerta");
  assert.equal(await processMessage(entrada, config, f.port), "incerta");
  assert.equal(tentativas.length, 1);
  assert.deepEqual(encaminhamentos, ["fora_escopo"]);
});
test("falhas repetidas na geração encaminham à equipe uma vez", async () => {
  const f = fixture();
  const encaminhamentos: (string | undefined)[] = [];
  f.port.generate = async () => { throw new Error("Falha fictícia na geração"); };
  f.port.transferir = async (_destino, motivo) => { encaminhamentos.push(motivo); };
  const cfg = { ...config, openingMessages: undefined };
  assert.equal(await processMessage(mensagem, cfg, f.port), "repetir");
  assert.equal(await processMessage(mensagem, cfg, f.port), "repetir");
  assert.equal(await processMessage(mensagem, cfg, f.port), "enviada");
  assert.equal(await processMessage(mensagem, cfg, f.port), "enviada");
  assert.deepEqual(f.envios, ["Um momento, estou transferindo o seu atendimento."]);
  assert.deepEqual(encaminhamentos, ["falha_atendimento"]);
});
test("pedido de falar com alguém não anuncia transferência se o encaminhamento falhar", async () => {
  const f = fixture();
  f.port.generate = async () => ({ transferir: true, solicitacaoHumana: true });
  f.port.transferir = async () => false;
  const entrada = { ...mensagem, text: "Quero falar com a farmacêutica" };
  assert.equal(await processMessage(entrada, config, f.port), "falhou");
  assert.equal(f.estado()?.code, "encaminhamento_humano_indisponivel");
  assert.deepEqual(f.envios, []);
});
test("queda ao persistir o primeiro balão confirmado não permite reenvio", async () => {
  const f = fixture(); const gravar = f.port.write;
  f.port.write = async estado => {
    if (estado.status === "gerada" && estado.providerIds?.length) throw new Error("Redis indisponível");
    await gravar(estado);
  };
  await assert.rejects(processMessage(mensagem, config, f.port));
  f.port.write = gravar;
  assert.equal(await processMessage(mensagem, config, f.port), "incerta");
  assert.deepEqual(f.envios, [abertura[0]]);
});
test("sem abertura, cliente conhecido ou pergunta direta segue o prompt", async () => {
  for (const caso of ["sem abertura", "cliente conhecido", "pergunta direta", "histórico"]) {
    const f = fixture();
    if (caso === "cliente conhecido") f.port.contactName = async () => "Alan";
    if (caso === "histórico") f.historico.push({ role: "user", content: "Anterior" });
    await processMessage(caso === "pergunta direta" ? { ...mensagem, text: "Qual o endereço?" } : mensagem,
      caso === "sem abertura" ? { ...config, openingMessages: undefined } : config, f.port);
    assert.deepEqual(f.envios, ["Resposta do prompt. Qual seu nome?"]);
  }
});
test("mudança de configuração após primeiro balão não reinicia a abertura", async () => {
  const f = fixture(); f.port.enabled = async () => f.envios.length === 0;
  await processMessage(mensagem, config, f.port); f.port.enabled = async () => true;
  assert.equal(await processMessage(mensagem, { ...config, openingMessages: ["Nova abertura"] }, f.port), "falhou");
  assert.deepEqual(f.envios, [abertura[0]]);
});

test("aviso de entrega aceito retoma o encaminhamento sem reenviar, mesmo com a IA já pausada", async () => {
  const f=fixture();
  const cfg={...config,openingMessages:undefined};
  const aviso="Os dados estão registrados. A equipe vai dar continuidade à entrega.";
  f.port.generate=async()=>({mensagens:["Pedido registrado.",aviso],encaminharEntrega:true});
  let pausada=false, tentativas=0;
  f.port.enabled=async()=>!pausada;
  f.port.registrarParte=async(id,texto,encaminhar)=>{
    if(!encaminhar) {
      assert.equal(id,"id-1");assert.equal(pausada,false);return;
    }
    assert.equal(id,"id-2");assert.equal(texto,aviso);
    pausada=true;
    if(++tentativas===1)throw new Error("Falha simulada após gravar a pausa");
  };
  await assert.rejects(processMessage(mensagem,cfg,f.port),/Falha simulada/);
  assert.equal(f.estado()?.confirmarEncaminhamento,true);
  assert.equal(await processMessage(mensagem,cfg,f.port),"enviada");
  assert.equal(await processMessage(mensagem,cfg,f.port),"enviada");
  assert.equal(tentativas,2);
  assert.deepEqual(f.envios,["Pedido registrado.",aviso]);
  assert.equal(f.historico.length,2);
});

test("aviso de entrega incerto não conclui a pausa nem é reenviado", async () => {
  const f=fixture();
  const cfg={...config,openingMessages:undefined};
  f.port.generate=async()=>({mensagens:["A equipe vai dar continuidade."],encaminharEntrega:true});
  f.port.send=async()=>{throw new Error("Timeout");};
  assert.equal(await processMessage(mensagem,cfg,f.port),"incerta");
  assert.equal(await processMessage(mensagem,cfg,f.port),"incerta");
  assert.deepEqual(f.registrados,[]);
});
