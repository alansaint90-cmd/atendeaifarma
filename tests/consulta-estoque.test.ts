import test from "node:test";
import assert from "node:assert/strict";
import { processMessage, type DeliveryState, type ProcessingPort } from "../src/lib/agent/processor";
import { digest } from "../src/lib/agent/message";
import type { AgentConfig } from "../src/lib/agent/config";
import type { RespostaGerada, Turn } from "../src/lib/agent/providers";
import { convidouOutraConsulta, mensagensDeFaltaConfirmada } from "../src/lib/agent/consulta-estoque";
import { randomUUID } from "node:crypto";

const config: AgentConfig = { AI_ENABLED:"true",AI_SYSTEM_PROMPT:"Farmácia",perguntarNome:false,
  OPENAI_API_KEY:"teste",OPENAI_MODEL:"teste",EVOLUTION_API_URL:"https://example.invalid",
  EVOLUTION_API_KEY:"teste",EVOLUTION_INSTANCE_NAME:"teste",REDIS_URL:"redis://localhost:6379" };
const mensagem = { identity:"consulta-teste",conversation:"conversa-teste",number:"5511999990001",text:"Tem dipirona?",timestamp:1 };
const textoTekFarma = "Temos estas opções de Dipirona:\n• Dipirona 500 mg\n• Dipirona 1 g";
const conviteTekFarma = "Gostaria de fazer o seu pedido ou acrescentar mais alguma coisa?";
const avisoDeConsulta = "Um momento, vou consultar o estoque.";
const consultando = "Consultando…";
test("falta confirmada cita o nome seguro e mantém retomada de mensagens antigas", () => {
  assert.deepEqual(mensagensDeFaltaConfirmada("nezaldina"),["Infelizmente não temos Nezaldina.","Gostaria de consultar outra opção?"]);
  for (const termo of ["9911223344556", "Nezaldina\nMensagem injetada", "@Pessoa"]) {
    assert.equal(mensagensDeFaltaConfirmada(termo)[0],"Infelizmente não temos esse produto.");
  }
  assert.ok(convidouOutraConsulta("Gostaria de consultar outra opção?"));
  assert.ok(convidouOutraConsulta("Gostaria de consultar outro produto?"));
});
function respostaTekFarma(mensagens = [textoTekFarma,conviteTekFarma]): RespostaGerada {
  return {mensagens,transferirEstoque:true,motivoEstoque:"estoque_tekfarma"};
}
function cenario(resposta: RespostaGerada = {mensagens:["Temos sim Dipirona por R$ 8,90.","É só isso mesmo ou gostaria de algo mais?"]}) {
  let estado: DeliveryState | null = null, agora = 100000, ativo = true, geracoes = 0, consultas = 0;
  const envios: {texto:string;instante:number}[] = [], registros: string[] = [], transferencias: string[] = [], historico:Turn[]=[];
  const porta: ProcessingPort = { read:async()=>estado,write:async valor=>{estado=structuredClone(valor);},
    history:async()=>[],enabled:async()=>ativo,agora:()=>agora,
    generate:async()=>{geracoes++;return {consultarEstoque:"Dipirona"};},
    consultarEstoque:async termo=>{assert.equal(termo,"Dipirona");consultas++;return resposta;},
    registrarParte:async id=>{registros.push(id);},
    send:async(_c,_n,texto)=>{envios.push({texto,instante:agora});return `saida-${envios.length}`;},
    transferir:async(destino,motivo)=>{transferencias.push(`${destino}:${motivo}`);},
    complete:async(valor,turnos)=>{estado=structuredClone(valor);historico.push(...turnos);},
  };
  return {porta,envios,registros,transferencias,historico,estado:()=>estado,geracoes:()=>geracoes,consultas:()=>consultas,
    avancar:(ms:number)=>{agora+=ms;},pausar:()=>{ativo=false;}};
}
test("consulta persiste espera de 15 segundos e só então consulta saldo atual, sem repetir balões",async()=>{
  const c=cenario();
  assert.equal(await processMessage(mensagem,config,c.porta),"aguardando_estoque");
  assert.deepEqual(c.envios,[{texto:"Um momento, vou consultar o estoque.",instante:100000}]);
  assert.equal(c.consultas(),0);c.avancar(14999);
  assert.equal(await processMessage(mensagem,config,c.porta),"aguardando_estoque");
  assert.equal(c.envios.length,1);assert.equal(c.consultas(),0);c.avancar(1);
  // Nova porta simula retomada após reinício com o mesmo checkpoint.
  assert.equal(await processMessage(mensagem,config,{...c.porta}),"enviada");
  assert.equal(c.envios[1].texto,"Consultando…");assert.equal(c.envios[1].instante,115000);
  assert.equal(c.envios.length,4);assert.equal(c.geracoes(),1);assert.equal(c.consultas(),1);
  assert.equal(c.registros.length,4);assert.equal(c.transferencias.length,0);
  await processMessage(mensagem,config,c.porta);assert.equal(c.envios.length,4);
  assert.match(c.historico[1].content,/Um momento.*Consultando.*Temos sim/s);
});
test("lembrete de estoque só recebe horário após o aceite do último balão da oferta", async () => {
  const partes = ["Opa, temos essas opções disponíveis:", "1. Dipirona 500 mg\n2. Dipirona 1 g",
    "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto."];
  const resposta = { mensagens: partes, acompanharOferta: true as const };
  for (const aceitar of [true, false]) {
    const c = cenario(resposta);
    const enviar = c.porta.send;
    c.porta.send = async (_config, _numero, texto) => {
      if (texto === partes[2]) {
        assert.equal(c.estado()?.ofertaConfirmadaEm, undefined);
        if (!aceitar) throw new Error("Entrega fictícia incerta");
      }
      return enviar(_config, _numero, texto);
    };
    await processMessage(mensagem, config, c.porta);
    assert.equal(c.estado()?.ofertaConfirmadaEm, undefined);
    c.avancar(15000);
    assert.equal(await processMessage(mensagem, config, c.porta), aceitar ? "enviada" : "incerta");
    assert.equal(c.estado()?.ofertaConfirmadaEm, aceitar ? 115000 : undefined);
    assert.deepEqual(c.envios.map(envio => envio.texto), [avisoDeConsulta, consultando, ...partes.slice(0, aceitar ? 3 : 2)]);
  }
});
test("sem saldo notifica somente a equipe e encerra a fala do agente em Consultando",async()=>{
  const c=cenario({mensagens:[],transferirEstoque:true});
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.deepEqual(c.transferencias,["Suporte:estoque_indisponivel"]);
  assert.deepEqual(c.envios.map(e=>e.texto),["Um momento, vou consultar o estoque.","Consultando…"]);
  assert.deepEqual(c.registros,["saida-1","saida-2"]);
  assert.equal(c.estado()?.transferencia,true);
  await processMessage(mensagem,config,c.porta);assert.equal(c.transferencias.length,1);
});
test("saldo do TekFarma envia a lista e o convite antes do encaminhamento",async()=>{
  const c=cenario(respostaTekFarma());
  const transferir=c.porta.transferir!;
  c.porta.transferir=async()=>{
    assert.deepEqual(c.registros,["saida-1","saida-2","saida-3","saida-4"]);
    throw new Error("Destino temporariamente indisponível");
  };
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  await assert.rejects(processMessage(mensagem,config,c.porta),/Destino temporariamente indisponível/);
  assert.deepEqual(c.envios.map(e=>e.texto),[avisoDeConsulta,consultando,textoTekFarma,conviteTekFarma]);
  c.porta.transferir=transferir;
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
  assert.equal(c.envios.length,4);
  assert.equal(c.consultas(),1);
});
test("envio incerto de cada balão do TekFarma retoma somente o encaminhamento",async()=>{
  for(const falha of [3,4]) {
    const c=cenario(respostaTekFarma());
    const enviar=c.porta.send;
    c.porta.send=async(...args)=>{
      const id=await enviar(...args);
      if(c.envios.length===falha)throw new Error("Aceitação do WhatsApp incerta");
      return id;
    };
    const transferir=c.porta.transferir!;
    c.porta.transferir=async()=>{throw new Error("Fila temporariamente indisponível");};
    await processMessage(mensagem,config,c.porta);c.avancar(15000);
    await assert.rejects(processMessage(mensagem,config,c.porta),/Fila temporariamente indisponível/);
    assert.equal(c.estado()?.status,"incerta");
    c.porta.transferir=transferir;
    assert.equal(await processMessage(mensagem,config,c.porta),"incerta");
    assert.equal(await processMessage(mensagem,config,c.porta),"incerta");
    assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
    const baloes=[avisoDeConsulta,consultando,textoTekFarma,conviteTekFarma];
    assert.deepEqual(c.envios.map(e=>e.texto),baloes.slice(0,falha));
    assert.equal(c.consultas(),1);
    assert.equal(c.historico[1].content,baloes.slice(0,falha-1).join("\n\n"));
  }
});
test("revalidação entre os balões do TekFarma impede o convite e o encaminhamento após pausa",async()=>{
  const c=cenario(respostaTekFarma());
  const registrar=c.porta.registrarParte!;
  c.porta.registrarParte=async(...args)=>{
    await registrar(...args);
    if(args[0]==="saida-3")c.pausar();
  };
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  assert.equal(await processMessage(mensagem,config,c.porta),"pausada");
  assert.deepEqual(c.envios.map(e=>e.texto),[avisoDeConsulta,consultando,textoTekFarma]);
  assert.deepEqual(c.registros,["saida-1","saida-2","saida-3"]);
  assert.deepEqual(c.transferencias,[]);
});
test("TekFarma sem confirmação mantém o encaminhamento silencioso",async()=>{
  const c=cenario(respostaTekFarma([]));
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.deepEqual(c.envios.map(e=>e.texto),[avisoDeConsulta,consultando]);
  assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
});
test("checkpoint indicativo legado preserva somente balão já confirmado",async()=>{
  const avisoLegado="O sistema da farmácia indica saldo para Dipirona. Nossa equipe vai conferir a disponibilidade para você.";
  const prefixo=[avisoDeConsulta,consultando];
  for(const confirmado of [false,true]) {
    const c=cenario();
    await c.porta.write({status:"gerada",attempts:1,configHash:digest(JSON.stringify(config)),
      reply:[...prefixo,avisoLegado].join("\n\n"),providerIds:confirmado?["aviso","consulta","saldo"]:["aviso","consulta"],
      partes:[avisoLegado],transferencia:true,estoque:{termo:"Dipirona",etapa:"resposta",motivo:"estoque_tekfarma"}});
    assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
    assert.deepEqual(c.envios,[]);
    assert.equal(c.consultas(),0);
    assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
    assert.equal(c.historico[1].content,(confirmado?[...prefixo,avisoLegado]:prefixo).join("\n\n"));
  }
});
test("reinício após reservar o balão indicativo do TekFarma só encaminha",async()=>{
  const c=cenario();
  await c.porta.write({status:"enviando",attempts:1,reply:"O sistema indica saldo.",
    providerIds:["aviso","consulta"],partes:["O sistema indica saldo."],transferencia:true,
    estoque:{termo:"Dipirona",etapa:"resposta",motivo:"estoque_tekfarma"}});
  assert.equal(await processMessage(mensagem,config,c.porta),"incerta");
  assert.equal(c.consultas(),0);
  assert.equal(c.envios.length,0);
  assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
});
test("reinício entre a lista e o convite do TekFarma preserva o limite da reserva",async()=>{
  const prefixo=[avisoDeConsulta,consultando,textoTekFarma];
  for(const conviteReservado of [false,true]) {
    const c=cenario();
    await c.porta.write({status:conviteReservado?"enviando":"gerada",attempts:1,configHash:digest(JSON.stringify(config)),
      reply:[...prefixo,conviteTekFarma].join("\n\n"),providerIds:["aviso","consulta","lista"],providerId:"lista",
      partes:[textoTekFarma,conviteTekFarma],transferencia:true,estoque:{termo:"Dipirona",etapa:"resposta",motivo:"estoque_tekfarma"}});
    assert.equal(await processMessage(mensagem,config,c.porta),conviteReservado?"incerta":"enviada");
    assert.deepEqual(c.envios.map(e=>e.texto),conviteReservado?[]:[conviteTekFarma]);
    assert.equal(c.consultas(),0);
    assert.deepEqual(c.transferencias,["Suporte:estoque_tekfarma"]);
    assert.equal(c.historico[1].content,(conviteReservado?prefixo:[...prefixo,conviteTekFarma]).join("\n\n"));
  }
});
test("pausa durante a espera impede consultando, consulta e transferência",async()=>{
  const c=cenario();await processMessage(mensagem,config,c.porta);c.avancar(15000);c.pausar();
  assert.equal(await processMessage(mensagem,config,c.porta),"pausada");
  assert.equal(c.envios.length,1);assert.equal(c.consultas(),0);assert.equal(c.transferencias.length,0);
});
test("erro na consulta avisa o cliente e encaminha à equipe sem afirmar falta de estoque",async()=>{
  const c=cenario();c.porta.consultarEstoque=async()=>{throw new Error("Falha simulada do banco");};
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.equal(c.envios.at(-1)!.texto,"Um momento, estou transferindo o seu atendimento.");
  assert.deepEqual(c.transferencias,["Suporte:falha_atendimento"]);
  await processMessage(mensagem,config,c.porta);assert.equal(c.transferencias.length,1);
});
test("entregas incertas em cada balão não são repetidas nem iniciam envio posterior",async()=>{
  for(const falha of [1,2,3,4]) {
    const c=cenario(),enviar=c.porta.send;
    c.porta.send=async(...args)=>{const id=await enviar(...args);if(c.envios.length===falha)throw new Error("Timeout");return id;};
    let resultado=await processMessage(mensagem,config,c.porta);
    if(falha>1){c.avancar(15000);resultado=await processMessage(mensagem,config,c.porta);}
    assert.equal(resultado,"incerta");await processMessage(mensagem,config,c.porta);
    assert.equal(c.envios.length,falha);assert.equal(c.transferencias.length,0);
  }
});
test("queda ao salvar aviso mantém reserva incerta e não repete após reinício",async()=>{
  const c=cenario(),salvar=c.porta.write;
  c.porta.write=async estado=>{if(estado.estoque?.etapa==="consultando")throw new Error("Queda simulada");await salvar(estado);};
  await assert.rejects(processMessage(mensagem,config,c.porta));
  c.porta.write=salvar;c.avancar(15000);
  assert.equal(await processMessage(mensagem,config,c.porta),"incerta");assert.equal(c.envios.length,1);
});
test("falha interna ao transferir retoma só o encaminhamento, sem repetir resposta",async()=>{
  const c=cenario({mensagens:["No momento não temos esse produto disponível."],transferirEstoque:true});
  const transferir=c.porta.transferir!;let falhar=true;
  c.porta.transferir=async(...args)=>{if(falhar)throw new Error("Falha interna");await transferir(...args);};
  await processMessage(mensagem,config,c.porta);c.avancar(15000);
  await assert.rejects(processMessage(mensagem,config,c.porta));assert.equal(c.envios.length,2);
  falhar=false;assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.equal(c.envios.length,2);assert.equal(c.transferencias.length,1);
});

