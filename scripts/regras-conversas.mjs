/** Exclusão visual usa o schema ativo e não pode contornar versão, papel ou auditoria. */
export function regrasConversas(rel, content) {
  const regras = [
    ["src/app/api/farmacia/foto/[id]/route.ts", [/administradorHttp\("operador"\)/, /private, no-store/, /Referrer-Policy/]],
    ["src/app/api/farmacia/[recurso]/route.ts", [/administradorHttp\("operador"\)/, /"Cache-Control":"no-store"/, /recurso==="avisos-sonoros"\)return consultarAvisosSonoros\(db\(\),acesso.sessao\)/]],
    ["src/lib/farmacia/avisos-sonoros.ts", [/await autorizar\(tx, ator, "operador"\)/, /READ ONLY/, /vivos\(pedidos\)/, /vivos\(comprasAssistidas\)/, /'atendimento_transferido', 'entrega_encaminhada_equipe'/, /SELECT id, 'atendimento' AS tipo/]],
    ["src/lib/farmacia/foto-conversa.ts", [/autorizar\(tx,ator,"operador"\)/, /c.is_deleted=false AND ch.is_deleted=false AND p.is_deleted=false/, /configurarCanalManual/, /redirect:"error"/, /fotoHttps\(url\)/]],
    ["src/lib/operacao/consultas.ts", [/\$\{contacts.fotoUrl\} "fotoUrl"/, /\$\{conversations.contactId\}=\$\{contacts.id\}/,
      /substring\(\$\{contacts.phone\} FROM 2\) \|\| '@s.whatsapp.net'/, /\$\{channels.provider\}='evolution'/,
      /vivos\(\{ is_deleted: conversations.isDeleted \}\)/, /vivos\(\{ is_deleted: channels.isDeleted \}\)/]],
    ["src/lib/farmacia/atendimento.ts", [/alterarPausaSchema=z.strictObject/, /c.version=\$\{dados.version\}/, /ai_resumed_at=CASE/, /ia_despausada_no_painel/,
      /c.version=\$\{conversa.version\}/, /await registrarControleHumano\(tx,c,autor,true\)/, /c.ai_resumed_at IS NOT DISTINCT FROM/]],
    ["src/lib/farmacia/atendimento-humano.ts", [/interval '1 hour'/, /c.human_takeover_until > clock_timestamp\(\)/, /c.ai_resumed_at, c.human_takeover_until/]],
    ["src/lib/agent/pausa.ts", [/duracaoPausaManual > retomadaEm/, /aliasKey\(conversation\)/]],
    ["src/lib/farmacia/agente.ts", [/normalizarPedido\(texto\)/, /etapa:"revisar"/, /opcoes.length!==1/, /if\(intencao.acao==="criar_pedido"\)/, /encerramentoSemAlteracao.test/, /forma==="cartao"&&pg\?\.forma==="cartao"/, /vinculado&&\(pedidoPago\(vinculado\)\|\|selecao.quantidade===undefined\)/, /selecaoDoCliente\(textoNormal,contexto,historico\)/, /await criarPedido\(banco,sistema/]],
    ["src/lib/farmacia/selecao-pedido.ts", [/ultima\.endsWith\(perguntaQuantidade\)[^\n]*ultima\.endsWith\(perguntaAcrescimoPendente\)/, /produtosDaOfertaLocal\(contexto\.produtos,ultima\)/]],
    ["src/lib/farmacia/compra-assistida/pedidos.ts", [/fase\}='encaminhada'/, /status_atendimento=\$\{status\}/, /autorizar\(tx, ator, "operador"\)/, /travaDeColisao\(tabela, id, new Date\(atualizadoEm\)\)/, /await auditar\(tx, autor, id,/]],
    ["src/lib/farmacia/pedidos.ts", [/ajustarQuantidade\?i.quantidade/, /ultima\?\.tipo==="revisar"/, /itens_corrigidos/, /await travarEstoque\(tx\)/, /"cancelar","entregar"\]\.includes\(v.acao\) \? "admin"/, /updated_at=\$\{v.atualizadoEm\}/, /pg.forma==="pix"&&pg.estado!=="pago"/, /confirmarItens\(tx,p,autor,.*"concluido"\)/]],
    ["src/lib/farmacia/pagamento.ts", [/comprovante_pix/, /endereco_entrega/, /destinatario_entrega/, /dados.temEndereco/, /- Rua\r?\n- Número\r?\n- Bairro\r?\n- Complemento, se houver\r?\n\r?\nObservação: envie nessa ordem\./, /travarEstoque\(tx\)/, /conversa_id=\$\{v.conversaId\}/, /await evento\(tx/, /FARMACIA_PIX_CHAVE/, /FARMACIA_PIX_RECEBEDOR/, /Tipo de chave: CNPJ/, /99999999\. Não faça transferência/, /comprovante de teste/, /candidatos.length!==1/, /tipo==="comprovante_pix"\|\|tipo==="pix_conferido"/, /etapaPixPago\(tipo\)\) estado="pago"/]],
    ["src/lib/operacao/receber.ts", [/banco.transaction/, /mensagens.some\(anexoRecebido\)\) await travarEstoque\(tx\)/,
      /if \(anexoRecebido\(mensagem\)\) \{[\s\S]*?const comprovante = await registrarComprovanteRecebido\(tx/,
      /if \(mensagem.tipo === "image" && !comprovante\) \{\s*await encaminharFotoRecebida\(tx,/,
      /WHEN \$\{!mensagem.saida\} AND c.human_takeover/, /c.human_takeover_until>clock_timestamp\(\)/, /prazoRenovado \? \["last_message_at", "human_takeover_until"\]/]],
    ["src/lib/operacao/estado-ia.ts", [/agentKeys.heartbeat/, /portas.pausada/, /conversa.assumida/, /instancias.includes/, /catch[\s\S]*indisponivel/]],
    ["src/lib/farmacia/configuracao-agente.ts", [/perguntarNome = false/, /openingMessages = undefined/, /Farmácia WE/, /\$\{FAIXAS_ATENDIMENTO_FARMACIA\}/]],
    ["src/lib/farmacia/horario-atendimento.ts", [/horarioRegular = \{ abertura: 7, fechamento: 22 \}/, /horarioReduzido = \{ abertura: 8, fechamento: 20 \}/, /timeZone: "America\/Sao_Paulo"/, /FARMACIA_FERIADOS_LOCAIS/, /hora < hoje\.fechamento/, /setUTCDate\(diaCivil\.getUTCDate\(\) \+ 1\)/]],
    ["src/lib/farmacia/agente.ts", [/if\(perguntouHorarioDaFarmacia\(textoNormal\)\)return HORARIO_FARMACIA/, /if\(a.acao==="horario_atendimento"\)return HORARIO_FARMACIA/]],
    ["src/lib/operacao/atribuir-ia.ts", [/z.strictObject/, /banco.transaction/, /FOR UPDATE OF c/, /ON CONFLICT DO NOTHING RETURNING id/, /mensagem_ia_registrada/, /version=\$\{conversa.version\}/, /if \(!origemId\) return/, /encaminharEntrega&&novo\[0\]/, /human_takeover=human_takeover OR/, /entrega_encaminhada_equipe/]],
    ["src/lib/farmacia/audio-historico.ts", [/autorizar\(tx, ator, "operador"\)/, /m.is_deleted=false AND c.is_deleted=false/, /configurarCanalManual/, /jsonLimitado/, /redirect: "error"/, /bytes.toString\("base64"\)/]],
    ["src/app/api/farmacia/audio/[id]/route.ts", [/administradorHttp\("operador"\)/, /private, no-store/, /nosniff/]],
    ["src/lib/operacao/excluir-contato.ts", [/z.strictObject/, /autorizar\(tx, sessao, "admin"\)/, /banco.transaction/, /travarTelefoneContato\(tx, identidade.telefone\)/, /FOR UPDATE/, /version=\$\{dados.version\}/, /marcaDeExclusao\(autor\)/, /e.status='enviando'/, /INSERT INTO atendeia_audit_logs/]],
    ["src/components/operacao/acoes-contato.tsx", [/ModalConfirmacaoBlock/, /definirConfirmacao\(\{ id, version \}\)/, /executando.current/, /Excluir contato/]],
    ["src/lib/operacao/apagar-conversa.ts", [/z.strictObject/, /autorizar\(tx, sessao, "admin"\)/, /banco.transaction/, /FOR UPDATE/, /version=\$\{dados.version\}/, /marcaDeExclusao\(autor\)/, /status='enviando'/, /INSERT INTO atendeia_audit_logs/]],
    ["src/components/operacao/acoes-conversa.tsx", [/ModalConfirmacaoBlock/, /definirConfirmacao\(\{ id, version \}\)/, /executando.current/, /Mais opções da conversa/]],
    ["src/lib/agent/processor.ts", [/state\?\.confirmarEncaminhamento/, /status:"gerada",confirmarEncaminhamento:true/, /await port.write\(state\);\s*return finalizarEncaminhamento/]],
    ["src/lib/agent/processor.ts", [/port\.avisoForaDoHorario\?\.\(\)/, /foraDoHorario: true/, /if \(state\?\.foraDoHorario && !aviso\) state = null/, /if \(state\.foraDoHorario\) \{[^}]*await port.write\(\{ \.\.\.state, status: "enviada"/]],
    ["src/lib/agent/consulta-estoque.ts", [/enviadas < 2/, /const partes = \[avisoIndisponibilidade, perguntaOutroProduto\]/]],
    ["src/lib/agent/worker.ts", [/conversaApagadaAposMensagem/, /dependencies.apagada\(instancia, message.number, message.timestamp, message.identity\)/, /dependencies.apagada\(instancia, job.number, job.started \/ 1000, job.identity\)/, /!state.encaminharEntrega/, /pausarTransferencia\(client, token, mensagem.conversation, Date.now\(\), false\)/]],
    ["src/lib/agent/worker.ts", [/avisoFarmaciaFechada\(new Date\(\)\)/, /avisoForaDoHorario: dependencies\.avisoForaDoHorario/,
      /!state\.foraDoHorario[^\n]*state\.configHash/, /!state\.estoque && followupConfig\.instance/, /oferta \? !dependencies\.avisoForaDoHorario\(\)/]],
  ];
  const falhas = regras.filter(([arquivo, obrigatorios]) => arquivo === rel && obrigatorios.some(re => !re.test(content)))
    .map(() => ({ level: "error", id: "conversa-exclusao-segura", file: rel, line: 1, msg: "Preserve confirmação, papel atual, versão, auditoria e bloqueio de eventos anteriores à exclusão." }));
  const agrupamento = [
    ["src/lib/agent/turno-texto.ts", [/intervaloEntreMensagensMs = 8000/, /ultima.recebidaEm \+ intervaloEntreMensagensMs/,
      /client.eval\(owned/, /'agrupada', 'payload'/, /redis.call\('XACK'/, /redis.call\('XDEL'/]],
    ["src/lib/agent/worker.ts", [/agora < turno.prazo/, /await reservarTurno\(client, token, turno\)/,
      /aguardando.has\(entrada.mensagem.conversation\)/, /await lerTurnoReservado\(client, message.identity\)/]],
  ];
  if (agrupamento.some(([arquivo, obrigatorios]) => arquivo === rel && obrigatorios.some(re => !re.test(content)))) {
    falhas.push({ level: "error", id: "agente-agrupamento-texto", file: rel, line: 1, msg: "Agrupe os textos da conversa após oito segundos e preserve a reserva e o arquivo atômicos do Redis." });
  }
  return falhas;
}
