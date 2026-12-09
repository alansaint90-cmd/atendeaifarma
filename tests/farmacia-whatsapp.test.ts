import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "../src/lib/db/migrate";
import { systemUserId } from "../src/lib/db/bootstrap";
import { receiveEvolutionEvent } from "../src/lib/evolution/webhook";
import { receberOperacao } from "../src/lib/operacao/receber";
import { incomingMessage } from "../src/lib/agent/message";
import { configurarAgenteFarmacia as configurarAgente } from "../src/lib/farmacia/configuracao-agente";
import { processMessage, type DeliveryState } from "../src/lib/agent/processor";
import { sendReply, type Turn } from "../src/lib/agent/providers";
import { salvarChatbotServidor, chatbotDaInstancia } from "../src/lib/chatbots/server-repository";
import { criarChatbotFarmacia, promptAtendimentoFarmacia } from "../src/lib/farmacia/prompt";
import { consultaEstoqueFarmacia, geradorFarmacia, responderComprovanteFarmacia } from "../src/lib/farmacia/agente";
import { consultarOperacao } from "../src/lib/operacao/consultas";
import { registrarEnvioIa } from "../src/lib/operacao/atribuir-ia";
import { consultarEstoqueTekFarma } from "../src/lib/farmacia/tekfarma/catalogo";
import { listarPedidos } from "../src/lib/farmacia/consultas";
import { executarPedido } from "../src/lib/farmacia/pedidos";
import { salvarProduto, entradaEstoque, consultarProdutos } from "../src/lib/farmacia/catalogo";
import { alterarPausaIa, assumirConversa, estadoPausaIa } from "../src/lib/farmacia/atendimento";
import { lerCompraAssistida } from "../src/lib/farmacia/compra-assistida/repositorio";
import { listarSolicitacoesCompra } from "../src/lib/farmacia/compra-assistida/pedidos";
import { transferirAtendimento } from "../src/lib/operacao/transferir";
import type { ProdutoEntrada } from "../src/lib/farmacia/validacao";
import { perguntaEndereco } from "../src/lib/farmacia/pagamento";
test("WhatsApp da farmácia integra mensagem, prompt salvo, consulta real e resposta sem chamadas externas",async t=>{
  const cliente=new PGlite();const banco=drizzle(cliente);
  const admin={userId:randomUUID(),papel:"admin" as const};
  const instancia="farmacia-integracao";
  let numero="5571999990001",proximaConversa=2;
  const settings={AI_ENABLED:"true",OPENAI_API_KEY:"sk-teste-integracao",OPENAI_MODEL:"modelo-de-teste",
    EVOLUTION_API_URL:"https://evolution.example.invalid",EVOLUTION_API_KEY:"teste",EVOLUTION_INSTANCE_NAME:instancia,
    EVOLUTION_WEBHOOK_SECRET:randomBytes(32).toString("hex"),REDIS_URL:"redis://localhost:6379"};
  const cadastro:ProdutoEntrada={nome:"Dipirona",principio:"Dipirona",generico:"",fabricante:"Laboratório",categoria:"Medicamentos",concentracao:"500 mg",apresentacao:"comprimidos",embalagem:10,ean:null,sku:"DIP-30-TESTE",preco:"8.90",promocional:null,minimo:3,receita:false,controle:"",ativo:true,medicamento:true,observacoes:"",aliases:""};
  const estados=new Map<string,DeliveryState>();const historico:Turn[]=[];
  const saidas:{numero:string;texto:string}[]=[];let transferencias=0;
  try {
    await applyMigrations(banco);
    await cliente.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Gerente','admin',true,$2)",[admin.userId,systemUserId]);
    await cliente.query("INSERT INTO atendeia_channels(name,instance_name,modified_by) VALUES ('Farmácia',$1,$2)",[instancia,admin.userId]);
    const bot=criarChatbotFarmacia(randomUUID(),instancia);
    await salvarChatbotServidor(banco,{id:null,versao:null,configuracao:bot,instancia,usuario:admin.userId});
    const registrado=await chatbotDaInstancia(banco,instancia);
    assert.equal(registrado?.context,promptAtendimentoFarmacia);
    const config=configurarAgente(settings,registrado).data!;
    assert.ok(config);
    const id=await salvarProduto(banco,admin,{id:null,atualizadoEm:null,produto:cadastro,
      estoqueInicial:{codigo:"LOTE-VALIDO",quantidade:25,validade:"2099-12-31",chave:randomUUID()}});
    async function atender(texto:string,acao:object,configuracao=config,anexo=false,
      consultarExterno:NonNullable<Parameters<typeof consultaEstoqueFarmacia>[3]>=async()=>"desativada") {
      const inicioSaidas=saidas.length;
      const evento={event:"messages.upsert" as const,instance:instancia,data:{key:{id:randomUUID(),fromMe:false,remoteJid:`${numero}@s.whatsapp.net`},messageTimestamp:Math.floor(Date.now()/1000),message:anexo?{imageMessage:{}}:{conversation:texto}}};
      let enfileirado=false;
      const resposta=await receiveEvolutionEvent(new Request("https://farmacia.example.invalid/api/webhooks/evolution",{
        method:"POST",headers:{"Content-Type":"application/json","x-webhook-secret":settings.EVOLUTION_WEBHOOK_SECRET},body:JSON.stringify(evento)}),
      settings,async()=>{enfileirado=true;return "queued";},evento=>receberOperacao(banco,evento));
      assert.equal(resposta.status,202);assert.equal(enfileirado,true);
      const mensagem=incomingMessage(evento,instancia,Date.now(),true)!;assert.ok(mensagem);
      const requisicao:typeof fetch=async(url,inicio)=>{
        if(String(url)==="https://api.openai.com/v1/responses") {
          const corpo=JSON.parse(String(inicio?.body));
          assert.ok(corpo.instructions.includes(promptAtendimentoFarmacia));
          assert.match(corpo.instructions,/CONTRATO OBRIGATÓRIO/);
          assert.equal(corpo.parallel_tool_calls,false);
          assert.equal(corpo.store,false);
          assert.deepEqual(corpo.tool_choice,{type:"function",name:"atender_farmacia"});
          assert.equal(corpo.tools[0].strict,true);
          if("falhaProvedor" in acao)return Response.json({}, {status:503});
          return Response.json({status:"completed",output:[{type:"function_call",name:"atender_farmacia",arguments:JSON.stringify({termo:"",pedidoId:"",campo:"",itens:[],...acao})}]});
        }
        assert.equal(String(url),`${settings.EVOLUTION_API_URL}/message/sendText/${instancia}`);
        const corpo=JSON.parse(String(inicio?.body));saidas.push({numero:corpo.number,texto:corpo.text});
        return Response.json({key:{id:randomUUID()}});
      };
      let agora=Date.now(),adicional=false;
      const gerar=geradorFarmacia(banco,instancia,mensagem,requisicao);
      const porta={agora:()=>agora,consultarEstoque:consultaEstoqueFarmacia(banco,instancia,mensagem,consultarExterno),read:async()=>estados.get(mensagem.identity)??null,write:async(estado:DeliveryState)=>{estados.set(mensagem.identity,estado);},
        history:async()=>historico,enabled:async()=>!(await estadoPausaIa(banco,instancia,numero))?.bloqueada,
        receberMidia:()=>responderComprovanteFarmacia(banco,instancia,mensagem),
        generate:async(...args:Parameters<typeof gerar>)=>{const r=await gerar(...args);adicional=typeof r!=="string"&&"consultarEstoque" in r&&!!r.continuidade;return r;},
        send:(_config:typeof config,destino:string,texto:string)=>sendReply(config,destino,texto,requisicao),
        registrarParte:async(id:string,texto?:string,encaminharEntrega?:true)=>{
          if(encaminharEntrega&&texto)await registrarEnvioIa(banco,instancia,id,{numero,texto,encaminharEntrega,
            origem:{identidade:mensagem.identity,instante:mensagem.timestamp}});
        },
        transferir:async(destino:string,motivo?:Parameters<typeof transferirAtendimento>[4])=>{transferencias++;if(motivo==="fora_escopo")return transferirAtendimento(banco,instancia,numero,destino,motivo,{identidade:mensagem.identity,instante:mensagem.timestamp});},
        complete:async(estado:DeliveryState,turnos:Turn[])=>{estados.set(mensagem.identity,estado);historico.push(...turnos);}};
      let resultado=await processMessage(mensagem,configuracao,porta);
      if(resultado==="aguardando_estoque"){agora+=15000;resultado=await processMessage(mensagem,configuracao,porta);}
      const consulta=!!estados.get(mensagem.identity)?.estoque;
      const quantidade=saidas.length;
      await processMessage(mensagem,configuracao,porta);
      assert.equal(saidas.length,quantidade,"Reentrega não pode repetir a resposta.");
      const todas=saidas.slice(inicioSaidas).map(s=>s.texto);
      const prefixo=adicional?["Consultando…"]:["Um momento, vou consultar o estoque.","Consultando…"];
      if(consulta)assert.deepEqual(todas.slice(0,prefixo.length),prefixo);
      const mensagens=consulta?todas.slice(prefixo.length):todas;
      return {resultado,texto:mensagens.join("\n\n"),mensagens,todas};
    }
    async function emConversaSeparada(executar:()=>Promise<void>) {
      const anterior=numero,turnos=historico.splice(0),antes=transferencias;
      numero=`550099999${String(proximaConversa++).padStart(4,"0")}`;
      try { await executar(); }
      finally { numero=anterior;historico.splice(0,historico.length,...turnos);transferencias=antes; }
    }
    async function conversaEmTeste() {
      const conversa=(await consultarOperacao(banco)).conversas.find(c=>c.telefone===`+${numero}`);
      assert.ok(conversa);
      return conversa;
    }
    await t.test("responde apresentação e preço em um balão e CTA em outro sem baixar estoque",async()=>{
      const r=await atender("Tem dipirona 500 mg?",{acao:"buscar",termo:"Dipirona 500"},config,false,
        async()=>assert.fail("Uma oferta no catálogo local dispensa a consulta ao TekFarma."));
      assert.equal(r.resultado,"enviada");assert.equal(saidas.at(-1)?.numero,numero);
      assert.match(r.mensagens[0],/Temos sim.*Dipirona.*R\$ 8,90/s);assert.doesNotMatch(r.texto,/25 embalagens disponíveis/);
      assert.equal(r.mensagens.length,2);assert.equal(r.mensagens[1],"É só isso mesmo ou gostaria de algo mais?");
      assert.equal((await consultarProdutos(banco,admin,{termo:"Dipirona"})).produtos[0].fisico,25);
    });
    await t.test("saldo somente no TekFarma permite fechar com 1 só sem repetir a consulta",()=>emConversaSeparada(async()=>{
      const transferenciasAntes=transferencias;
      const r=await atender("Tem produto externo?",{acao:"buscar",termo:"Produto externo"},config,false,async termo=>{
        assert.equal(termo,"Produto externo");
        return {produtos:["PRODUTO EXTERNO 750MG CX 20CP"]};
      });
      assert.equal(r.resultado,"enviada");
      assert.equal(r.mensagens.length,2);
      assert.match(r.mensagens[0],/Produto externo.*750 mg.*disponível/iu);
      assert.equal(r.mensagens[1],"É só isso mesmo ou gostaria de algo mais?");
      assert.doesNotMatch(r.texto,/indica saldo|R\$|pedido registrado/i);
      assert.equal(transferencias,transferenciasAntes);
      assert.notEqual((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      assert.equal((await consultarProdutos(banco,admin,{termo:"Produto externo"})).total,0);
      assert.equal((await listarPedidos(banco,admin,{})).pedidos.length,0);
      assert.match((await atender("Sim",{falhaProvedor:true})).texto,/Quantas embalagens/);
      const fechar=await atender("1 só",{falhaProvedor:true},config,false,async()=>assert.fail("A quantidade não solicita consulta ao TekFarma."));
      assert.deepEqual(fechar.todas,["Um momento.",perguntaEndereco]);
    }));
    await t.test("consulta pelo nome dito pelo cliente, preservando apresentações e códigos",()=>emConversaSeparada(async()=>{
      const antes=transferencias;
      const perguntas = [
        ["Vocês têm diazepam?","buscar","diazepam"], ["Oi, bom dia! Vocês têm diazepam?","criar_pedido","diazepam"],
        ["Boa tarde! Tem diazepam?","saudacao","diazepam"], ["Eu quero, vocês têm diazepam?","criar_pedido","diazepam"],
        ["Tem diazepam?","criar_pedido","diazepam"], ["Vocês têm AAS em estoque?","buscar","AAS"],
        ["Vocês têm o diazepam disponível?","buscar","diazepam"], ["Vocês têm diazepam no estoque hoje?","buscar","diazepam"],
        ["Tem paracetamol?","buscar","paracetamol"], ["e acalentos?","buscar","acalentos"],
        ["Tem SKU ABC?","buscar","ABC"], ["Tem PLU 00123?","buscar","00123"],
        ["Tem Diazepam 10 mg, caixa com 20 comprimidos?","buscar","Diazepam 10 mg, caixa com 20 comprimidos"],
        ["Tem o produto com código de barras 0123456700012?","buscar","0123456700012"],
      ];
      const ambienteTekFarma={TEKFARMA_ATIVO:"true",TEKFARMA_HOST:"tekfarma.example.invalid",TEKFARMA_BANCO:"catalogo_teste",
        TEKFARMA_USUARIO:"leitor_teste",TEKFARMA_SENHA:randomBytes(16).toString("hex"),
        TEKFARMA_COLUNA_DESCRICAO:"descricao",TEKFARMA_COLUNA_SALDO:"saldo"};
      for (const [pergunta,acao,termoEsperado] of perguntas) {
        const aproximada=termoEsperado==="acalentos",nominal=["diazepam","paracetamol","acalentos"].includes(termoEsperado);
        const consultasFirebird:string[][]=[];
        const r=await atender(pergunta,aproximada?{falhaProvedor:true}:{acao,termo:pergunta},config,false,async (termo,opcoes)=>{
          assert.equal(termo,termoEsperado);
          assert.equal(opcoes?.somenteExata,/SKU|PLU|código de barras/iu.test(pergunta));
          if(!nominal)return {produtos:["PRODUTO EXTERNO 500MG"]};
          return consultarEstoqueTekFarma(termo,{ambiente:ambienteTekFarma,consultar:async (_conexao,sql,parametros)=>{
            consultasFirebird.push([...parametros]);
            if(aproximada)return sql.includes("CONTAINING")?[
              {DESCRICAO:"ACALENTUS - MELATONINA GOTAS 20 ML -MARACUJA",SALDO:1},
              {DESCRICAO:"ACALENTUS - MELATONINA ORODISPERSIVEL C/120 CAPS",SALDO:1}]:[];
            if(!sql.includes("STARTING WITH")||(termo==="paracetamol"&&!sql.includes("LEADING '-' FROM")))return [];
            if(termo==="paracetamol")return [{DESCRICAO:"- PARACETAMOL 500MG 20 CPS / OUT PARACETAMOL / ( ND )",SALDO:5},{DESCRICAO:"- PARACETAMOL 750MG 20 CPS REV",SALDO:3}];
            return [{DESCRICAO:"DIAZEPAM 5MG CX 20CP",SALDO:2},{DESCRICAO:"DIAZEPAM 10MG CX 20CP",SALDO:3},
              {DESCRICAO:"DIAZEPAM 20MG CX 20CP",SALDO:0},{DESCRICAO:"DIAZEPAM 5MG COM OUTRO",SALDO:1},{DESCRICAO:"OUTRO PRODUTO 5MG",SALDO:2}];
          }});
        });
        assert.equal(r.resultado,"enviada");assert.equal(r.mensagens.length,2,pergunta);
        assert.equal(r.mensagens[1],"É só isso mesmo ou gostaria de algo mais?");
        if(aproximada) {
          assert.deepEqual(r.todas,["Consultando…",...r.mensagens]);
          assert.match(r.mensagens[0],/Acalentus[^\n]*gotas 20 mL/iu);
          assert.match(r.mensagens[0],/Acalentus[^\n]*orodispers[ií]vel[^\n]*120/iu);
        } else if(nominal) {
          assert.deepEqual(consultasFirebird,[[termoEsperado],[termoEsperado.toUpperCase(),termoEsperado.toUpperCase()]]);
          assert.match(r.mensagens[0],termoEsperado==="paracetamol"?/1\. Paracetamol 500 mg.*2\. Paracetamol 750 mg/isu:/1\. Diazepam 5 mg.*2\. Diazepam 10 mg/isu);
          assert.doesNotMatch(r.mensagens[0],/20 mg|outro|\/\s*OUT|Infelizmente/iu);
        } else assert.match(r.mensagens[0],/Produto externo.*500 mg/iu);
        assert.doesNotMatch(r.texto,/indica saldo|0123456700012|00123|SKU ABC|R\$/i);
      }
      assert.equal(transferencias,antes);
      assert.equal((await listarPedidos(banco,admin,{})).pedidos.length,0);
      const retirada=await atender("e retirada?",{acao:"fora_escopo"},config,false,async()=>assert.fail("Retirada não consulta o catálogo."));
      assert.deepEqual(retirada.todas,["Aguarde um momento, estou transferindo o seu atendimento."]);
      assert.equal(transferencias,antes+1);
    }));
    await t.test("TekFarma sem confirmação encaminha sem convidar para o pedido",()=>emConversaSeparada(async()=>{
      const antes=transferencias;
      const r=await atender("Tem produto não confirmado?",{acao:"buscar",termo:"Produto não confirmado"},config,false,async()=>"sem_confirmacao");
      assert.equal(r.resultado,"enviada");
      assert.deepEqual(r.mensagens,[]);
      assert.equal(transferencias,antes+1);
    }));
    await t.test("continua a compra do TekFarma, junta os itens e pausa só após registrar entrega e pagamento",()=>emConversaSeparada(async()=>{
      const antes=transferencias,semModelo={falhaProvedor:true};
      const externo:Parameters<typeof atender>[4]=async termo=>{
        if(termo.toLowerCase()==="neosoro")return {produtos:["NEOSORO 0,5MG/ML GTS NAS 30ML"]};
        if(termo.toLowerCase()==="soro")return {produtos:["SORO 0,9% 100ML", "SORO 0,9% 250ML"]};
        assert.fail(`Consulta inesperada: ${termo}`);
      };
      const responder=(texto:string)=>atender(texto,semModelo,config,false,externo);
      assert.match((await atender("Oi, bom dia",{acao:"saudacao"})).texto,/Farmácia WE/);
      const pergunta=await atender("Vocês têm Neosoro?",{acao:"buscar",termo:"Neosoro"},config,false,externo);
      assert.deepEqual(pergunta.todas.slice(0,2),["Um momento, vou consultar o estoque.","Consultando…"]);
      assert.equal(pergunta.mensagens[1],"É só isso mesmo ou gostaria de algo mais?");
      assert.match((await responder("Vou querer Neosoro e vou querer outra coisa")).texto,/Quantas embalagens/);
      assert.match((await responder("1 só")).texto,/Item anotado: 1 × Neosoro.*Qual produto/s);
      const consulta=await responder("E tem soro?");
      assert.deepEqual(consulta.todas.slice(0,1),["Consultando…"]);
      assert.match(consulta.mensagens[0],/1\. Soro.*2\. Soro/s);
      assert.match((await responder("2")).texto,/Quantas embalagens/);
      assert.match((await responder("Duas embalagens")).texto,/Item anotado: 2 × Soro.*250/is);
      const fechamento=await responder("Pronto, quero fechar o pedido");
      assert.match(fechamento.texto,/1 × Neosoro.*2 × Soro.*endereço/s);
      assert.match((await responder("Rua Exemplo, 100, Centro")).texto,/nome de quem vai receber/i);
      assert.match((await responder("Heloísa de Teste")).texto,/forma de pagamento/);
      assert.notEqual((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      const pagamento=await responder("Pix");
      assert.match(pagamento.texto,/Preferência de pagamento: Pix.*equipe/);
      assert.doesNotMatch(pagamento.texto,/chave Pix|R\$|aguardando pagamento/i);
      const conversa=await conversaEmTeste();
      assert.equal(conversa.aguardaHumano,true);
      const compra=await lerCompraAssistida(banco,conversa.id);
      assert.equal(compra?.fase,"encaminhada");
      assert.deepEqual(compra?.itens.map(i=>i.quantidade),[1,2]);
      assert.equal(compra?.endereco,"Rua Exemplo, 100, Centro");
      assert.equal(compra?.destinatario,"Heloísa de Teste");
      assert.equal(compra?.pagamento,"pix");
      const [solicitacao]=(await listarSolicitacoesCompra(banco,admin,{termo:numero})).solicitacoes;
      assert.equal(solicitacao.status,"a_concluir");
      assert.equal((await listarPedidos(banco,admin,{termo:numero})).total,0);
      assert.equal((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      assert.equal((await responder("Ok")).resultado,"pausada");
      assert.equal(transferencias,antes);
    }));
    await t.test("consulta novamente o preço e o saldo após alteração do cadastro",async()=>{
      const produto=(await consultarProdutos(banco,admin,{termo:"Dipirona"})).produtos[0];
      await salvarProduto(banco,admin,{id,atualizadoEm:produto.atualizadoEm,produto:{...cadastro,preco:"9.50"}});
      await entradaEstoque(banco,admin,{produtoId:id,codigo:"REPOSICAO",quantidade:3,validade:"2099-12-31",bloqueado:false,chave:randomUUID()});
      const r=await atender("E agora, quanto custa?",{acao:"buscar",termo:"Dipirona 500"});
      assert.match(r.texto,/R\$ 9,50/);assert.doesNotMatch(r.texto,/28 embalagens disponíveis|R\$ 8,90/);
      assert.equal((await consultarProdutos(banco,admin,{termo:"Dipirona"})).produtos[0].disponivel,28);
    });
    await t.test("estoque local informa a falta pelo nome quando o produto está esgotado, vencido, bloqueado ou ausente",async()=>{
      const anteriores=historico.splice(0);
      try {
      for(const nome of ["Esgotado","Vencido","Bloqueado"]) {
        const produtoId=await salvarProduto(banco,admin,{id:null,atualizadoEm:null,produto:{...cadastro,nome,sku:randomUUID()},
          estoqueInicial:nome==="Vencido"?{codigo:"LOTE-VENCIDO",quantidade:4,validade:"2020-01-01",chave:randomUUID()}:null});
        if(nome==="Bloqueado")await entradaEstoque(banco,admin,{produtoId,codigo:"QUARENTENA",quantidade:4,validade:"2099-12-31",bloqueado:true,chave:randomUUID()});
        const antes=transferencias;const r=await atender(`Tem ${nome}?`,{acao:"buscar",termo:nome});
        assert.deepEqual(r.mensagens,[`Infelizmente não temos ${nome}.`,"Gostaria de consultar outra opção?"]);assert.equal(transferencias,antes);
      }
      const r=await atender("Tem produto inexistente?",{acao:"buscar",termo:"Produto inexistente"});
      assert.deepEqual(r.mensagens,["Infelizmente não temos Produto inexistente.","Gostaria de consultar outra opção?"]);
      } finally {historico.splice(0,historico.length,...anteriores);}
    });
    await t.test("busca ampla só oferece o produto disponível e não troca apresentação específica",async()=>{
      assert.equal((await consultarProdutos(banco,admin,{termo:"DIP-30-TESTE"})).produtos[0].id,id);
      await salvarProduto(banco,admin,{id:null,atualizadoEm:null,produto:{...cadastro,apresentacao:"caixa com 30 comprimidos",preco:"5.00",sku:randomUUID()}});
      const r=await atender("Tem dipirona?",{acao:"buscar",termo:"Dipirona"});
      assert.match(r.mensagens[0],/R\$ 9,50/);assert.doesNotMatch(r.texto,/5,00|30 comprimidos|não temos/i);
      const antes=transferencias;
      const exata=await atender("Quero acrescentar dipirona caixa com 30 comprimidos",{acao:"buscar",termo:"Dipirona 30 comprimidos"});
      assert.equal(exata.todas[0],"Consultando…");assert.equal(exata.todas.length,3);
      assert.match(exata.mensagens[0],/^Infelizmente não temos dipirona.*30 comprimidos\.$/i);
      assert.equal(exata.mensagens[1],"Gostaria de consultar outra opção?");
      assert.doesNotMatch(exata.texto,/500 mg|R\$|pedido/i);assert.equal(transferencias,antes);
      assert.equal((await cliente.query("SELECT id FROM atendeia_pedidos")).rows.length,0,"Oferta anterior não cria pedido nem assume quantidade.");
      assert.equal((await atender("Sim",{falhaProvedor:true})).texto,"Qual medicamento ou produto você gostaria de consultar?");
      const consultas=await cliente.query<{nome:string;apresentacao:string}>("SELECT p.nome,p.apresentacao FROM atendeia_produtos_consultas q JOIN atendeia_produtos p ON p.id=q.produto_id WHERE p.apresentacao='caixa com 30 comprimidos'");
      assert.equal(consultas.rows.length,0,"Opção indisponível não deve entrar no contexto de oferta.");
    });
    await t.test("encontra disponível mesmo depois de mais de 40 cadastros sem saldo",async()=>{
      for(let i=0;i<41;i++)await salvarProduto(banco,admin,{id:null,atualizadoEm:null,produto:{...cadastro,nome:`Busca extensa ${String(i).padStart(2,"0")}`,sku:randomUUID()}});
      await salvarProduto(banco,admin,{id:null,atualizadoEm:null,produto:{...cadastro,nome:"Busca extensa Z disponível",sku:randomUUID()},estoqueInicial:{codigo:"EXTENSA",quantidade:2,validade:"2099-12-31",chave:randomUUID()}});
      const r=await atender("Tem Busca extensa?",{acao:"buscar",termo:"Busca extensa"});
      assert.match(r.texto,/Temos sim.*Busca extensa Z disponível/s);assert.doesNotMatch(r.texto,/não temos|Busca extensa 00/i);
    });
    await t.test("faz apenas a pergunta necessária e recepciona como Débora",()=>emConversaSeparada(async()=>{
      const r=await atender("Quero outro produto",{acao:"esclarecer",campo:"concentracao"});
      assert.equal(r.texto,"Qual concentração você procura?");
      const saudacao=await atender("Oi",{acao:"saudacao"});
      assert.match(saudacao.texto,/Aqui é a Débora/);
      assert.match(saudacao.texto,/Farmácia WE/);assert.doesNotMatch(saudacao.texto,/qual.*seu nome/i);
    }));
    await t.test("primeira pergunta fora da farmácia recebe aviso, pausa e registra um único encaminhamento",()=>emConversaSeparada(async()=>{
      const r=await atender("Qual a previsão do tempo?",{acao:"fora_escopo"});
      assert.deepEqual(r.mensagens,["Olá! Aqui é a Débora, da Farmácia WE. Como posso ajudar?","Aguarde um momento, estou transferindo o seu atendimento."]);
      assert.equal((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      const pendente=await conversaEmTeste();
      assert.equal(pendente.aguardaHumano,true);
      assert.equal((await cliente.query("SELECT 1 FROM atendeia_audit_logs WHERE action='fora_escopo_pendente' AND entity_id=$1",[pendente.id])).rows.length,1);
      assert.deepEqual((await atender("Ok",{falhaProvedor:true})).mensagens,[]);
    }));
    await t.test("atendente humano pausa a resposta automática antes de consultar a IA",async()=>{
      const conversa=(await cliente.query<{id:string}>("SELECT id FROM atendeia_conversations WHERE remote_jid=$1",[`${numero}@s.whatsapp.net`])).rows[0].id;
      await assumirConversa(banco,admin,{id:conversa,assumir:true});
      const antes=saidas.length;
      const r=await atender("Tem dipirona?",{acao:"buscar",termo:"Dipirona"});
      assert.equal(r.resultado,"pausada");assert.equal(saidas.length,antes);
      await assumirConversa(banco,admin,{id:conversa,assumir:false});
    });
    await t.test("pausa do painel é persistente, auditada e independente do atendimento humano",async()=>{
      const [c]=(await cliente.query<{id:string;version:number}>("SELECT id,version FROM atendeia_conversations WHERE remote_jid=$1",[`${numero}@s.whatsapp.net`])).rows;
      await alterarPausaIa(banco,admin,{...c,pausar:true});
      assert.equal((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      assert.equal((await atender("Kd a chave pix ?",{falhaProvedor:true})).resultado,"pausada");
      await assert.rejects(alterarPausaIa(banco,admin,{...c,pausar:false}),/mudou/);
      const [atual]=(await cliente.query<{version:number}>("SELECT version FROM atendeia_conversations WHERE id=$1 AND is_deleted=false",[c.id])).rows;
      const retomada=await alterarPausaIa(banco,admin,{id:c.id,version:atual.version,pausar:false});
      const estado=await estadoPausaIa(banco,instancia,numero);
      assert.equal(estado?.bloqueada,false);assert.ok(Number(estado?.retomadaEm)>0);
      await assumirConversa(banco,admin,{id:c.id,assumir:true});
      await alterarPausaIa(banco,admin,{id:c.id,version:retomada.version+1,pausar:false});
      assert.equal((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      await assumirConversa(banco,admin,{id:c.id,assumir:false});
      const anterior=process.env.FARMACIA_PIX_CHAVE;
      try {
        delete process.env.FARMACIA_PIX_CHAVE;
        const demonstracao=await atender("Kd a chave pix ?",{falhaProvedor:true});
        assert.equal(demonstracao.mensagens.length,2);
        assert.match(demonstracao.mensagens[0],/Segue a chave Pix.*99999999.*Não faça transferência/);
        assert.match(demonstracao.mensagens[1],/comprovante de teste.*finalizar o pedido.*entrega/);
        process.env.FARMACIA_PIX_CHAVE="pagamento@example.invalid";
        const semPedido=await atender("Kd a chave pix ?",{falhaProvedor:true});
        assert.match(semPedido.texto,/Confirme os itens/);assert.doesNotMatch(semPedido.texto,/example.invalid/);
      } finally {
        if(anterior===undefined)delete process.env.FARMACIA_PIX_CHAVE;
        else process.env.FARMACIA_PIX_CHAVE=anterior;
      }
      const auditorias=await cliente.query("SELECT id FROM atendeia_audit_logs WHERE entity_id=$1 AND action IN ('ia_pausada_no_painel','ia_despausada_no_painel') AND is_deleted=false",[c.id]);
      assert.equal(auditorias.rows.length,3);
    });
    await t.test("dúvida clínica segue encaminhamento humano sem recomendar medicamento",async()=>{
      const antes=transferencias;
      const r=await atender("Qual remédio devo tomar?",{acao:"humano"});
      assert.equal(r.texto,bot.transferNotice);assert.equal(transferencias,antes+1);
      assert.equal((await cliente.query("SELECT id FROM atendeia_pedidos")).rows.length,0);
    });
    await t.test("falha do provedor não é anunciada como produto esgotado",async()=>{
      const r=await atender("Tem dipirona?",{falhaProvedor:true});
      assert.match(r.texto,/Não consegui consultar o sistema agora/);
      assert.doesNotMatch(r.texto,/não temos.*disponível|R\$|embalagens disponíveis/i);
    });
    await t.test("sem transferência habilitada não promete encaminhamento nem recomenda tratamento",async()=>{
      const desligado=configurarAgente(settings,{...registrado!,transferHuman:false}).data!;
      const antes=transferencias;
      const r=await atender("Preciso falar com o farmacêutico",{acao:"humano"},desligado);
      assert.match(r.texto,/encaminhamento automático está indisponível/);
      assert.equal(transferencias,antes);
    });
    await t.test("pedido confirma, acrescenta no mesmo registro e pergunta pagamento sem expor códigos",async()=>{
      const selecao=await atender("Quero só a dipirona",{falhaProvedor:true});
      assert.match(selecao.mensagens[0],/Dipirona.*R\$ 9,50/);
      assert.equal(selecao.mensagens[1],"Quantas embalagens você deseja?");
      assert.equal((await listarPedidos(banco,admin,{termo:numero})).total,0);
      const r=await atender("Uma embalagem",{falhaProvedor:true});
      assert.equal(r.mensagens.length,2);assert.match(r.mensagens[0],/Pedido registrado:.*Dipirona.*R\$ 9,50/s);
      assert.equal(r.mensagens[1],"Confirma os itens para fazer a compra?");
      assert.doesNotMatch(r.texto,/F-[A-Z0-9-]+|válida até|temporariamente/);
      const p=(await cliente.query<{id:string;numero:string}>("SELECT id,numero FROM atendeia_pedidos")).rows[0];
      const painel=(await listarPedidos(banco,admin,{termo:numero})).pedidos;
      assert.equal(painel[0].id,p.id);assert.equal(painel[0].status,"aguardando_confirmacao");
      const resumo=await atender("Só a dipirona",{falhaProvedor:true});
      assert.match(resumo.texto,/Pedido registrado:.*1 × Dipirona.*R\$ 9,50/s);
      assert.equal((await listarPedidos(banco,admin,{termo:numero})).total,1);
      assert.equal((await atender("Sim",{acao:"reservar",pedidoId:p.id})).texto,"Itens confirmados. Deseja acrescentar mais alguma coisa?");
      assert.equal((await atender("Sim",{acao:"adicionar",pedidoId:p.id})).texto,"Qual produto você deseja acrescentar ao pedido?");
      const antes=transferencias;
      const indisponivel=await atender("Quero acrescentar produto inexistente",{acao:"buscar",termo:"Produto inexistente"});
      assert.equal(indisponivel.todas.length,3);assert.equal(indisponivel.todas[0],"Consultando…");
      assert.equal(indisponivel.mensagens[1],"Gostaria de consultar outra opção?");assert.equal(transferencias,antes);
      assert.equal((await cliente.query("SELECT id FROM atendeia_pedidos")).rows.length,1);
      assert.equal((await atender("Sim",{falhaProvedor:true})).texto,"Qual medicamento ou produto você gostaria de consultar?");
      assert.deepEqual((await atender("Quero finalizar o pedido",{acao:"finalizar",pedidoId:p.id})).mensagens,
        ["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
      const acrescimo=await atender("Mais uma dipirona",{acao:"criar_pedido",itens:[{produtoId:id,quantidade:1}]});
      assert.match(acrescimo.texto,/2 ×.*Total: R\$ 19,00/s);
      assert.equal((await cliente.query("SELECT id FROM atendeia_pedidos")).rows.length,1);
      const acaoErrada={acao:"criar_pedido",itens:[{produtoId:id,quantidade:1}]};
      const metronidazol=await atender("Metronidazol",acaoErrada);
      assert.deepEqual(metronidazol.mensagens,["Infelizmente não temos Metronidazol.","Gostaria de consultar outra opção?"]);
      assert.equal((await cliente.query<{total:string}>("SELECT total::text FROM atendeia_pedidos WHERE id=$1",[p.id])).rows[0].total,"19.00");
      const recusa=await atender("Não",{acao:"reservar",pedidoId:p.id});
      assert.match(recusa.texto,/Qual produto e quantidade/);
      assert.match((await atender("Sim",{acao:"reservar",pedidoId:p.id})).texto,/corrigir antes de confirmar/);
      assert.match((await atender("Eu quero uma dipirona só",acaoErrada)).texto,/1 ×.*Total: R\$ 9,50/s);
      assert.match((await atender("Uma dipirona só",acaoErrada)).texto,/1 ×.*Total: R\$ 9,50/s);
      assert.match((await atender("Mais uma dipirona",acaoErrada)).texto,/2 ×.*Total: R\$ 19,00/s);
      await atender("Sim",{acao:"reservar",pedidoId:p.id});
      const fim=await atender("Não, só isso",{acao:"finalizar",pedidoId:p.id});
      assert.deepEqual(fim.mensagens,["Pedido registrado, aguardando pagamento.",perguntaEndereco]);
      const dinheiro=await atender("Dinheiro",{acao:"pagamento",pedidoId:p.id,pagamento:{forma:"dinheiro",troco:"pendente",valor:"0.00"}});
      assert.match(dinheiro.texto,/na entrega.*precisar de troco/s);
      assert.match((await atender("Sim",{acao:"pagamento",pedidoId:p.id,pagamento:{forma:"dinheiro",troco:"sim",valor:"0.00"}})).texto,/qual valor/);
      assert.match((await conversaEmTeste()).avisoEntrega??"",/precisa de troco/);
      assert.match((await atender("Para 50 reais",{acao:"pagamento",pedidoId:p.id,pagamento:{forma:"dinheiro",troco:"sim",valor:"50.00"}})).texto,/Troco para R\$ 50,00/);
      assert.match((await conversaEmTeste()).avisoEntrega??"",/Preparar troco para R\$ 50,00/);
      const endereco=await atender("Rua Teste, 12, Centro",{falhaProvedor:true});
      assert.equal(endereco.mensagens[0],"Endereço registrado.");
      assert.match(endereco.mensagens[1],/nome de quem vai receber/);
      const cartao=await atender("Pode trazer a maquininha?", {acao:"humano"});
      assert.equal(cartao.mensagens.length,3);assert.match(cartao.mensagens[0],/maquininha/);
      const [registradoNoPainel]=(await listarPedidos(banco,admin,{termo:numero})).pedidos;
      assert.equal(registradoNoPainel.id,p.id);
      assert.deepEqual(registradoNoPainel.pagamento,{forma:"cartao",estado:"na_entrega"});
      assert.match(cartao.mensagens[1],/sendo preparado/);assert.match(cartao.mensagens[2],/nome de quem vai receber/);
      assert.ok(!cartao.mensagens.includes(perguntaEndereco));
      assert.match((await atender("Marina de Souza",{falhaProvedor:true})).texto,/Nome de quem vai receber registrado/);
      const encaminhada=await conversaEmTeste();
      assert.equal(encaminhada.aguardaHumano,true);
      assert.match(encaminhada.mensagens.at(-1)?.conteudo??"",/equipe vai dar continuidade ao pedido/);
      assert.equal((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
      assert.deepEqual((await atender("Ok",{falhaProvedor:true})).mensagens,[]);
      await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      const destinatarios=await cliente.query<{detalhe:string}>("SELECT detalhe FROM atendeia_pedidos_eventos WHERE pedido_id=$1 AND tipo='destinatario_entrega' AND is_deleted=false",[p.id]);
      assert.deepEqual(destinatarios.rows.map(e=>e.detalhe),["Marina de Souza"]);
      const contarEventos=async()=>(await cliente.query<{total:number}>("SELECT count(*)::int total FROM atendeia_pedidos_eventos WHERE pedido_id=$1 AND is_deleted=false",[p.id])).rows[0].total;
      const eventosDaEntrega=await contarEventos();
      const transferenciasAntes=transferencias;
      const maquininha=await atender("Pode trazer a maquininha?",{acao:"humano"});
      assert.match(maquininha.texto,/cartão na entrega já está registrado.*maquininha/s);
      assert.match(maquininha.texto,/dados de entrega já estão registrados/);
      assert.equal((await atender("Certo",{falhaProvedor:true})).resultado,"pausada");
      assert.equal((await atender("Só quero esse mesmo",{falhaProvedor:true})).resultado,"pausada");
      assert.deepEqual((await atender("Ok, pode seguir",{falhaProvedor:true})).mensagens,[]);
      await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      assert.equal(await contarEventos(),eventosDaEntrega);
      assert.equal(transferencias,transferenciasAntes);
      await atender("Dinheiro",{falhaProvedor:true});
      const semTroco=await atender("Não",{falhaProvedor:true});
      assert.match(semTroco.mensagens[0],/sem troco/);
      assert.match(semTroco.mensagens[1],/equipe vai dar continuidade/);
      assert.equal((await conversaEmTeste()).avisoEntrega,null);
      await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      await cliente.query("UPDATE atendeia_pedidos_reservas SET expira_em=now()-interval '1 minute' WHERE pedido_id=$1 AND is_deleted=false",[p.id]);
      const eventosAntesDaTroca=await contarEventos();
      const vencida=await atender("Pode trazer a maquininha?",{acao:"humano"});
      assert.match(vencida.texto,/reserva do seu pedido não está mais válida/);
      assert.doesNotMatch(vencida.texto,/sendo preparado|não tenho essa resposta/i);
      assert.equal(await contarEventos(),eventosAntesDaTroca);
      await executarPedido(banco,admin,{id:p.id,acao:"reservar",chave:randomUUID()});
      const recuperada=await atender("Pode trazer a maquininha?",{acao:"humano"});
      assert.match(recuperada.texto,/levará a maquininha/);
      assert.doesNotMatch(recuperada.texto,/Para o endereço de entrega|nome de quem vai receber|reconfirmar/);
      await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      const chaveAnterior=process.env.FARMACIA_PIX_CHAVE;
      try {
        process.env.FARMACIA_PIX_CHAVE="pagamento@example.invalid";
        const pix=await atender("Pix",{acao:"pagamento",pedidoId:p.id,pagamento:{forma:"pix",troco:"sim",valor:"50.00"}});
        assert.equal(pix.mensagens[0],"pagamento@example.invalid");
        assert.match(pix.mensagens[1],/Valor do pedido: R\$ 19,00/);
        assert.match(pix.mensagens[2],/envie o comprovante/);
        assert.deepEqual((await atender("kd a chave pix",{falhaProvedor:true})).mensagens,pix.mensagens);
        delete process.env.FARMACIA_PIX_CHAVE;
        const teste=await atender("Cadê a chave do Pix?",{falhaProvedor:true});
        assert.match(teste.mensagens[0],/99999999.*Não faça transferência/);
        assert.match(teste.mensagens[2],/comprovante de teste/);
        process.env.FARMACIA_PIX_CHAVE="pagamento@example.invalid";
        assert.doesNotMatch((await atender("Já paguei",{falhaProvedor:true})).texto,/endereço/);
        assert.match((await atender("Rua Teste, 30, Centro",{falhaProvedor:true})).texto,/Endereço registrado/);
        assert.notEqual((await estadoPausaIa(banco,instancia,numero))?.bloqueada,true);
        const recibo=await atender("",{falhaProvedor:true},config,true);
        assert.match(recibo.mensagens[0],/Recebi o comprovante.*em andamento para entrega/);
        assert.match(recibo.mensagens[1],/equipe vai dar continuidade/);
        const [pago]=(await listarPedidos(banco,admin,{id:p.id})).pedidos;
        assert.deepEqual(pago.pagamento,{forma:"pix",estado:"pago"});
        assert.match((await conversaEmTeste()).avisoEntrega??"",/Comprovante Pix registrado · aguardando entrega/);
        const enderecos=await cliente.query<{detalhe:string}>("SELECT detalhe FROM atendeia_pedidos_eventos WHERE pedido_id=$1 AND tipo='endereco_entrega' AND is_deleted=false",[p.id]);
        assert.ok(enderecos.rows.some(e=>e.detalhe==="Rua Teste, 30, Centro"));
        await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      } finally {
        if(chaveAnterior===undefined)delete process.env.FARMACIA_PIX_CHAVE;
        else process.env.FARMACIA_PIX_CHAVE=chaveAnterior;
      }
      assert.match((await atender("Dinheiro",{falhaProvedor:true})).texto,/Pix deste pedido já está registrado/);
      await assumirConversa(banco,admin,{id:encaminhada.id,assumir:false});
      const eventosAntesDaSelecao=await contarEventos();
      for(const texto of ["Quero só a dipirona","1 dipirona"]) {
        const retorno=await atender(texto,{falhaProvedor:true});
        assert.match(retorno.texto,/Dipirona.*R\$ 19,00.*em andamento para entrega/s);
        assert.doesNotMatch(retorno.texto,/informe o nome|antes de alterar|confirma os itens/i);
      }
      assert.equal(await contarEventos(),eventosAntesDaSelecao);
      assert.equal((await listarPedidos(banco,admin,{termo:numero})).total,1);
      const consulta=await atender("Como está meu pedido?",{acao:"consultar_pedido",pedidoId:p.id});
      assert.match(consulta.texto,/Pix já está registrado.*em andamento/);
      assert.doesNotMatch(consulta.texto,new RegExp(`${p.numero}|válida até|será conferido`));
      assert.equal((await consultarProdutos(banco,admin,{termo:"DIP-30-TESTE"})).produtos[0].fisico,28);
      assert.equal((await cliente.query<{status:string}>("SELECT status FROM atendeia_pedidos WHERE id=$1",[p.id])).rows[0].status,"aguardando_pagamento");
    });
  } finally {await cliente.close();}
});
