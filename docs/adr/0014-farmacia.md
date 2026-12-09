# ADR 0014 — Farmácia com estoque transacional

Status: aceito após aprovação do usuário.

Reutilizar Next App Router, React, TypeScript, Drizzle/postgres-js, Evolution, Redis, login, CRM e visual. Não importar .env, banco ou prompt clínico. Sem Prisma, SQLite ou API separada.

## Decisões

- Implantação isolada por farmácia. Schema herdado não tem tenant; multiempresa compartilhada exige projeto futuro.
- Schema ativo: src/lib/db/schema.ts. Novas tabelas em src/lib/db/schema/farmacia.ts. Migração aditiva; modelos de referência não substituem identidade existente.
- Domínio src/lib/farmacia compartilhado por actions, HTTP e worker. Papel e ativo relidos no banco. Ator sistema limitado às operações comerciais permitidas.
- Advisory lock transacional por instalação antes de travas de linha. Serializa escrita de estoque/pedidos: menor paralelismo em troca de ordem consistente nas alocações de vários produtos.
- FEFO, reservas expirantes, movimentos e eventos. Disponibilidade calculada; sem coluna duplicada mutável. Dinheiro string/BigInt.
- Sem gateway: Pix é registrado como pago no recebimento do comprovante. Cartão e dinheiro são registrados pelo gerente na entrega. Texto livre e reserva não registram pagamento.
- Conferência farmacêutica é capacidade adicional, independente do papel de gerente.
- Modelo usa função estrita; servidor redige fatos comerciais. tool_choice nomeado, strict e parallel_tool_calls=false seguem [documentação oficial](https://developers.openai.com/api/docs/guides/function-calling).
- Devolução entregue vai para quarentena bloqueada. Sem reembolso ou liberação sanitária automática.
- Oportunidade acompanha venda/cancelamento; fechamento manual avulso bloqueado.
- Preferência de pagamento e etapa comercial do WhatsApp usam eventos auditados existentes, sem nova tabela ou status financeiro. O contexto é reconstruído pelo pedido da conversa; eventos recebem instantes crescentes por pedido sob a trava transacional para desempatar operações no mesmo milissegundo. Acréscimos reaproveitam a validação do cadastro de pedido e uma chave com assinatura dos itens, sem duplicar o pedido ou aceitar a mesma operação com outros dados.
- Recebimento de anexo durante pagamento Pix, endereço de entrega e nome do destinatário usam os mesmos eventos auditados. O estado da entrega é consultado por pedido, independente do evento mais recente de pagamento, para preservar endereço e destinatário nas mudanças de forma de pagamento. A Caixa de entrada lê a última etapa de pagamento válida para sinalizar troco e comprovante aos atendentes sem assumir a conversa pela equipe.
- A prova recebida é persistida pelo webhook autenticado no mesmo commit da mensagem. O evento `comprovante_pix` da etapa atual marca a coluna Pagamento como “Pago” e mantém o pedido aberto para entrega. Registros históricos de `pix_conferido` continuam válidos. A ação `entregar` usa a versão do pedido e revalida os lotes antes de confirmar a venda, baixar o estoque e concluir a entrega atomicamente. `confirmado_em` continua representando a confirmação da venda para o CRM e o dashboard. Pedidos já baixados e pedidos legados sem forma de pagamento preservam as transições anteriores.
- A action `alterarPausaAtendimento` valida operador e versão da conversa e grava a pausa do compositor em campos separados da atribuição humana. A retomada grava o horário no PostgreSQL. Worker e painel comparam esse horário à origem da pausa temporária no Redis, sem alterar as chaves de outros atendimentos ou depender de transação entre PostgreSQL e Redis.
- O aviso final de continuidade da entrega é sinalizado pelo gerador, e o worker guarda o ID aceito pela Evolution no checkpoint antes de registrar a resposta. O registro do último balão e o encaminhamento auditado para a fila humana compartilham a transação do histórico. O checkpoint retoma a finalização mesmo se a pausa já estiver ativa, cancela o follow-up e não repete o WhatsApp. A deduplicação do ID impede reaplicar o encaminhamento após devolução à IA.
- Tema da base, modal de três segundos, erro explícito e atualização de dez segundos. Prévia clínica indisponível.
- Consulta de estoque usa checkpoint retomável no Redis para aviso, prazo, consulta e resultado. Falta comprovada informa o produto solicitado e pergunta se a pessoa quer consultar outra opção. Uma primeira consulta sem confirmação técnica usa a conversa como fila humana, com auditoria transacional e pausa dos follow-ups. Envios confirmados são preservados durante a retomada.
- Para assuntos fora da farmácia, o processador reserva as respostas de recepção e encaminhamento no checkpoint de mensagens. A pausa persistente e o item em `atendeia_atendimento_avisos` compartilham uma transação e uma origem de webhook validada, de modo que o aviso ao cliente pode falhar sem perder a pendência interna. A fila reserva cada tentativa antes da chamada e confere a titularidade do chip pela Evolution. O envio ao próprio chip tem somente o telefone de origem e a referência da conversa, usa o canal que recebeu a mensagem e respeita a origem de teste. A pendência no painel independe da entrega do alerta e permanece com a equipe até a retomada explícita.
- Consulta adicional usa a referência à última oferta ou ao pedido para encurtar o fluxo. A resposta cita apenas o item consultado, preserva o pedido e distingue falha de consulta de falta confirmada. Checkpoints anteriores continuam compatíveis e não repetem envios incertos.

## Limites

Sem gateway, conciliação bancária de Pix, emissão fiscal, SNGPC, validação externa de CRF, importação de catálogo, busca vetorial externa ou tenant compartilhado. Novo deploy exige infraestrutura própria e homologação dos provedores.

PGlite é teste complementar SQL. Concorrência precisa de PostgreSQL 16 real com duas conexões disputando a última unidade e repetindo confirmação.
