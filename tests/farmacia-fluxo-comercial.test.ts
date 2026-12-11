import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { AgentConfig } from "../src/lib/agent/config";
import { esperaConsultaEstoque } from "../src/lib/agent/consulta-estoque";
import { incomingMessage } from "../src/lib/agent/message";
import { processMessage, type DeliveryState } from "../src/lib/agent/processor";
import type { Turn } from "../src/lib/agent/providers";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import { consultaEstoqueFarmacia, geradorFarmacia } from "../src/lib/farmacia/agente";
import { assumirConversa, estadoPausaIa } from "../src/lib/farmacia/atendimento";
import { salvarProduto } from "../src/lib/farmacia/catalogo";
import { lerCompraAssistida } from "../src/lib/farmacia/compra-assistida/repositorio";
import { perguntaEndereco } from "../src/lib/farmacia/pagamento";
import { receberOperacao } from "../src/lib/operacao/receber";
import { transferirAtendimento } from "../src/lib/operacao/transferir";

const instancia = "fluxo-comercial-teste";
const numero = "5511999990017";
const configuracao: AgentConfig = { AI_ENABLED: "true", AI_SYSTEM_PROMPT: "Teste de atendimento comercial", OPENAI_API_KEY: "ficticia",
  OPENAI_MODEL: "teste", EVOLUTION_API_URL: "https://evolution.example.invalid", EVOLUTION_API_KEY: "ficticia",
  EVOLUTION_INSTANCE_NAME: instancia, REDIS_URL: "redis://localhost:6379", perguntarNome: false };

