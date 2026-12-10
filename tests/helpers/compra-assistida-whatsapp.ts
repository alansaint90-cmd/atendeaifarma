import assert from "node:assert/strict";
import { perguntaEndereco } from "../../src/lib/farmacia/pagamento";

type Responder = (texto: string, acao?: object) => Promise<{ texto: string; mensagens: string[]; todas: string[] }>;

export async function conferirPixDaSolicitacao(responder: Responder) {
  const chaveAnterior = process.env.FARMACIA_PIX_CHAVE;
  const recebedorAnterior = process.env.FARMACIA_PIX_RECEBEDOR;
  try {
    process.env.FARMACIA_PIX_CHAVE = "12345678000195";
    process.env.FARMACIA_PIX_RECEBEDOR = "Farmácia de Teste";
    const pagamento = await responder("Pix");
    assert.deepEqual(pagamento.mensagens, ["12.345.678/0001-95", "CNPJ", "Farmácia de Teste"]);
  } finally {
    if (chaveAnterior === undefined) delete process.env.FARMACIA_PIX_CHAVE;
    else process.env.FARMACIA_PIX_CHAVE = chaveAnterior;
    if (recebedorAnterior === undefined) delete process.env.FARMACIA_PIX_RECEBEDOR;
    else process.env.FARMACIA_PIX_RECEBEDOR = recebedorAnterior;
  }
}

export async function conferirProdutosConsultadosNoWhatsApp(responder: Responder) {
  const consulta = await responder("Tem paracetamol?", { acao: "buscar", termo: "paracetamol" });
  assert.deepEqual(consulta.todas.slice(0, 2), ["Um momento, vou consultar o estoque.", "Consultando…"]);
  assert.equal(consulta.mensagens.length, 3);
  assert.equal(consulta.mensagens[0], "Opa, temos essas opções disponíveis:");
  assert.match(consulta.mensagens[1], /1\. Paracetamol 500 mg.*2\. Paracetamol 750 mg/is);
  assert.equal(consulta.mensagens[2], "Qual dessas opções você prefere? Pode responder com um número ou o nome do produto.");
  const amiodarona = await responder("Tem amiodarona?");
  assert.equal(amiodarona.todas[0], "Consultando…");
  assert.match(amiodarona.mensagens[0], /Amiodarona 100 mg.*disponível/i);
  assert.match((await responder("Só isso mesmo")).texto, /Quantas embalagens/);

  const lembrete = await responder("Uma só");
  assert.match(lembrete.texto, /Paracetamol/i);
  assert.doesNotMatch(lembrete.texto, /endere[cç]o|forma de pagamento|× Paracetamol/i);
  const escolha = await responder("Quero paracetamol");
  assert.match(escolha.texto, /1\. Paracetamol 500 mg.*2\. Paracetamol 750 mg/is);
  assert.match((await responder("2")).texto, /Paracetamol 750 mg.*Quantas embalagens/s);
  assert.match((await responder("Duas embalagens")).texto, /2 × Paracetamol 750 mg/);

  const resumo = await responder("Quero fechar");
  assert.match(resumo.texto, /1 × Amiodarona.*2 × Paracetamol 750 mg/s);
  assert.match(resumo.texto, /confirma.*itens/i);
  assert.doesNotMatch(resumo.texto, /endere[cç]o|forma de pagamento/i);
  assert.doesNotMatch((await responder("Pix")).texto, /solicita[cç][aã]o registrada|Prefer[eê]ncia de pagamento: Pix/i);
  const recusa = await responder("Não");
  assert.match(recusa.texto, /ajustar|corrigir|alterar/i);
  assert.doesNotMatch(recusa.texto, /endere[cç]o|forma de pagamento/i);
  assert.match((await responder("Só uma embalagem de paracetamol 750 mg")).texto, /1 × Paracetamol 750 mg/);

  const corrigido = await responder("Quero fechar");
  assert.match(corrigido.texto, /1 × Amiodarona.*1 × Paracetamol 750 mg/s);
  assert.match(corrigido.texto, /confirma.*itens/i);
  assert.doesNotMatch(corrigido.texto, /endere[cç]o|forma de pagamento/i);
  assert.ok((await responder("Sim")).mensagens.includes(perguntaEndereco));
}
