# ADR 0019 — Consulta complementar ao TekFarma

Status: Proposto, pendente de homologação com a Farmácia WE.

## Contexto

O fornecedor disponibilizou `PRODUTO_ONLINE` em Firebird 2.5 para consulta ao estoque. Uma visão de consulta não pode reservar mercadoria nem substituir o saldo por lote mantido na aplicação.

## Decisão

O serviço Atende Farma conecta ao Firebird diretamente pela rede privada. Uma conta dedicada com leitura na visão, uma transação somente leitura e consultas parametrizadas limitam o acesso. O conector não recebe telefone, histórico ou outros dados de contato.

O PostgreSQL continua sendo a fonte para ofertas que podem virar pedidos automáticos. A visão externa é consultada se o estoque local não puder ofertar. Identificadores, dose e forma declarados mantêm busca exata. Para nome simples, uma leitura parametrizada por prefixo limita o conjunto de candidatas antes de verificar o nome inteiro na descrição, as associações e o saldo positivo. O adaptador projeta até oito descrições distintas e sinaliza se houver mais opções, sem fornecer preço, código ou saldo ao formatador do WhatsApp. A oferta com várias apresentações separa abertura, lista e pergunta de escolha em três balões e mantém a IA ativa. O checkpoint do último balão aceito alimenta o lembrete descrito no ADR 0004.

Quando a escolha envolve uma oferta somente do TekFarma, o processo guarda a solicitação assistida no PostgreSQL em `atendeia_compras_assistidas`, vinculada à conversa. Cada mudança valida a mensagem recebida, toma a trava da conversa, usa versão e registra auditoria e a resposta a reutilizar em `atendeia_compras_assistidas_eventos` na mesma transação. As consultas positivas pendentes, a revisão e a confirmação usam campos opcionais no JSON versionado existente. A pessoa seleciona as apresentações, define quantidades e confirma a lista completa antes da coleta de endereço, destinatário e preferência de pagamento. Essa coleta precede o encaminhamento persistente pelo processador. Preço, cobrança, reserva e baixa dos itens externos dependem da equipe. O estoque por lote conserva seu contrato atual.

Uma lista explicitamente pedida na mesma mensagem consulta até quatro termos no checkpoint de estoque e agrupa as apresentações efetivamente exibidas. Quando há oferta externa ou compra assistida em curso, uma única transação por origem grava a resposta e os grupos de opções disponíveis no estado existente. Isso mantém as outras escolhas acessíveis depois que o cliente seleciona um item. Ofertas apenas locais continuam usando o fluxo de pedidos transacionais.

O servidor interpreta disponibilidade, inclusão, edição, cotação e fechamento antes da execução. A consulta comercial usa somente termos nominais com atributos e distingue ausência no catálogo, saldo insuficiente e falha de integração. O modo detalhado retorna uma referência privada quando a coluna autorizada tem identificador inequívoco. As solicitações existentes continuam válidas sem essa referência. O carrinho local usa preço registrado, e o assistido pode confirmar o preço por UUID local. A visão externa atual tem saldo e identificação. Preços externos indisponíveis aparecem como pendentes, com o subtotal conhecido. A cotação não invalida o resumo nem a confirmação. A fila existente ainda processa avisos de preço já gravados.

O painel Pedidos lê as solicitações encaminhadas da própria compra assistida. A migração `0022` preserva o instante original dos encaminhamentos e inicializa o andamento como Pedido a concluir. O operador ativo registra o andamento e o desfecho da entrega manualmente, com a versão e a auditoria da alteração, mantendo as transações de pagamento e estoque separadas desse registro logístico.

A busca nominal compara o nome completo no início da descrição ou do complemento explícito após ` - `, com colação de texto sem distinção de maiúsculas ou acentos. A validação reconfirma a apresentação, os qualificadores de público e a ausência de associação não solicitada. Se a busca exata não identificar o nome, três trechos de uma única palavra permitem obter um conjunto limitado de candidatos na visão. O serviço confirma a distância de uma edição no nome inteiro e exige um único nome compatível antes de avaliar o saldo. A resposta identifica a grafia cadastrada. O saldo vem da visão atual. Forma, dose e identificadores explícitos usam a busca exata.

Uma coluna Firebird `NONE` pode conter UTF-8 e Windows-1252 na mesma visão. Uma descrição legada pode falhar na colação antes de o banco localizar o nome procurado. Erros de conversão disparam a mesma leitura ao vivo limitada usada na montagem da lista do estoque, com decodificação por linha. O agente reaplica os filtros em memória. Só compartilha a consulta enquanto ela está em andamento. A busca nunca lê nem publica a cópia histórica. Uma leitura parcial não confirma ausência nem permite escolher uma grafia aproximada.

O painel tem uma consulta manual separada para operadores. Uma instrução de leitura em transação de snapshot consulta até 50 mil linhas, mais uma linha de verificação de excesso. Só projeta descrição, saldo, código e EAN autorizados. O prazo total é de 20 segundos. A aba pesquisa e pagina a lista carregada, sem consultar novamente o Firebird. Cada atualização tem sua própria versão monotônica, reservada no PostgreSQL antes de abrir a conexão externa. A publicação revalida o operador, rejeita versões desatualizadas e grava a cópia em `atendeia_tekfarma_estoque_copias` e o evento de auditoria na mesma transação. Falhas, linhas inválidas e excesso preservam a versão anterior. O painel identifica expressamente a última cópia e seu horário. Essa cópia fica disponível mesmo sem acesso ao Firebird e não é usada para vender ou confirmar disponibilidade no WhatsApp.

O ciclo automático inicia no serviço Node após as migrações. Uma janela Redis de 30 minutos por instalação evita leituras automáticas sobrepostas ou repetidas entre réplicas, inclusive na retomada após falha. A publicação reutiliza a mesma validação e transação da consulta manual, com autoria do sistema. A tarefa roda separadamente do processador de mensagens. Na leitura integral, descrições que chegaram com caracteres de substituição podem ser recuperadas pela conversão Windows-1252 em uma nova leitura coerente da visão. Textos que chegaram íntegros mantêm a descrição original. Se a recuperação falhar, a última cópia permanece disponível.

## Configuração no EasyPanel

Use as variáveis `TEKFARMA_*` de `.env.example` no serviço do Atende Farma. O host e a porta são os do Firebird vistos pelo contêiner, e o banco é o alias ou caminho no servidor Windows. Mantenha a senha no ambiente do serviço. Antes de ativar, execute `node /app/scripts/diagnosticar-tekfarma.cjs` no contêiner para conferir a conexão e os nomes das colunas. Confirme com o fornecedor se o saldo representa disponibilidade da filial correta e preencha as colunas correspondentes. Valide com um produto conhecido no Modo teste.

## Alternativas consideradas

- Tratar saldo agregado como lote local exigiria inventar dados para validade e reservas.
- Autorizar vendas pelo Firebird exigiria um contrato transacional do fornecedor para reservar, baixar e conciliar estoque.
