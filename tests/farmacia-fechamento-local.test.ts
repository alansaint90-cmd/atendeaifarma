import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { incomingMessage } from "../src/lib/agent/message";
import type { AgentConfig } from "../src/lib/agent/config";
import type { RespostaGerada, Turn } from "../src/lib/agent/providers";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { consultaEstoqueFarmacia, geradorFarmacia } from "../src/lib/farmacia/agente";
import { consultarProdutos, salvarProduto } from "../src/lib/farmacia/catalogo";
import { listarPedidos } from "../src/lib/farmacia/consultas";
import { perguntaDestinatario, perguntaEndereco } from "../src/lib/farmacia/pagamento";
import { receberOperacao } from "../src/lib/operacao/receber";

const instancia = "fechamento-local";
const perguntaPagamento = "Qual forma de pagamento você prefere: Pix, dinheiro ou cartão?";
const config:AgentConfig = { AI_ENABLED:"true", AI_SYSTEM_PROMPT:"Teste local", OPENAI_API_KEY:"ficticia",
  OPENAI_MODEL:"teste", EVOLUTION_API_URL:"https://example.invalid", EVOLUTION_API_KEY:"ficticia",
  EVOLUTION_INSTANCE_NAME:instancia, REDIS_URL:"redis://localhost:6379" };

