# ADR 0019 — Consulta complementar ao TekFarma

Status: Proposto, pendente de homologação com a Farmácia WE.

## Contexto

O fornecedor disponibilizou `PRODUTO_ONLINE` em Firebird 2.5 para consulta ao estoque. Uma visão de consulta não pode reservar mercadoria nem substituir o saldo por lote mantido na aplicação.

## Decisão

O serviço Atende Farma conecta ao Firebird diretamente pela rede privada. Uma conta dedicada com leitura na visão, uma transação somente leitura e consultas parametrizadas limitam o acesso. O conector não recebe telefone, histórico ou outros dados de contato.

O PostgreSQL continua sendo a fonte para ofertas que podem virar pedidos. A visão externa é consultada se o estoque local não puder ofertar. Nesse caso, o atendente assume a conferência, com um sinal ao cliente somente quando uma única correspondência exata indicar saldo positivo. O resultado externo não entra no contexto de escolha do agente.

## Configuração no EasyPanel

Use as variáveis `TEKFARMA_*` de `.env.example` no serviço do Atende Farma. O host e a porta são os do Firebird vistos pelo contêiner, e o banco é o alias ou caminho no servidor Windows. Mantenha a senha no ambiente do serviço. Antes de ativar, execute `node /app/scripts/diagnosticar-tekfarma.cjs` no contêiner para conferir a conexão e os nomes das colunas. Confirme com o fornecedor se o saldo representa disponibilidade da filial correta e preencha as colunas correspondentes. Valide com um produto conhecido no Modo teste.

## Alternativas consideradas

- Tratar saldo agregado como lote local exigiria inventar dados para validade e reservas.
- Autorizar vendas pelo Firebird exigiria um contrato transacional do fornecedor para reservar, baixar e conciliar estoque.
