import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { respostaProduto } from "../src/lib/farmacia/agente";
import { exibiuOferta } from "../src/lib/farmacia/fala-pedido";
import type { Produto } from "../src/lib/farmacia/catalogo";
import { processMessage, type DeliveryState, type ProcessingPort } from "../src/lib/agent/processor";
import { incomingMessage } from "../src/lib/agent/message";
import { ProviderError } from "../src/lib/agent/providers";
import type { AgentConfig } from "../src/lib/agent/config";

const produto = (v:Partial<Produto>={}):Produto => ({id:randomUUID(),nome:"Dipirona",principio:"",generico:"",fabricante:"",
  categoria:"Medicamentos",concentracao:"500 mg",apresentacao:"caixa com 30 comprimidos",embalagem:30,ean:null,
  sku:randomUUID(),preco:"8.90",promocional:null,minimo:0,receita:false,controle:"",ativo:true,medicamento:true,
  observacoes:"",aliases:"",atualizadoEm:new Date().toISOString(),disponivel:10,fisico:10,reservado:0,validade:"2099-12-31",vencido:false,vencendo:false,...v});
function mensagens(r:unknown):string[] {
  assert.ok(r && typeof r==="object" && "mensagens" in r);
  return (r as {mensagens:string[]}).mensagens;
}
test("reconhece ofertas atuais e conversas com perguntas legadas no histórico",()=>{
  assert.ok(exibiuOferta("Consultando…\n\nTemos sim Dipirona."));
  assert.ok(exibiuOferta("Opa, temos estas opções disponíveis:\n1. Dipirona 500 mg"));
  assert.ok(exibiuOferta("Consultando…\n\nOpa, temos essas opções disponíveis:\n\n1. Dipirona 500 mg\n\nQual dessas opções você prefere? Pode responder com um número ou o nome do produto."));
  assert.ok(exibiuOferta("Temos sim Dipirona.\n\nÉ só isso mesmo ou gostaria de algo mais?"));
  assert.ok(exibiuOferta("Temos sim Dipirona.\n\nGostaria de fazer o seu pedido?"));
  assert.ok(!exibiuOferta("Temos sim Dipirona.\n\nQuantas embalagens você deseja?"));
  assert.ok(!exibiuOferta("Qual é o endereço da entrega?"));
});
test("produto disponível tem oferta curta em um balão e indica acompanhamento",()=>{
  const resposta=respostaProduto([produto()],1);
  assert.ok(typeof resposta==="object"&&"acompanharOferta" in resposta&&resposta.acompanharOferta);
  const partes=mensagens(resposta);
  assert.equal(partes.length,1);assert.match(partes[0],/Temos sim.*Dipirona.*500 mg.*caixa com 30 comprimidos.*R\$ 8,90/s);
  assert.doesNotMatch(partes[0],/10 embalagens|lote|validade|sujeita à reserva|1\.|\?/i);
});
test("cadastro sem saldo não aparece junto à apresentação disponível",()=>{
  const partes=mensagens(respostaProduto([produto({disponivel:0,preco:"5.00",apresentacao:"gotas"}),produto()],2));
  assert.doesNotMatch(partes.join(" "),/Indisponível|gotas|5,00/);assert.match(partes[0],/R\$ 8,90/);
});
test("não oferece compra quando todas as apresentações estão sem saldo",()=>{
  const r=respostaProduto([produto({disponivel:0})],1);
  assert.deepEqual(mensagens(r),[],"A resposta final sobre disponibilidade cabe ao atendente.");
  assert.ok(typeof r==="object"&&"transferirEstoque" in r&&r.transferirEstoque);
});
test("opções disponíveis mantêm concentração, apresentação, promoção e aviso de receita",()=>{
  const partes=mensagens(respostaProduto([produto(),produto({concentracao:"1 g",apresentacao:"caixa com 10 comprimidos",promocional:"7.90",receita:true})],2));
  assert.deepEqual(partes,["Opa, temos essas opções disponíveis:",
    "1. Dipirona — 500 mg — caixa com 30 comprimidos, por R$ 8,90.\n2. Dipirona — 1 g — caixa com 10 comprimidos, por R$ 7,90. A liberação exige conferência de receita pelo farmacêutico.",
    "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto."]);
});
test("balões comerciais têm checkpoint por envio, pausa e proteção contra repetição",async()=>{
  const config:AgentConfig={AI_ENABLED:"true",AI_SYSTEM_PROMPT:"Atendimento da farmácia",perguntarNome:false,
    OPENAI_API_KEY:"teste",OPENAI_MODEL:"teste",EVOLUTION_API_URL:"https://example.invalid",EVOLUTION_API_KEY:"teste",EVOLUTION_INSTANCE_NAME:"teste",REDIS_URL:"redis://localhost:6379"};
  const entrada=incomingMessage({event:"messages.upsert",instance:"teste",data:{key:{id:randomUUID(),remoteJid:"5571999990001@s.whatsapp.net",fromMe:false},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:"Tem dipirona?"}}},"teste")!;
  for(const modo of ["normal","pausa","incerta"]){
    let estado:DeliveryState|null=null;const envios:string[]=[],registrados:string[]=[];
    const partes=["Pedido registrado:\n1 × Dipirona por R$ 8,90.","Confirma os itens para fazer a compra?"];
    const porta:ProcessingPort={read:async()=>estado,write:async v=>{estado=v;},history:async()=>[],
      complete:async v=>{estado=v;},enabled:async()=>modo!=="pausa"||envios.length===0,
      generate:async()=>({mensagens:partes}),registrarParte:async id=>{registrados.push(id);},
      send:async(_c,_n,texto)=>{envios.push(texto);if(modo==="incerta"&&envios.length===2)throw new ProviderError("envio_incerto");return `id-${envios.length}`;}};
    assert.equal(await processMessage(entrada,config,porta),modo==="normal"?"enviada":modo==="pausa"?"pausada":"incerta");
    await processMessage(entrada,config,porta);
    assert.deepEqual(envios,modo==="pausa"?partes.slice(0,1):partes);
    assert.deepEqual(registrados,modo==="normal"?["id-1","id-2"]:["id-1"]);
  }
});