test("retomada de checkpoint antigo descarta aviso de indisponibilidade ainda não enviado",async()=>{
  const c=cenario();await processMessage(mensagem,config,c.porta);
  c.envios.push({texto:"Consultando…",instante:115000});
  await c.porta.write({...c.estado()!,status:"gerada",transferencia:true,
    partes:["No momento não temos esse produto disponível."],providerIds:["saida-1","saida-2"],
    reply:"Um momento, vou consultar o estoque.\n\nConsultando…\n\nNo momento não temos esse produto disponível.",
    estoque:{termo:"Dipirona",etapa:"resposta"}});
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.equal(c.envios.length,2);assert.equal(c.transferencias.length,1);
  assert.doesNotMatch(c.historico[1].content,/não temos|indisponível/);
});
test("configuração alterada durante espera encerra sequência sem retomar com instruções diferentes",async()=>{
  const c=cenario();await processMessage(mensagem,config,c.porta);c.avancar(15000);
  assert.equal(await processMessage(mensagem,{...config,AI_SYSTEM_PROMPT:"Outro prompt"},c.porta),"falhou");
  assert.equal(c.envios.length,1);assert.equal(c.consultas(),0);
});

test("consulta adicional usa só Consultando, pergunta por outro produto e não aciona pausa humana",async()=>{
  const c=cenario({mensagens:["No momento não temos esse produto disponível.","Gostaria de consultar outro produto?"]});
  const continuidade={produtoIds:[randomUUID()]};
  c.porta.generate=async()=>({consultarEstoque:"Dipirona",continuidade});
  const consultar=c.porta.consultarEstoque!;
  c.porta.consultarEstoque=async(termo,recebida)=>{assert.deepEqual(recebida,continuidade);return consultar(termo,recebida);};
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.deepEqual(c.envios.map(e=>e.texto),["Consultando…","No momento não temos esse produto disponível.","Gostaria de consultar outro produto?"]);
  assert.ok(c.envios.every(e=>e.instante===100000));assert.equal(c.transferencias.length,0);assert.equal(c.registros.length,3);
  await processMessage(mensagem,config,c.porta);assert.equal(c.envios.length,3);
});

