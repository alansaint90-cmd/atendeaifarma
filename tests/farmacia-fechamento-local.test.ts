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
import { confirmarFechamento } from "../src/lib/farmacia/fechamento-local";
import { mensagemLembreteOferta } from "../src/lib/farmacia/lembrete-oferta";
import { perguntaDestinatario, perguntaEndereco, registrarEtapaPedido } from "../src/lib/farmacia/pagamento";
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
    for (const [nome, concentracao, apresentacao = "caixa com 10 unidades"] of [
      ["Dipirona", ""],
      ["Soro fisiológico", ""],
      ["Produto Variante", "50 mg/mL"],
      ["Produto Variante", "500 mg"],
      ["Produto Dose Teste", "500 mg", "caixa com 50 unidades"],
      ["Produto Dose Teste Gotas", "50 mg/mL"],
      ["Produto Dose Teste Sódico", "500 mg"],
      ["Produto Extra Teste", ""],
      ["Produto Pagamento Teste", ""],
    ]) {
      await salvarProduto(banco,autor,{id:null,atualizadoEm:null,produto:{nome,sku:randomUUID(),apresentacao,
        preco:"8.90",receita:false,ativo:true,principio:"",generico:"",fabricante:"",categoria:"Medicamentos",
        concentracao,embalagem:1,ean:null,promocional:null,minimo:0,controle:"",medicamento:true,observacoes:"",aliases:""},
        estoqueInicial:{codigo:"LOTE-TESTE",validade:"2099-12-31",quantidade:5,chave:randomUUID()}});
    }

    const sessao=(numero:string,consultasNoFluxo=false)=>{
      const historico:Turn[]=[];
      async function atender(texto:string,consulta?:string,repetirGeracao=false) {
        const evento={instance:instancia,event:"messages.upsert" as const,data:{key:{id:randomUUID(),fromMe:false,remoteJid:`${numero}@s.whatsapp.net`},
          messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:texto}}};
        await receberOperacao(banco,evento);
        const mensagem=incomingMessage(evento,instancia);
        assert.ok(mensagem);
        const gerar=geradorFarmacia(banco,instancia,mensagem,async()=>{
          if(!texto.startsWith("Não quero "))assert.fail("A seleção local deve resolver a fala sem chamar o modelo.");
          return Response.json({status:"completed",output:[{type:"function_call",name:"atender_farmacia",
            arguments:JSON.stringify({acao:"esclarecer",termo:"",pedidoId:"",campo:"produto",itens:[]})}]});
        });
        const solicitada:RespostaGerada=consulta?await consultaEstoqueFarmacia(banco,instancia,mensagem)(consulta):await gerar(config,historico,texto);
        const resposta=consultasNoFluxo&&typeof solicitada!=="string"&&"consultarEstoque" in solicitada
          ?await consultaEstoqueFarmacia(banco,instancia,mensagem)(solicitada.consultarEstoque,solicitada.continuidade,solicitada.termosAdicionais,solicitada.detalhes):solicitada;
        if(repetirGeracao)assert.deepEqual(await gerar(config,historico,texto),resposta);
        if(typeof resposta!=="string")assert.ok("mensagens" in resposta,"A quantidade deve seguir para o pedido sem consultar estoque de novo.");
        const partes=typeof resposta==="string"?[resposta]:resposta.mensagens;
        const cotacao=typeof resposta!=="string"&&"cotacao" in resposta&&resposta.cotacao;
        historico.push({role:"user",content:texto},{role:"assistant",content:partes.join("\n\n"),...(cotacao&&{cotacao:true})});
        return partes;
      }
      const lembrar=()=>historico.push({role:"assistant",content:mensagemLembreteOferta});
      return {atender,lembrar,pedidos:async()=>(await listarPedidos(banco,autor,{termo:numero})).pedidos};
    };

    await t.test("'1 só' mostra a quantidade e espera confirmação antes de pedir o endereço",async()=>{
      const {atender,pedidos}=sessao("5511999990001");
      const oferta=await atender("Tem Dipirona?","Dipirona");
      assert.equal(oferta.length,1);
      const horario = ["Horário de atendimento da Farmácia WE\n• Segunda a sábado: das 7h às 22h.\n• Domingos e feriados: das 8h às 20h."];
      assert.deepEqual(await atender("Oi, qual o horário de funcionamento?"), horario);
      assert.deepEqual(await atender("Vocês abrem no feriado?"), horario);
      assert.match((await atender("É só isso mesmo.")).at(-1)??"",/Quantas embalagens/);
      assert.deepEqual(await pedidos(),[]);
      const resumo = await atender("1 só");
      assert.match(resumo[0], /Pedido registrado:\n1 × Dipirona.*\nTotal: R\$ 8,90/s);
      assert.equal(resumo[1],confirmarFechamento);
      assert.deepEqual(await atender("Pix"),resumo);
      const [antesDeConfirmar]=await pedidos();
      assert.equal(antesDeConfirmar.status,"aguardando_confirmacao");
      await assert.rejects(registrarEtapaPedido(banco,{id:antesDeConfirmar.id,conversaId:antesDeConfirmar.conversaId,
        chave:randomUUID(),etapa:"finalizar",versaoConfirmada:new Date(Date.parse(antesDeConfirmar.atualizadoEm)-1).toISOString()}),/itens do pedido mudaram/);
      assert.deepEqual(await atender("Pode concluir",undefined,true),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
      const [pedido]=await pedidos();
      assert.equal(pedido.status,"aguardando_pagamento");
      assert.deepEqual(pedido.itens.map(item=>item.quantidade),[1]);
      assert.equal(pedido.eventos.filter(evento=>evento.tipo==="finalizar").length,1);
      assert.equal(pedido.eventos.filter(evento=>evento.tipo==="reservar").length,1);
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
      const resumo=await atender("Pode fechar");
      assert.equal(resumo[1],confirmarFechamento);
      assert.match(resumo[0],/1 × Dipirona/);
      assert.match(resumo[0],/1 × Soro fisiológico/);
      assert.deepEqual(await atender("Sim"),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
    });
    await t.test("reconhece o número e o nome da apresentação na lista local",async()=>{
      const peloNumero=sessao("5511999990003");
      const vozes=await peloNumero.atender("Tem Produto Variante?","Produto Variante");
      assert.equal(vozes.length,3);
      const segunda=/^2\. (.+?), por R\$ /mu.exec(vozes[1])?.[1];
      assert.ok(segunda);
      peloNumero.lembrar();
      const escolha=await peloNumero.atender("2");
      assert.ok(escolha[0].includes(segunda));
      assert.match(escolha[1],/Quantas embalagens/);
      await peloNumero.atender("2");
      assert.equal((await peloNumero.pedidos())[0].itens[0].quantidade,2);
      const resumo=await peloNumero.atender("Pode concluir");
      assert.equal(resumo[1],confirmarFechamento);
      assert.equal(resumo.length,2);

      const peloNome=sessao("5511999990004");
      await peloNome.atender("Tem Produto Variante?","Produto Variante");
      assert.match((await peloNome.atender("Não quero 2 Produto Variante de 50"))[0],/Qual medicamento ou produto/);
      assert.equal((await peloNome.pedidos()).length,0);
      await peloNome.atender("Tem Produto Variante?","Produto Variante");
      assert.match((await peloNome.atender("Produto Variante de 50"))[0],/50 mg\/mL/);
    });
    await t.test("restringe o menu local à dose pedida e conserva a numeração até a compra",async()=>{
      const {atender,pedidos}=sessao("5511999990013");
      const oferta=await atender("Tem Produto Dose Teste?","Produto Dose Teste");
      assert.match(oferta[1],/^2\. Produto Dose Teste Gotas — 50 mg\/mL/mu);
      const menu=(await atender("Produto Dose Teste de 500")).join("\n");
      assert.match(menu,/^1\. Produto Dose Teste — 500 mg/mu);
      assert.match(menu,/^3\. Produto Dose Teste Sódico — 500 mg/mu);
      assert.doesNotMatch(menu,/^2\.|50 mg\/mL/mu);
      assert.equal((await atender("Produto Dose Teste de 500 miligramas")).join("\n"),menu);
      assert.equal((await atender("2")).join("\n"),menu);
      assert.deepEqual(await pedidos(),[]);

      const escolha=await atender("3");
      assert.match(escolha[0],/Produto Dose Teste Sódico — 500 mg/u);
      assert.match(escolha[1],/Quantas embalagens/u);
      await atender("2");
      const [pedido]=await pedidos();
      assert.deepEqual(pedido.itens.map(({ descricao, quantidade })=>({descricao,quantidade})),[
        {descricao:"Produto Dose Teste Sódico 500 mg — caixa com 10 unidades, 1 por embalagem",quantidade:2},
      ]);
    });
    await t.test("consulta direta entende a concentração informal e mantém a unidade explícita",async()=>{
      const informada = sessao("5511999990014", true);
      const apenas50 = await informada.atender("Tem Produto Dose Teste de 50?");
      assert.match(apenas50.join("\n"), /Produto Dose Teste Gotas.*50 mg\/mL/u);
      assert.doesNotMatch(apenas50.join("\n"), /500 mg/u);

      const porExtenso = sessao("5511999990015", true);
      const somente500 = await porExtenso.atender("Tem Produto Dose Teste de 500 miligramas?");
      assert.match(somente500.join("\n"), /Produto Dose Teste Sódico.*500 mg/u);
      assert.doesNotMatch(somente500.join("\n"), /50 mg\/mL/u);
    });
    await t.test("cliente pode pedir algo mais após a oferta",async()=>{
      const {atender,pedidos}=sessao("5511999990005");
      await atender("Tem Dipirona?","Dipirona");
      assert.deepEqual(await atender("Gostaria de algo mais."),["Qual produto você deseja acrescentar ao pedido?"]);
      assert.deepEqual(await pedidos(),[]);
    });
    await t.test("pedido explícito da chave Pix envia três balões e preserva o pedido", async () => {
      const chaveAnterior = process.env.FARMACIA_PIX_CHAVE;
      const recebedorAnterior = process.env.FARMACIA_PIX_RECEBEDOR;
      const { atender, pedidos } = sessao("5511999990012", true);
      const dadosPix = ["12.345.678/0001-95", "CNPJ", "Farmácia Teste"];

      try {
        process.env.FARMACIA_PIX_CHAVE = dadosPix[0];
        process.env.FARMACIA_PIX_RECEBEDOR = dadosPix[2];
        assert.deepEqual(await atender("Qual é a chave Pix?"), dadosPix);
        assert.deepEqual(await pedidos(), []);

        await atender("Quero 1 Produto Pagamento Teste");
        assert.equal((await atender("Pode concluir")).at(-1), confirmarFechamento);
        const [aguardandoConfirmacao] = await pedidos();
        assert.equal(aguardandoConfirmacao.status, "aguardando_confirmacao");
        process.env.FARMACIA_PIX_CHAVE = "12345678000195";
        assert.deepEqual(await atender("Vocês podem mandar a chave do Pix?"), dadosPix);
        assert.deepEqual(await pedidos(), [aguardandoConfirmacao]);

        assert.deepEqual(await atender("Confirmo"), ["Pedido registrado, aguardando pagamento.", perguntaEndereco]);
        assert.deepEqual(await atender("Das Flores\n10\nCentro"), ["Endereço registrado.", perguntaDestinatario]);
        assert.deepEqual(await atender("Cliente Teste"), ["Nome de quem vai receber registrado.", perguntaPagamento]);
        const pagamento = await atender("Pix");
        assert.equal(pagamento.length, 3);
        assert.equal(pagamento[0], "12345678000195");
        assert.match(pagamento[1], /Valor do pedido: R\$ 8,90/);
        assert.match(pagamento[2], /envie o comprovante/);
        const [aguardandoPagamento] = await pedidos();
        assert.deepEqual(aguardandoPagamento.pagamento, { forma: "pix", estado: "pendente" });

        assert.deepEqual(await atender("Kd a chave Pix?"), dadosPix);
        assert.deepEqual(await pedidos(), [aguardandoPagamento]);
      } finally {
        if (chaveAnterior === undefined) delete process.env.FARMACIA_PIX_CHAVE;
        else process.env.FARMACIA_PIX_CHAVE = chaveAnterior;
        if (recebedorAnterior === undefined) delete process.env.FARMACIA_PIX_RECEBEDOR;
        else process.env.FARMACIA_PIX_RECEBEDOR = recebedorAnterior;
      }
    });
    await t.test("dois nomes na mesma fala ficam disponíveis no mesmo pedido e também não soma unidades",async()=>{
      const {atender,pedidos}=sessao("5511999990010",true);
      const oferta=await atender("Quero Dipirona e quero Soro fisiológico também.");
      assert.equal(oferta.length,1);
      assert.match(oferta[0],/1\. Dipirona/);
      assert.match(oferta[0],/2\. Soro fisiológico/);
      assert.doesNotMatch(oferta[0],/infelizmente|soro fisiologico tambem/iu);
      assert.deepEqual(await pedidos(),[]);

      await atender("Dipirona também");
      assert.match((await atender("1 só")).join("\n"),/Você também consultou:\n- Soro fisiológico/);
      const [pedido]=await pedidos();
      assert.equal(pedido.itens.length,1);

      const segundo=await atender("Quero Soro fisiológico também");
      assert.match(segundo.join("\n"),/Soro fisiológico.*Quantas embalagens/s);
      await atender("1");
      await atender("Quero 1 soro fisiológico também.");
      const [comOsDois]=await pedidos();
      assert.equal(comOsDois.id,pedido.id);
      assert.deepEqual(comOsDois.itens.map(item=>item.quantidade),[1,1]);
    });
    await t.test("lembra só ofertas consultadas separadamente e permite incluir pelo nome",async()=>{
      const {atender,pedidos}=sessao("5511999990006");
      await atender("Tem soro fisiológico?","Soro fisiológico");
      await atender("Tem dipirona?","Dipirona");
      await atender("É só isso mesmo.");
      const resumo=await atender("1 só");
      assert.match(resumo[0],/1 × Dipirona/);
      assert.doesNotMatch(resumo[0],/Soro fisiológico/);
      assert.match(resumo[1],/Você também consultou:\n- Soro fisiológico/);
      assert.equal(resumo[2],confirmarFechamento);
      assert.match((await atender("Soro fisiológico")).at(-1)??"",/Quantas embalagens/);
      const atualizado=await atender("2 só");
      assert.match(atualizado[0],/2 × Soro fisiológico/);
      assert.equal(atualizado[1],confirmarFechamento);
      assert.equal((await pedidos())[0].status,"aguardando_confirmacao");
      assert.deepEqual(await atender("Sim"),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
    });
    await t.test("recusar o resumo impede finalizar até corrigir e confirmar novamente",async()=>{
      const {atender,pedidos}=sessao("5511999990007");
      await atender("Tem Dipirona?","Dipirona");
      await atender("Sim");
      await atender("1 só");
      assert.match((await atender("Não"))[0],/Qual produto e quantidade/);
      assert.match((await atender("Pode concluir"))[0],/Qual produto e quantidade/);
      assert.equal((await pedidos())[0].status,"aguardando_confirmacao");
      await atender("2 dipirona");
      const resumo=await atender("Pode concluir");
      assert.match(resumo[0],/2 × Dipirona/);
      assert.equal(resumo[1],confirmarFechamento);
      assert.deepEqual(await atender("Confirmo"),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
    });
    await t.test("mantém apenas as apresentações escolhidas e retoma o mesmo pedido",async()=>{
      const {atender,pedidos}=sessao("5511999990011",true);
      await atender("Produto Variante, vocês têm?");
      assert.match((await atender("Quero 2 Produto Variante de 50")).join("\n"),/2 × Produto Variante 50 mg\/mL/);
      assert.match((await atender("Quero 1 Produto Variante 500 mg")).join("\n"),/1 × Produto Variante 500 mg/);
      assert.match((await atender("Quero 2 soro fisiológico")).join("\n"),/2 × Soro fisiológico/);
      assert.match((await atender("Quero 1 Produto Extra Teste")).join("\n"),/1 × Produto Extra Teste/);
      const [anotado]=await pedidos();
      assert.equal(anotado.itens.length,4);
      const escolha=await atender("Só quero o soro fisiológico e o Produto Variante");
      assert.match(escolha.join("\n"),/Qual apresentação.*manter/);
      assert.equal((await pedidos())[0].itens.length,4);
      const editado=await atender("A de 500 mg");
      assert.match(editado[0],/1 × Produto Variante 500 mg/);
      assert.match(editado[0],/2 × Soro fisiológico/);
      assert.doesNotMatch(editado[0],/Produto Extra Teste|50 mg\/mL/);
      assert.equal(editado[1],confirmarFechamento);
      const [atual]=await pedidos();
      assert.equal(atual.id,anotado.id);
      assert.equal(atual.itens.length,2);
      assert.deepEqual(await atender("Quero finalizar a compra"),["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
    });
  } finally { await cliente.close(); }
});