test("carrinho assistido preserva intenção, edição e etapa após encaminhar preço ou atendimento humano", async () => {
  const cliente = new PGlite();
  const banco = drizzle(cliente);
  const autor = { userId: randomUUID(), papel: "admin" as const };
  const historico: Turn[] = [];
  let baloes: string[] = [];
  const consultas: string[] = [];
  const dipirona500 = "DIPIRONA 500MG ENV 10CP";
  const dipirona50 = "DIPIRONA 50MG/ML LIQ 100ML";
  const dipironaSodica = "DIPIRONA SODICA 500MG 10CP";
  const tilemaxy = "TILEMAXY INFANTIL SUSP 60ML - PARACETAMOL";
  const idsExternos = new Map([[tilemaxy, "codigo:TMX123"], [dipirona500, "codigo:DIP500"], [dipirona50, "codigo:DIP50"],
    [dipironaSodica, "codigo:DIPSOD500"]]);
  const ofertar = (...produtos: string[]) => ({ produtos, referencias: produtos.flatMap(descricao => {
    const idExterno = idsExternos.get(descricao);
    return idExterno ? [{ descricao, idExterno }] : [];
  }) });
  const externo: NonNullable<Parameters<typeof consultaEstoqueFarmacia>[3]> = async termo => {
    const normalizado = termo.toLowerCase().trim().replace(/\s+/g, " ");
    consultas.push(normalizado);
    if (/^tilemaxy?$/u.test(normalizado)) return ofertar(tilemaxy);
    if (normalizado === "dipirona") return ofertar(dipirona500, dipirona50, dipironaSodica);
    if (/^dipirona 500 ?mg$/u.test(normalizado)) return ofertar(dipirona500);
    if (/^dipirona 50 ?mg\s*\/\s*ml$/u.test(normalizado)) return ofertar(dipirona50);
    if (normalizado === "estoqueinstavel") return "sem_confirmacao";
    return "indisponivel";
  };

  async function atender(entrada: string | readonly string[], esperado = "enviada") {
    const fragmentos = typeof entrada === "string" ? [entrada] : entrada;
    const texto = fragmentos.join("\n");
    const eventos = fragmentos.map(conteudo => ({ instance: instancia, event: "messages.upsert" as const, data: {
      key: { id: randomUUID(), fromMe: false, remoteJid: `${numero}@s.whatsapp.net` },
      messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: conteudo },
    } }));
    for (const evento of eventos) await receberOperacao(banco, evento);
    const ultima = eventos.at(-1);
    assert.ok(ultima);
    const origem = incomingMessage(ultima, instancia);
    assert.ok(origem);
    const mensagem = fragmentos.length > 1 ? { ...origem, text: texto, fragmentos } : origem;
    const envios: string[] = [];
    let estado: DeliveryState | null = null;
    let agora = Date.now();
    const porta: Parameters<typeof processMessage>[2] = {
      agora: () => agora, enabled: async () => !(await estadoPausaIa(banco, instancia, numero))?.bloqueada, read: async () => estado,
      write: async (novo: DeliveryState) => { estado = novo; }, history: async () => historico,
      generate: geradorFarmacia(banco, instancia, mensagem, async () => assert.fail(`Não deveria chamar o modelo para “${texto}”.`)),
      consultarEstoque: consultaEstoqueFarmacia(banco, instancia, mensagem, externo),
      send: async (_config: AgentConfig, destino: string, resposta: string) => {
        assert.equal(destino, numero);
        envios.push(resposta);
        return randomUUID();
      },
      transferir: async (destino, motivo) => {
        assert.ok(motivo === undefined || motivo === "consulta_preco" || motivo === "falha_atendimento");
        return transferirAtendimento(banco, instancia, numero, destino, motivo, { identidade: mensagem.identity, instante: mensagem.timestamp });
      },
      complete: async (novo: DeliveryState, turnos: Turn[]) => { estado = novo; historico.push(...turnos); },
    };
    const resultado = await processMessage(mensagem, configuracao, porta);
    if (resultado === "aguardando_estoque") agora += esperaConsultaEstoque;
    assert.equal(await processMessage(mensagem, configuracao, porta), esperado, texto);
    const emitidas = envios.length;
    await processMessage(mensagem, configuracao, porta);
    assert.equal(envios.length, emitidas, "Reentrega não pode duplicar a resposta ou a ação.");
    baloes = envios;
    return envios.join("\n");
  }

  try {
    await applyMigrations(banco);
    await cliente.query("INSERT INTO atendeia_users(id,name,role,enabled,modified_by) VALUES ($1,'Gestor fictício','admin',true,$2)", [autor.userId, systemUserId]);
    await salvarProduto(banco, autor, { id: null, atualizadoEm: null, produto: {
      nome: "Acetona", sku: randomUUID(), apresentacao: "frasco de 100 mL", preco: "8.90", receita: false, ativo: true,
      principio: "", generico: "", fabricante: "", categoria: "Medicamentos", concentracao: "", embalagem: 1,
      ean: null, promocional: null, minimo: 0, controle: "", medicamento: false, observacoes: "", aliases: "",
    }, estoqueInicial: { codigo: "LOTE-TESTE", validade: "2099-12-31", quantidade: 5, chave: randomUUID() } });

    const consultaAgrupada = await atender(["Olá, bom dia!", "Tem Tilemax?", "Tem dipirona?"]);
    assert.match(consultaAgrupada, /Tilemaxy.*\n.*Dipirona/siu);
    assert.deepEqual(new Set(consultas), new Set(["tilemax", "dipirona"]));
    assert.equal(consultas.length, 2);
    consultas.length = 0;

    const resultadoDosDois = await atender("Quero Tilemax e dipirona");
    assert.match(resultadoDosDois, /Tilemaxy.*\n.*Dipirona/siu);
    assert.doesNotMatch(resultadoDosDois, /TMX123|DIP500|DIP50/u);
    assert.deepEqual(new Set(consultas), new Set(["tilemax", "dipirona"]));
    const [conversa] = (await cliente.query<{ id: string }>(
      "SELECT id FROM atendeia_conversations WHERE remote_jid=$1 AND is_deleted=false", [`${numero}@s.whatsapp.net`],
    )).rows;
    const lerCompra = () => lerCompraAssistida(banco, conversa.id);
    const encaminharEDevolver = async (pergunta: string) => {
      const antes = await lerCompra();
      const consultasAntes = consultas.length;
      const contarAvisos = async () => (await cliente.query<{ id: string }>(
        "SELECT id FROM atendeia_atendimento_avisos WHERE conversa_id=$1 AND is_deleted=false", [conversa.id],
      )).rows.length;
      const avisosAntes = await contarAvisos();
      assert.equal(await atender(pergunta), "Um momento, estou transferindo o seu atendimento.");
      assert.equal(consultas.length, consultasAntes);
      assert.equal(await contarAvisos(), avisosAntes + 1);
      assert.equal((await estadoPausaIa(banco, instancia, numero))?.bloqueada, true);
      assert.equal(await atender("Quero finalizar a compra", "pausada"), "");
      assert.deepEqual(await lerCompra(), antes);
      await assumirConversa(banco, autor, { id: conversa.id, assumir: false });
    };
    assert.deepEqual((await lerCompra())?.itens, []);

    const ofertaDipirona = await atender("Dipirona, vocês têm?");
    assert.match(ofertaDipirona, /Dipirona 500 mg.*Dipirona 50 mg\/mL/siu);
    assert.equal(baloes.length, 4);
    assert.deepEqual(baloes.slice(0, 2), ["Consultando…", "Opa, temos essas opções disponíveis:"]);
    assert.match(baloes[2], /^1\. Dipirona 500 mg, envelope com 10 comprimidos\n2\. Dipirona 50 mg\/mL, líquida de 100 mL\n3\. Dipirona s[oó]dica 500 mg/iu);
    assert.equal(baloes[3], "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto.");
    const consultasAntesDaEscolha = consultas.length;
    assert.match(await atender("dipirona de 50"), /50 mg\/mL.*Quantas embalagens/iu);
    const filtradas = await atender("dipirona de 500 miligramas");
    assert.match(filtradas, /1\. Dipirona 500 mg.*\n3\. Dipirona s[oó]dica 500 mg/isu);
    assert.doesNotMatch(filtradas, /2\. Dipirona 50 mg\/mL/u);
    assert.deepEqual((await lerCompra())?.oferta?.indicesEmEscolha, [0, 2]);
    assert.equal(await atender("2"), filtradas);
    assert.match(await atender("3"), /Dipirona s[oó]dica 500 mg.*Quantas embalagens/iu);
    assert.equal(consultas.length, consultasAntesDaEscolha);
    assert.deepEqual((await lerCompra())?.itens, []);
    const falta = await atender("Vocês têm ProdutoInexistente?");
    const falha = await atender("Vocês têm EstoqueInstavel?");
    assert.notEqual(falta, falha);
    assert.match(falta, /encontr|não temos/iu);
    assert.match(falha, /estou transferindo o seu atendimento/iu);
    assert.equal((await estadoPausaIa(banco, instancia, numero))?.bloqueada, true);
    await assumirConversa(banco, autor, { id: conversa.id, assumir: false });
    const pedida = await atender("Quero adicionar uma dipirona, vocês têm?");
    assert.match(pedida, /Dipirona 500 mg.*Dipirona 50 mg\/mL/siu);
    assert.equal(consultas.at(-1), "dipirona");
    await atender("1");
    assert.deepEqual((await lerCompra())?.itens.map(({ idExterno, quantidade }) => ({ idExterno, quantidade })),
      [{ idExterno: "codigo:DIP500", quantidade: 1 }]);

    await atender("Quero adicionar duas dipirona 50 mg/mL");
    if (!(await lerCompra())?.itens.some(item => /50\s*mg\/mL/u.test(item.descricao))) await atender("Dipirona 50 mg/mL");
    assert.equal((await lerCompra())?.itens.find(item => /50\s*mg\/mL/u.test(item.descricao))?.quantidade, 2);
    await atender("Quero duas Tilemax");
    if (!(await lerCompra())?.itens.some(item => /Tilemaxy/iu.test(item.descricao))) await atender("Tilemaxy infantil susp 60 mL - paracetamol");
    assert.equal((await lerCompra())?.itens.find(item => /Tilemaxy/iu.test(item.descricao))?.quantidade, 2);
    await atender("Quero adicionar duas acetona");
    if (!(await lerCompra())?.itens.some(item => /Acetona/iu.test(item.descricao))) await atender("Acetona");
    assert.equal((await lerCompra())?.itens.find(item => /Acetona/iu.test(item.descricao))?.quantidade, 2);
    assert.match(await atender("Pode finalizar"), /Confirma esses itens/iu);

    const antesDoPreco = await lerCompra();
    assert.ok(antesDoPreco?.confirmandoItens);
    await encaminharEDevolver("quero falr com a farmaceutica");
    await encaminharEDevolver("Quero falar com o vendedor.");
    await encaminharEDevolver("Qual o valor da dipirona 500 mg?");
    await encaminharEDevolver("Qual o valor que fica tudo?");
    assert.deepEqual(await lerCompra(), antesDoPreco);

    const edicao = await atender("Só quero o tilemax e a dipirona");
    assert.match(edicao, /Qual apresentação.*Dipirona 500 mg.*Dipirona 50 mg\/mL/siu);
    const pendente = await lerCompra();
    assert.deepEqual(pendente?.itens, antesDoPreco.itens);
    assert.ok(pendente?.edicaoPendente);
    await encaminharEDevolver("Qual o valor que fica tudo?");
    assert.deepEqual(await lerCompra(), pendente);
    const confirmaEdicao = await atender("a de 500 mg");
    assert.match(confirmaEdicao, /2 × Tilemaxy/iu);
    assert.match(confirmaEdicao, /1 × Dipirona 500 mg/iu);
    assert.match(confirmaEdicao, /Confirma esses itens/iu);
    assert.doesNotMatch(confirmaEdicao, /Acetona|Dipirona 50 mg\/mL/iu);
    const itensEditados = (await lerCompra())?.itens;
    assert.equal(itensEditados?.length, 2);
    assert.equal(itensEditados?.find(item => /Dipirona/iu.test(item.descricao))?.quantidade, 1);
    assert.equal(itensEditados?.find(item => /Tilemaxy/iu.test(item.descricao))?.quantidade, 2);

    await encaminharEDevolver("Qual o valor que fica tudo?");
    assert.equal(await atender("Quero finalizar a compra"), perguntaEndereco);
    assert.equal((await lerCompra())?.fase, "endereco");
    assert.deepEqual((await lerCompra())?.itens, itensEditados);
  } finally {
    await cliente.close();
  }
});