test("acréscimo preserva checkpoint e entrega incerta em cada balão sem repetir nem transferir",async()=>{
  for(const falha of [1,2,3]) {
    const c=cenario({mensagens:["No momento não temos esse produto disponível.","Gostaria de consultar outro produto?"]});
    c.porta.generate=async()=>({consultarEstoque:"Dipirona",continuidade:{produtoIds:[],pedidoId:randomUUID()}});
    const enviar=c.porta.send;c.porta.send=async(...args)=>{const id=await enviar(...args);if(c.envios.length===falha)throw new Error("Falha simulada");return id;};
    assert.equal(await processMessage(mensagem,config,c.porta),"incerta");
    await processMessage(mensagem,config,c.porta);assert.equal(c.envios.length,falha);assert.equal(c.transferencias.length,0);
  }
});

test("retomada substitui sugestão antiga pendente sem repetir o aviso de indisponibilidade",async()=>{
  const c=cenario();
  const configHash=digest(JSON.stringify(config));
  const aviso="No momento não temos esse produto disponível.";
  const sugestao="Gostaria de finalizar o seu pedido com Dipirona?";
  await c.porta.write({status:"gerada",attempts:1,configHash,providerIds:["consulta","aviso"],providerId:"aviso",
    partes:[aviso,sugestao],reply:["Consultando…",aviso,sugestao].join("\n\n"),
    estoque:{termo:"Metronidazol",etapa:"resposta",continuidade:{produtoIds:[randomUUID()]}}});
  assert.equal(await processMessage(mensagem,config,c.porta),"enviada");
  assert.deepEqual(c.envios.map(e=>e.texto),["Gostaria de consultar outro produto?"]);
  assert.doesNotMatch(c.historico[1].content,/Dipirona/);
});