test("seleção de oferta local fecha ou preserva o pedido conforme a fala do cliente",async t=>{
  const cliente=new PGlite(),banco=drizzle(cliente);
  const autor={userId:randomUUID(),papel:"admin" as const};
  try {
    await applyMigrations(banco);
    await cliente.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Gestor fictício','admin',true,$2)",[autor.userId,systemUserId]);
    for(const [nome,concentracao] of [["Dipirona",""],["Soro fisiológico",""],["Produto Variante","50 mg/mL"],["Produto Variante","500 mg"]]) {
      await salvarProduto(banco,autor,{id:null,atualizadoEm:null,produto:{nome,sku:randomUUID(),apresentacao:"caixa com 10 unidades",
        preco:"8.90",receita:false,ativo:true,principio:"",generico:"",fabricante:"",categoria:"Medicamentos",
        concentracao,embalagem:1,ean:null,promocional:null,minimo:0,controle:"",medicamento:true,observacoes:"",aliases:""},
        estoqueInicial:{codigo:"LOTE-TESTE",validade:"2099-12-31",quantidade:5,chave:randomUUID()}});
    }

    const sessao=(numero:string)=>{
      const historico:Turn[]=[];
      async function atender(texto:string,consulta?:string) {
        const evento={instance:instancia,event:"messages.upsert" as const,data:{key:{id:randomUUID(),fromMe:false,remoteJid:`${numero}@s.whatsapp.net`},
          messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:texto}}};
        await receberOperacao(banco,evento);
        const mensagem=incomingMessage(evento,instancia);
        assert.ok(mensagem);
        const resposta:RespostaGerada=consulta?await consultaEstoqueFarmacia(banco,instancia,mensagem)(consulta)
          :await geradorFarmacia(banco,instancia,mensagem,async()=>assert.fail("A seleção local deve resolver a fala sem chamar o modelo."))(config,historico,texto);
        if(typeof resposta!=="string")assert.ok("mensagens" in resposta,"A quantidade deve seguir para o pedido sem consultar estoque de novo.");
        const partes=typeof resposta==="string"?[resposta]:resposta.mensagens;
        historico.push({role:"user",content:texto},{role:"assistant",content:partes.join("\n\n")});
        return partes;
      }
      return {atender,pedidos:async()=>(await listarPedidos(banco,autor,{termo:numero})).pedidos};
    };

    await t.test("'1 só' fecha com uma pergunta por vez",async()=>{
      const {atender,pedidos}=sessao("5511999990001");
      const oferta=await atender("Tem Dipirona?","Dipirona");
      assert.equal(oferta[1],"É só isso mesmo ou gostaria de algo mais?");
      const horario = ["Horário de atendimento da Farmácia WE\n• Segunda a sábado: das 7h às 22h.\n• Domingos e feriados: das 8h às 20h."];
      assert.deepEqual(await atender("Oi, qual o horário de funcionamento?"), horario);
      assert.deepEqual(await atender("Vocês abrem no feriado?"), horario);
      assert.match((await atender("É só isso mesmo.")).at(-1)??"",/Quantas embalagens/);
      assert.deepEqual(await pedidos(),[]);
      assert.deepEqual(await atender("1 só"),["Um momento.",perguntaEndereco]);
      const [pedido]=await pedidos();
      assert.equal(pedido.status,"aguardando_pagamento");
      assert.deepEqual(pedido.itens.map(item=>item.quantidade),[1]);
      assert.deepEqual(await atender("Das Flores\n10\nCentro"),["Endereço registrado.",perguntaDestinatario]);
      assert.deepEqual(await atender("Cliente Teste"),["Nome de quem vai receber registrado.",perguntaPagamento]);
      assert.match((await atender("Dinheiro")).join(" "),/troco/i);
      assert.deepEqual((await pedidos())[0].pagamento,{forma:"dinheiro",estado:"na_entrega"});
      assert.equal((await consultarProdutos(banco,autor,{termo:"Dipirona"})).produtos[0].fisico,5);
    });

    await t.test("escolhe mais de uma oferta e aguarda a confirmação de fechamento",async()=>{
      const {atender,pedidos}=sessao("5511999990002");
      await atender("Tem Dipirona?","Dipirona");
      assert.match((await atender("Pronto, eu vou querer Dipirona e vou querer outra coisa.")).at(-1)??"",/Quantas embalagens.*mais você quer incluir/);
      assert.match((await atender("1 só")).at(-1)??"",/Qual produto você deseja acrescentar/);
      const [aberto]=await pedidos();
      assert.equal(aberto.status,"aguardando_confirmacao");
      await atender("Tem soro fisiológico?","Soro fisiológico");
      assert.match((await atender("Pode fechar")).join(" "),/Soro fisiológico.*Quantas embalagens/s);
      assert.doesNotMatch((await atender("Uma embalagem")).join(" "),/endereço|Pix, dinheiro ou cartão/);
      const [comNovosItens]=await pedidos();
      assert.equal(comNovosItens.id,aberto.id);
      assert.deepEqual(comNovosItens.itens.map(item=>item.quantidade),[1,1]);
      assert.deepEqual(await atender("Pode fechar"),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
    });
    await t.test("reconhece o número e o nome da apresentação na lista local",async()=>{
      const peloNumero=sessao("5511999990003");
      const vozes=await peloNumero.atender("Tem Produto Variante?","Produto Variante");
      const segunda=/^2\. (.+?), por R\$ /mu.exec(vozes[0])?.[1];
      assert.ok(segunda);
      await peloNumero.atender("Sim");
      const escolha=await peloNumero.atender("2");
      assert.ok(escolha[0].includes(segunda));
      assert.match(escolha[1],/Quantas embalagens/);
      await peloNumero.atender("2");
      assert.equal((await peloNumero.pedidos())[0].itens[0].quantidade,2);

      const peloNome=sessao("5511999990004");
      await peloNome.atender("Tem Produto Variante?","Produto Variante");
      await peloNome.atender("Não quero 2 Produto Variante de 50");
      assert.equal((await peloNome.pedidos()).length,0);
      await peloNome.atender("Tem Produto Variante?","Produto Variante");
      assert.match((await peloNome.atender("Produto Variante de 50"))[0],/50 mg\/mL/);
    });
    await t.test("cliente pode pedir algo mais após a oferta",async()=>{
      const {atender,pedidos}=sessao("5511999990005");
      await atender("Tem Dipirona?","Dipirona");
      assert.deepEqual(await atender("Gostaria de algo mais."),["Qual produto você deseja acrescentar ao pedido?"]);
      assert.deepEqual(await pedidos(),[]);
    });
  } finally { await cliente.close(); }
});
