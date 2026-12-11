# Atende Aí Farmácia — instruções para agentes IA

> Codex, Cursor, Copilot, Gemini, Claude: leia este arquivo INTEIRO antes de qualquer
> tarefa. Ele é a fonte única das regras. `CLAUDE.md` só importa este arquivo.

## Contexto

CRM de farmácia com WhatsApp, IA, catálogo, estoque por lote e pedidos transacionais. Uma instalação por farmácia, sem dados ou credenciais da base original.

## Stack (fechada — não reabrir sem ADR)

- **Linguagem**: TypeScript strict
- **Framework**: Next.js (App Router, Server Components, Server Actions). Sem API separada.
  O `proxy.ts`/`middleware.ts` **não é fronteira de segurança**: página, action e handler
  conferem sessão por conta própria.
- **ORM**: Drizzle ORM — NUNCA Prisma
- **Banco**: PostgreSQL 16 via Docker, igual em dev, teste e produção — NUNCA SQLite
- **Validação**: Zod (`strictObject`) + regex nos formatos críticos
- **UI**: Tailwind + shadcn/ui
- **Testes**: Vitest + Testing Library
- **Princípios**: SOLID — alta coesão, baixo acoplamento, regra de negócio em um lugar só

Código, comentário, documentação, UI, mensagem de erro e commit em **PT-BR**.

## Ordem de leitura

1. Este arquivo, inteiro
2. `docs/PROJECT_MAP.md` — o que já existe (gerado por `npm run map`; não edite à mão)
3. `docs/regras-negocio.md` — regras do cliente
4. `docs/adr/` — decisões já tomadas e o porquê
5. O arquivo real que você vai alterar (sempre ler antes de editar)

## Regras absolutas

### Banco de dados
1. NUNCA SQLite, em nenhum ambiente. NUNCA Prisma.
2. NUNCA delete físico: `db.delete(`, `tx.delete(`, `.deleteMany(` e `DELETE FROM` reprovam
   no auditor e no pre-commit. Exclusão é `marcaDeExclusao()` (soft delete).
3. TODA tabela tem as 5 colunas de auditoria, sempre por `...colunasAuditoria`
   (`src/lib/db/schema/_compartilhado.ts`): `created_at`, `updated_at`, `deleted_at`,
   `is_deleted`, `modified_by`. Exceção só com marcador escrito e justificado:
   `compliance:append-only` (trilha de auditoria) ou `compliance:framework` (tabela que a
   lib de auth apaga sozinha).
4. NUNCA `timestamp()` cru: todo instante é `instante()` = `timestamptz(3)`. O
   microssegundo do Postgres nunca bate com o milissegundo do `Date` e a trava de colisão
   recusaria toda edição.
5. NUNCA `$onUpdate` em `updated_at` — quem grava `updated_at` é a action.
6. TODA FK com `{ onDelete: "restrict", onUpdate: "restrict" }` explícitos. Nunca cascade.
7. Dinheiro é `dinheiro()` (numeric em modo string). NUNCA `number` para valor monetário.
8. Enum é `text` + `CHECK` com a lista em `schema/_enums.ts`. NUNCA `pgEnum`.
9. Nome de tabela hierárquico e em snake_case: `contratos` → `contratos_lancamentos` →
   `contratos_lancamentos_categorias`.
10. TODA leitura filtra `vivos(tabela)`. TODA edição e exclusão usa
    `travaDeColisao(tabela, id, updatedAtOriginal)` (optimistic locking).
11. Mudança de schema só por migração: `npm run db:generate` + revisar o SQL +
    `npm run db:migrate`. NUNCA `drizzle-kit push`. NUNCA dropar tabela ou banco.

### Código
12. Regra de negócio mora em UM lugar (`src/lib/actions/<entidade>.ts` ou
    `src/lib/<dominio>/`). A tela chama a action; não duplica lógica.
13. TODA Server Action é um POST alcançável direto: começa com `exigirSessao()` +
    `exigirPermissao()` e valida TUDO com Zod, inclusive ids.
14. NUNCA espalhar o corpo da requisição na linha (`{ ...dados }`). Campo a campo.
    Papel, dono, preço e `modified_by` vêm do servidor.
15. Papel e `ativo` são lidos do BANCO a cada requisição — nunca do token.
16. Mutação + auditoria na MESMA transação (`registrarAuditoria(tx, ...)`).
17. Action que muta devolve `Resultado` via `executar()` — erro esperado vira mensagem.
    Em produção o Next esconde a mensagem de qualquer `throw`.
18. Ação crítica na tela (excluir, salvar lançamento financeiro) passa pelo
    `ModalConfirmacaoBlock`: 3 s travado, não fecha por ESC nem clique fora.
19. NUNCA `alert()`, NUNCA `any`, NUNCA erro cru do banco na tela.
20. NUNCA commitar segredo, `.env` ou senha literal — nem em seed, README ou docs.
    Variável nova vai documentada em `.env.example`.

### Estrutura
21. NUNCA criar arquivo na raiz. Use `src/`, `tests/`, `docs/`, `config/`, `scripts/`,
    `templates/`. (Configs que a ferramenta exige na raiz são a exceção.)
22. NUNCA arquivo com mais de 500 linhas — exceto `src/components/ui/` (shadcn vendorizado,
    não se edita).
23. NUNCA `node -e "..."` ou `psql -c "..."` inline no PowerShell com parêntese ou aspas: o
    shell cria na raiz arquivos com o nome do fragmento. Escreva um `.mjs` em `scripts/`.
    Limpeza: `npm run lixo` (simulação) e `node scripts/limpar-lixo-raiz.mjs --aplicar`.
24. NUNCA criar documentação sem pedido. MAS regra de negócio nova vai para
    `docs/regras-negocio.md` e decisão de arquitetura vira ADR em `docs/adr/`.
25. Quando mudar uma regra, mude no código, neste arquivo e no auditor juntos.

## Onde as coisas moram

| O quê | Onde |
| :--- | :--- |
| Conexão única com o banco | `src/lib/db/index.ts` (`db`, tipo `Transacao`) |
| Helpers de coluna | `src/lib/db/schema/_compartilhado.ts` (`instante`, `dinheiro`, `colunasAuditoria`) |
| Enums | `src/lib/db/schema/_enums.ts` (`PAPEIS`, `listaSql`) |
| Tabelas | `src/lib/db/schema/<tabela>.ts`, reexportadas em `schema/index.ts` |
| Soft delete e trava | `src/lib/db/soft-delete.ts` (`vivos`, `travaDeColisao`, `marcaDeExclusao`) |
| Trilha de auditoria | `src/lib/audit/registrar.ts` + tabela `auditoria` (append-only) |
| Sessão | `src/lib/auth/sessao.ts` (`obterSessao`, `exigirSessao`) — conectar a lib de auth |
| Permissão | `src/lib/auth/permissoes.ts` (`temPermissao`, `exigirPermissao`) — matriz em `docs/rbac.md` |
| Resultado de action | `src/lib/acao.ts` (`executar`, `ErroDeNegocio`, `Resultado`) |
| Validadores | `src/lib/validators/<entidade>.ts` |
| Actions | `src/lib/actions/<entidade>.ts` |
| Telas | `src/app/(app)/<rota>/page.tsx` + `_components/` |
| Modal de confirmação | `src/components/modal-confirmacao-block.tsx` |
| Arquivos-ouro | `templates/` (schema, validator, server-action, component, component.test) |
| Skills | `.agents/skills/` (`criar-tabela`, `criar-crud`, `criar-componente`, `repo-docs-sync`, `remove-ai-marks`) |

## Fluxo — funcionalidade nova

1. `npm run map` e leia `docs/PROJECT_MAP.md`: já existe algo parecido?
2. Construa de baixo para cima, copiando o arquivo-ouro de `templates/`:
   tabela (`criar-tabela`) → validador → action (`criar-crud`) → tela (`criar-componente`).
3. Escreva o teste junto — o caminho crítico (bloqueio, permissão, colisão) tem teste.
4. Regra nova em `docs/regras-negocio.md`; decisão nova em `docs/adr/`.
5. `npm run verificar` e `npm run build`. Reporte a saída REAL dos comandos.

## Fluxo — correção de bug

1. Reproduza e leia o estado antes de editar. Confira a trilha (`auditoria`): quem, o quê, quando.
2. Localize a camada: registro "sumiu" → a consulta usa `vivos()`? Edição sobrescreveu
   outra → o `updated_at` original chegou na action? Acesso indevido → `exigirPermissao`
   com o papel certo? Autoria errada → `modified_by` veio da sessão?
3. Corrija a CAUSA: procure todos os chamadores da função e corrija no ponto compartilhado.
4. Escreva o teste que falharia com o bug vivo; depois corrija.
5. `npm run verificar`. Reporte: sintoma × causa, arquivos alterados, saída dos comandos.

## Comandos

```bash
npm run db:up          # sobe o Postgres local (Docker)
npm run db:generate    # gera migração a partir do schema
npm run db:migrate     # aplica migrações
npm run dev            # app local
npm run verificar      # lint + tipos + auditor + trava + testes + drift de docs
npm run build          # build de produção
npm run compliance     # só o auditor
npm run map            # regenera docs/PROJECT_MAP.md
npm run lixo           # lista arquivos-lixo na raiz (simulação)
```

## Git

- `develop` recebe o trabalho (deploy HML); `master` só por merge validado (deploy PRD).
  NUNCA commitar direto na `master`.
- Por solicitação do proprietário, ao concluir e validar alterações neste projeto,
  faça commit e push automaticamente para `develop`, sem pedir nova confirmação.
  Confira a validação do GitHub. A implantação no servidor permanece manual.
- Conventional Commits em PT-BR (`docs/git-commits.md`), sem rodapé de coautoria.
- O pre-commit (`.githooks/pre-commit`) roda o auditor e bloqueia `.env`. Não use
  `--no-verify`. O CI roda tudo de novo.
- NUNCA deploy em PRD sem backup do banco (o pipeline já exige).

## Antes de dizer "pronto"

Rode `docs/definition-of-done.md`. No mínimo:

- [ ] `npm run verificar` verde e `npm run build` passando — com a saída colada no relatório
- [ ] Tabela nova com `...colunasAuditoria`, `instante()`, FK restrict, migração revisada
- [ ] Leitura com `vivos()`; edição e exclusão com `travaDeColisao()`
- [ ] Action com sessão, permissão, Zod, transação e auditoria
- [ ] Ação crítica com `ModalConfirmacaoBlock`
- [ ] Regra de negócio documentada; nenhum segredo exposto

Tarefa que toca login ou conta: siga também `docs/seguranca-login.md`.


## Escopo da farmácia

Compositor compacto tem Documento (PDF/DOCX), Fotos e vídeos (JPG/PNG/WebP, MP4/WebM), Áudio e Figurinha (WebP) no menu +, até 2 MB por arquivo. Emojis inserem no cursor. Microfone cede lugar ao envio quando há conteúdo. Ações de assumir/devolver ficam recolhidas; confirmações desaparecem após quatro segundos e erros permanecem para conferência. Documentos, vídeos e figurinhas usam validação de assinatura, reserva e auditoria da mídia manual.

Envio humano valida somente credenciais Evolution e a instância vinculada, sem exigir IA. Exige sessão e operador ativo. A reserva do envio assume a conversa para o autor por uma hora. Outro responsável com atendimento vigente exige transferência explícita pelo painel. Texto, imagem e áudio compartilham reserva de envio e proteção contra entrega incerta. Mídia até 2 MB é validada por tipo e assinatura, sem URL remota ou armazenamento binário no CRM; histórico guarda marcador/legenda. Gravação exige permissão do microfone da própria origem, para em 60 segundos e oferece prévia antes do envio; libera a captura ao sair. Diagnóstico de canal não envia mensagem nem expõe credenciais.

Dashboard filtra atividade comercial por Hoje, Ontem, 7, 15, 30 dias ou intervalo de até 366 dias, com início inclusivo e fim exclusivo após o último dia em Brasília. Pedidos e pendentes usam criação; vendas, faturamento e ranking usam confirmação; IA usa envio e consultas usam criação. Estoque sempre representa o saldo atual. Servidor valida as datas e a tela descarta respostas de filtros anteriores.

Conversas usam componente compartilhável em duas colunas, com lista, foto ou iniciais, histórico e resposta por actions autenticadas. O cabeçalho mostra um único avatar, o do titular da conversa selecionada. No celular, lista e conversa alternam com botão de voltar. Contatos exibem até 150 registros recentes, com avatar ao lado do nome, sem limitar o cadastro ou ocultar o total. Fotos HTTPS recebidas em eventos autenticados da Evolution atualizam apenas contatos vivos vinculados à instância, com versão e auditoria; cadastro inicial sem foto não apaga imagem existente. LID requer telefone alternativo explícito. Se a foto faltar ou expirar, o Farma consulta o perfil pelo chip e pelo telefone da conversa, com operador autenticado e vínculo vivo. Em Contatos e leads, a recuperação exige conversa do mesmo cadastro e do mesmo telefone. A rota usa ID interno e redireciona somente a CDN HTTPS autorizada, sem baixar imagem, revelar chave ou criar contato. Sem foto acessível, mostra iniciais.

Caixa de entrada ocupa a área abaixo do cabeçalho único, com compositor compacto. Menu de três pontos no cabeçalho permite a gestores apagar somente a conversa selecionada, por confirmação bloqueada de três segundos, versão do schema ativo, exclusão lógica e auditoria transacional. Contatos, mensagens e pedidos são preservados; isso não recolhe mensagens do WhatsApp nem interrompe envio já iniciado. Reserva humana em envio bloqueia exclusão. Eventos antigos, ecos de saída e jobs de IA/follow-up anteriores à exclusão não reabrem atendimento; nova mensagem recebida posterior pode iniciar outra conversa. Consultas históricas de tombstones são restritas à deduplicação e a esse bloqueio.

Contatos têm menu de três pontos com Excluir contato para gestores. Exige confirmação bloqueada de três segundos, versão do schema ativo, autor ativo e auditoria na mesma transação da exclusão lógica. Arquiva logicamente os atendimentos vivos, preservando mensagens, pedidos e eventos; envio humano iniciado impede a exclusão inteira. Recebimento e exclusão compartilham trava por telefone, tomada em ordem nos lotes. Replay e eventos anteriores à exclusão são descartados antes de criar contatos. Mensagem posterior pode criar novo contato e novo atendimento, sem transferir elegibilidade de campanha do cadastro antigo. Agendamentos individuais independentes e pedidos não são cancelados.

Pedido no WhatsApp não expõe número interno ou prazo de reserva. Confirma itens, pergunta acréscimos e só depois pergunta pagamento em balão separado. Acréscimos atualizam o mesmo pedido, revalidam preços/saldo, liberam reserva anterior e exigem nova confirmação. Preferência Pix/dinheiro/cartão e troco são eventos auditados do pedido. Confirmação de pagamento, venda e baixa seguem suas próprias etapas. Pix real usa apenas FARMACIA_PIX_CHAVE e o nome configurado em FARMACIA_PIX_RECEBEDOR. Pedir explicitamente a chave CNPJ já configurada com recebedor devolve três balões com CNPJ formatado, tipo e nome, sem alterar o pedido. Escolher Pix como forma de pagamento mantém valor e comprovante do fluxo de pagamento. Sem chave, o fluxo de demonstração usa 99999999 com instrução para não transferir. Dinheiro e cartão são combinados para entrega, com troco e maquininha registrados.

O cabeçalho da conversa mostra o estado da IA consultado no servidor. Considera atendimento humano no PostgreSQL, configuração do chip, sinal do processador e pausa do Redis. Falha na leitura não indica IA ativa. Nenhum JID interno, ID de atendente ou dado de configuração é exposto para exibir o selo.

O sino do cabeçalho ativa avisos por aba para novos pedidos gravados, solicitações TekFarma encaminhadas e conversas que o agente encaminhou à equipe e ainda estão pendentes. A consulta exige operador ativo, retorna só tipo e identificador sem cache e considera eventos recentes. A primeira leitura ignora o histórico. Leituras seguintes deduplicam os eventos, agrupam ocorrências do mesmo tipo e usam sons distintos acompanhados de aviso visual acessível. Pausa manual ou tomada humana não gera aviso. Desativar, sair do painel ou perder a autorização encerra a consulta e libera o áudio.

Débora da Farmácia WE faz a recepção. Assuntos fora do atendimento comercial passam para a equipe com aviso no WhatsApp e pausa persistente. O primeiro contato direto recebe a recepção em balão separado. A fila de aviso nasce junto da mudança para pendente, com vínculo à origem e auditoria. Usa exclusivamente o próprio telefone confirmado pela Evolution para o chip da conversa. A mensagem interna inclui telefone de origem e referência da conversa; histórico, produtos e dados de entrega ficam no painel. Em Modo teste, apenas origens autorizadas podem acionar o autoaviso. Resultado incerto não é reenviado e falha no aviso não remove a pendência interna.

Ao receber uma foto de cliente, com ou sem legenda, o webhook deixa a conversa pendente para a equipe na transação da mensagem e da auditoria, inclusive fora do expediente ou com a IA desativada. A fila vincula o aviso à foto recebida. A foto não dispara resposta ao cliente ou leitura automática. Se a equipe já estiver atendendo ou a conversa já estiver encaminhada, o anexo entra no histórico sem duplicar aviso ou mudar o responsável. Fotos registradas como comprovante Pix seguem o fluxo do pedido. O aviso por WhatsApp ao chip da farmácia continua sujeito ao Modo teste.

No atendimento ativo, o servidor interpreta disponibilidade, preço, total, inclusão, edição e fechamento antes de acionar o catálogo. A busca recebe termos nominais com atributos preservados e quantidades separadas. O fallback valida o termo na fala atual. Perguntas de preço unitário ou total e pedidos explícitos para falar com alguém da equipe enviam “Um momento, estou transferindo o seu atendimento.” após registrar o encaminhamento. A cotação conserva os itens e a etapa do pedido. Todo encaminhamento automático guarda um aviso por mensagem de origem, na transação da pausa e da auditoria. O aviso ao próprio número confirmado do chip identifica nome e telefone do cliente, com “Cliente quer saber o valor.” quando for cotação. Falhas de atendimento que precisam da equipe também entram nessa fila. “Certo” ou “ok” na coleta assistida apenas reapresentam o dado pendente.

Perguntas sobre o horário da Farmácia WE recebem as faixas de segunda a sábado, das 7h às 22h, e de domingos e feriados, das 8h às 20h. Perguntas diretas são resolvidas no servidor e a classificação `horario_atendimento` atende variações de linguagem com a mesma resposta. Quando o worker começa a responder fora do expediente de Brasília, informa que a farmácia está fechada e diz a hora da próxima abertura. Usa o calendário federal recorrente e as datas locais configuradas em `FARMACIA_FERIADOS_LOCAIS`. O aviso respeita Modo teste e pausas e usa o checkpoint e o registro de envio existentes. Preserva a etapa comercial e o histórico da conversa e não inicia consulta, transferência ou follow-up. Perguntas sobre horários de entrega continuam no fluxo do pedido durante o expediente.

O Modo teste restringe respostas da IA e follow-ups ao único telefone configurado pelo super administrador. O worker revalida o destinatário antes das saídas e encerra pendências bloqueadas ao processá-las, sem reenvio. A caixa indica IA desativada para os outros números; mensagens recebidas, atendimento humano, campanhas e agendamentos individuais continuam independentes. Nunca versionar o número real de teste.

Textos recebidos no WhatsApp na mesma conversa formam uma única solicitação após oito segundos de silêncio, medidos pela chegada à fila. Cada novo texto dentro da janela estende a espera, que não segura a lease e não bloqueia outros contatos. O Redis reserva o texto reunido antes de interpretar e arquiva os eventos agrupados na mesma operação. A resposta preserva a origem real mais recente. Pausas e exclusões são verificadas nos textos reunidos. Áudio e demais mídias seguem seus próprios fluxos.

Os três pontos do compositor têm Pausar IA, Devolver à IA e Assumir conversa. Pausar IA bloqueia respostas e follow-ups indefinidamente, inclusive consulta de chave Pix, com autorização atual, versão e auditoria transacional. Assumir conversa ou enviar pelo painel inicia uma hora de atendimento humano. Uma nova mensagem do cliente durante esse atendimento ou um envio do atendente atualiza o prazo. A expiração libera a IA quando não há pausa persistente ou encaminhamento pendente. Devolver à IA encerra a tomada, limpa a pausa manual e invalida pausas Redis anteriores à retomada, inclusive por LID. Mensagens já cobertas pela pausa e ecos de saída não reiniciam o atendimento.

Consultas nunca alteram o pedido. A IA só pode gravar item quando a mensagem atual identifica o produto e a quantidade sem ambiguidade. Quantidade informada ajusta o item no pedido aberto, e só solicitação explícita de acréscimo soma. Uma resposta curta como “1 só” para uma apresentação escolhida anota a quantidade e inicia a revisão, sem nova consulta conversacional. Se o cliente avisou que vai querer outro produto, anota a quantidade do atual e mantém o pedido aberto. A lista de todos os itens e quantidades deve ser confirmada explicitamente antes de pedir, um por vez, endereço, destinatário e forma de pagamento. Recusar o resumo abre revisão. A correção conserva o pedido, recalcula o total, libera reserva antiga e pede nova confirmação.

Na fala de compra, “também” marca a inclusão e sai do termo pesquisado. Uma lista como “quero Tilemax e dipirona” consulta até quatro nomes separadamente num único checkpoint. Uma associação cadastrada no catálogo local tem prioridade sobre a divisão do nome. A inclusão só grava quando a apresentação e a quantidade estão determinadas. “Só quero” na montagem resolve os termos no próprio carrinho. Ambiguidade pede escolha antes da alteração, que preserva preços e quantidades das linhas mantidas, invalida a confirmação anterior quando há edição e exige nova conferência. As alterações locais são auditadas e usam exclusão lógica. Na compra assistida, a origem autentica a decisão e o servidor guarda as referências privadas do catálogo quando fornecidas.

Escolha nominal de produto já identificado reaproveita o resumo do pedido da própria conversa. Repetir produto ou quantidade de pedido pago apenas consulta itens, valores e andamento. Nova escolha inequívoca sem quantidade informa o preço atual e pede só quantas embalagens; resposta curta usa a última oferta com pergunta explícita de quantidade e uma única apresentação reconhecível. Balão “Pedido registrado” exige commit prévio. A lista visível de Pedidos atualiza com intervalo de três segundos após cada consulta, sem sobrepor consultas automáticas, e ao voltar à aba, preservando os filtros.

No pagamento de um pedido, Pix envia a chave isolada para copiar, o total do banco e o pedido de comprovante em três balões. Para chave do tipo CNPJ, envia o valor sem pontuação e identifica o tipo e o recebedor configurado no balão do comprovante. Cartão avisa sobre maquininha e preparação. Dinheiro pede troco e valor quando necessário; a confirmação gera aviso interno na Caixa de entrada enquanto o pagamento está pendente. Na etapa de entrega, o agente consulta o endereço já gravado no pedido da própria conversa. Pede endereço somente se faltar, com uma linha para cada campo na ordem rua, número, bairro e complemento se houver, e termina com a orientação de enviar nessa ordem. Depois pede o nome de quem receberá o remédio. Trocas de forma de pagamento preservam esses dados e apenas a próxima informação pendente é pedida. Endereço, nome do destinatário e recebimento de comprovante são eventos auditados do pedido e não alteram cadastro do contato nem saldo.

Em Pedidos, a coluna Pagamento deriva a forma e a situação dos eventos auditados. O webhook vincula imagem ou documento recebido ao Pix do único pedido elegível da conversa na mesma transação da mensagem, inclusive com IA pausada. O comprovante da etapa atual marca “Pago” automaticamente, mantém o pedido em andamento e bloqueia alterações de forma ou itens. É um registro baseado no comprovante, sem integração bancária nem etapa de confirmação de Pix pelo gerente. Para Pix, cartão e dinheiro, a baixa e a conclusão acontecem juntas na confirmação humana da entrega. Cartão e dinheiro exigem registro do recebimento. A confirmação usa versão do pedido, preserva conferência farmacêutica e recompõe reserva vencida somente se houver saldo elegível pelo preço do pedido. Pedidos legados sem forma registrada mantêm o fluxo anterior.

Pedido explícito de maquininha na etapa de pagamento equivale a cartão na entrega. Se cartão já foi registrado, a resposta só informa a preferência gravada. Com a entrega registrada, “ok” e “só quero esse mesmo” não reabrem itens nem revalidam reserva. Só alterações efetivas de itens invalidam a finalização anterior. Tentativa real de concluir ou mudar pagamento sem reserva válida orienta a equipe a conferir o estoque e mantém os dados do pedido.

O aviso de que a equipe vai dar continuidade ao pedido encaminha a conversa assim que o WhatsApp aceita o último balão. A gravação da resposta, a pausa persistente e a auditoria usam a mesma transação e a conversa da mensagem de origem. A fila humana sinaliza a conversa pendente, preservando o setor e um eventual responsável. O worker cancela o follow-up e não agenda outro para esse envio. Falhas após a aceitação retomam o registro sem reenvio nem nova pausa depois da devolução à IA. A entrega, o pedido e a baixa continuam nos fluxos existentes.

Página Pedidos filtra busca e criação no servidor, em Brasília, antes da paginação. Indicadores são reais para busca/período e independem do filtro de status da tabela; em andamento reúne etapas diferentes de concluído/cancelado. Nenhum crescimento é simulado. Detalhes e ações preservados; contrato legado sem período permanece completo. Identificação histórica de contatos excluídos é conservada nos pedidos, e a tela ignora respostas antigas de filtros.

Instalação isolada por farmácia. Reutilizar o schema ativo e a conexão postgres-js, não os modelos de referência de usuários/auditoria. Regras clínicas e comerciais de outros projetos não se aplicam. Histórico de migrações herdado é imutável; não importar dados, prompts ou credenciais da aplicação original. Novos módulos usam src/lib/farmacia. Valores e disponibilidade vêm do PostgreSQL; somente humano autorizado confirma a venda; somente farmacêutico habilitado confere receitas. Toda mutação de estoque toma a trava transacional antes das linhas. Movimentações e eventos são históricos e não podem ser removidos pela aplicação.

Consulte docs/adr/0014-farmacia.md e docs/regras-negocio.md. PostgreSQL 16 real é obrigatório para teste de concorrência; PGlite é apenas validação complementar.

O interpretador da farmácia deve receber o prompt salvo do chatbot da instância e manter o contrato de operações estritas: uma chamada de atender_farmacia, sem SQL ou resposta comercial livre. O modelo de prompt Atende Aí Pharma só é carregado por ação explícita e não substitui automaticamente configurações existentes. Preço e disponibilidade de cada resposta vêm da consulta atual ao PostgreSQL. Atendimento se identifica como Farmácia WE, preserva a persona e desativa pergunta de nome e aberturas antigas em tempo de execução, sem regravar o chatbot. A extração de nomes espontâneos continua ativa.

Respostas confirmadas da IA são registradas com texto e ID em transação auditada, sem depender do eco da Evolution; a identidade da mensagem recebida fixa a conversa de origem, sem transferir resposta tardia para outro atendimento. Repetição não duplica nem reabre atendimento excluído/encerrado. Áudios recebidos e enviados usam player nativo sem reprodução automática. Rota autenticada revalida operador ativo e registros vivos, recupera por ID na instância configurada, limita a 10 MB e valida MIME, assinatura e base64. Não aceita URL da mídia, não expõe credenciais, não armazena binário e não permite cache; exclusão ou revogação durante a recuperação impede a reprodução. Mídia expirada informa indisponibilidade, sem reenvio.

Histórico mostra fotos, GIFs e figurinhas, reproduz vídeos sob demanda e permite baixar documentos compatíveis nos dois sentidos. Mídia é obtida por ID interno, até 10 MB, sem URL fornecida pelo navegador, armazenamento ou cache. O servidor exige operador ativo, registros vivos, o chip vinculado e formato/assinatura válidos, e revalida o vínculo antes de devolver os dados. O atendente pode pedir a leitura local de texto de fotos ou figurinhas, de até 5 MB, na mesma origem. O OCR é temporário, revalida o vínculo ao terminar e não alimenta o agente ou decisões de pagamento, conferência de receitas ou estoque.

Cadastro rápido mantém os detalhes opcionais recolhidos e gera SKU se vazio. Importação Excel cadastra somente novos produtos, até 200 linhas por arquivo de 2 MB, com prévia e confirmação bloqueada por três segundos. Exige classificação de receita explícita, lote e validade quando aplicável. Validação, autorização, trava de estoque, gravação e auditoria compartilham uma única transação; erro desfaz todo o arquivo e repetição da mesma confirmação não duplica saldo. Não atualiza cadastro existente nem importa fórmulas.

Estoque sempre em A–Z pelo nome normalizado, sem distinguir caixa ou acentos portugueses. Ordenação no PostgreSQL antes da paginação, com concentração, apresentação, SKU e ID como desempates estáveis. Nenhum parâmetro de quantidade ou sequência de cadastro pode sobrepor a ordem alfabética; a tela informa essa ordem fixa.

Painel do estoque usa contadores globais atuais e variação líquida diária de movimentos auditados em Brasília (7/15/30 dias), sem saldo histórico ou percentuais simulados. Recomendações filtram a lista, sem mutações. Paginação permite 10/20/40, mantendo 40 no contrato legado. Lixeira visual é Inativar: confirmação bloqueada e edição existente, com versão, autorização e auditoria, preservando cadastro e histórico.

Oferta no WhatsApp consulta primeiro as apresentações disponíveis, antes da paginação, e só registra no contexto as opções efetivamente oferecidas. Consulta específica preserva concentração e apresentação. Números de uma consulta composta não podem coincidir com trechos de SKU/EAN. Oferta local informa identificação e preço, sem lotes nem saldo interno. A oferta com várias apresentações separa a abertura, a lista numerada e a pergunta de escolha em três balões e mantém a IA ativa. Frente à lista, “2”, “opção 2”, “quero a dipirona 2” e nome com dose selecionam somente apresentações exibidas e inequívocas. Consultas e escolhas aceitam dose sem unidade e miligramas por extenso. A unidade explícita deve coincidir com a cadastrada. Se mais de uma apresentação corresponder, o agente mostra só essas opções com a numeração original. Após selecionar a apresentação, número simples informa quantidade.

Uma oferta confirmada agenda um único lembrete após cinco minutos sem resposta, com vencimento contado do aceite da última saída. A fila real de follow-ups registra a origem e permite cancelamento na central. Atividade mais recente na conversa cancela o lembrete e um evento já em fila impede a reserva. Valide resposta persistida, Modo teste, expediente, configuração, origem viva e pausa imediatamente antes de enviar. A mensagem de lembrete mantém a oferta selecionável. Entrega incerta jamais repete o envio. Falta, transferência e avisos de fechamento ficam fora deste acompanhamento.

Consultas de produto enviam “Um momento, vou consultar o estoque.”, aguardam no mínimo 15 segundos em checkpoint persistente, enviam “Consultando…” e consultam o estoque atual. Não ocupam a lease com sleep nem bloqueiam outros contatos. Falta comprovada informa “Infelizmente não temos [produto].” e “Gostaria de consultar outra opção?” em balões separados. Falha ou ambiguidade na primeira consulta geram encaminhamento silencioso, com notificação interna na caixa, auditoria e pausa persistente até devolução à IA. Avisos antigos preservam os checkpoints e a oferta atual. Cada balão respeita pausa/exclusão, registra ID e nunca repete entrega incerta. Falha de banco não vira falta de estoque e não se anuncia preço de produto sem saldo ou inativo.

Consultas adicionais após oferta reconhecida no histórico ou com pedido aberto enviam só “Consultando…”, sem repetir aviso nem espera inicial. O texto usa apenas o nome da consulta atual. Com falta comprovada, o agente mantém a conversa aberta e pergunta se o cliente quer consultar outra opção. Se a leitura falhar sem oferecer nenhum produto, encaminha à equipe e mantém os itens já registrados. Se o cliente confirmar sem nomear o produto, a IA pergunta qual deseja consultar. Sugestões antigas pendentes são substituídas antes do envio.

TekFarma é fonte complementar opcional de consulta no EasyPanel. Só consulta `PRODUTO_ONLINE`, com conta dedicada, rede privada, parâmetros e transação somente leitura. Sem oferta local, o servidor busca pelo nome informado e usa descrições reais das apresentações compatíveis com saldo positivo. Busca nominal compara o nome completo no início da descrição e exclui associações não solicitadas. Código, dose e forma explícitos permanecem exatos. O agente informa o produto e a concentração em linguagem natural, lista até oito descrições distintas e indica se houver mais. Preços, códigos e saldo interno ficam fora da resposta. Quando a leitura comprova a falta, o agente informa que não tem o produto solicitado. Sem confirmação, a primeira consulta encaminha em silêncio e, durante compra em aberto, o agente informa que não conseguiu confirmar a disponibilidade e conserva os itens já registrados. O diagnóstico no contêiner mostra somente nomes de colunas, sem dados ou segredos.

Na compra assistida com oferta TekFarma, só apresentação e quantidade escolhidas passam aos itens, sem criar preço, reserva, cobrança ou baixa. Ofertas positivas anteriores ficam separadas dos itens e podem ser retomadas, incluídas ou dispensadas antes da lista final. A solicitação persiste por conversa, com mensagem de origem, versão e auditoria transacional. O aceite explícito da lista atual antecede a coleta de endereço, destinatário e preferência de pagamento. Na etapa de pagamento, escolher Pix envia a chave CNPJ configurada, o tipo e o recebedor em três balões. Sem a configuração completa, a equipe orienta o pagamento. Após a confirmação de envio da última mensagem, encaminha e pausa na caixa de entrada para a equipe conferir preço e disponibilidade final. Respostas incertas nunca são repetidas automaticamente. Pedido transacional, preços, lotes e reservas permanecem no PostgreSQL e conservam os controles atuais de pagamento e entrega.

As solicitações encaminhadas do WhatsApp aparecem em Pedidos, inclusive as anteriores à migração. Nascem como Pedido a concluir e permitem atualizar manualmente para A finalizar, Enviado e Pedido finalizado. Ao finalizar, escolhe-se Entregue, Recebido ou Devolvido. A atualização exige operador ativo, versão e auditoria transacional. O desfecho se refere à entrega e não confirma pagamento, venda, reserva ou baixa de estoque. Data do encaminhamento é preservada em revisões e reentregas do WhatsApp.

Na busca nominal do TekFarma, a visão atual fornece candidatos por nome inteiro no início da descrição ou após o separador editorial ` - `, sem distinguir maiúsculas e acentos. Desconsidere o hífen inicial e reconheça apresentação e embalagem mesmo sem concentração. A anotação final `/ OUT <nome> / ( ND )` só sai quando repete o nome completo pesquisado. Preserve as restrições de público e de associações. Sem correspondência nominal exata, um nome de uma palavra com 7 a 38 letras pode ser reconhecido com uma única edição de letra quando apenas um nome cadastrado é compatível. Se a conversão de texto do Firebird falhar, recupere a busca com uma leitura ao vivo limitada, preservando o UTF-8 válido e decodificando em Windows-1252 somente as descrições corrompidas. Compartilhe apenas a recuperação em andamento, sem usar ou publicar a cópia histórica. Uma leitura parcial pode comprovar saldo de uma apresentação nominal válida, mas não ausência ou unicidade de grafia. Código, concentração e forma informados não têm aproximação. “E <nome>?” continua uma consulta já em andamento.

No painel Estoque, operadores podem consultar toda a visão `PRODUTO_ONLINE` em uma leitura somente leitura e abrir a última cópia completa guardada no PostgreSQL. Pesquisa e paginação usam a lista carregada. A origem e a data/hora indicam quando os dados são históricos. Falha, limite excedido, linha inválida ou versão anterior não substituem a cópia. Publicação revalida o operador e grava versão, cópia e auditoria na mesma transação. Essa cópia é exclusiva da consulta humana e não alimenta ofertas, pedidos, reservas ou baixas.

A atualização automática do TekFarma roda no servidor enquanto a integração está ativa, em ciclo separado das mensagens, com uma tentativa por instalação a cada 30 minutos protegida pelo Redis. A cópia só avança ao publicar uma leitura completa e auditada com autoria do sistema. Conversão de descrição legada preserva texto já íntegro. Uma saudação curta antes de uma pergunta clara sobre estoque não impede a busca por nome.

Campanhas só selecionam números com mensagem recebida no chip escolhido, correlacionando telefone exato da conversa e contato vivo. Telefone é fixado no destinatário e revalidado antes de cada parte enviada; editar cadastro não transfere autorização. Rascunho não envia; início exige confirmação. Anexos JPG/PNG, MP3/OGG e PDF até 2 MB validam assinatura. Fila PostgreSQL tem versões, auditoria, trava por chip e intervalo configurável de 5 a 3.600 segundos por campanha (padrão 10). Reservas históricas, inclusive na lixeira, mantêm a espera do chip sem expor conteúdo; entrega incerta nunca é reenviada automaticamente. Cancelar não interrompe reservas iniciadas. Acesso administrativo somente.

Central unifica individuais existentes, campanhas iniciadas e jobs reais de follow-up, sem inventar etapas futuras. Horários de campanhas são previsões. Cancelamento/lixeira alteram a fila real, destinatário individual não afeta os demais e cancelar follow-up encerra o ciclo atual. Restauração é só visual, sem reativar envio. Seleção de todos considera todo o filtro e confirma quantidade elegível; operações divididas em até 5.000 registros informam falhas parciais e resultados sem confirmação. Consulta de lixeira inclui removidos explicitamente, sem mudar os processadores. Redis usa a trava do agente, CAS e Lua para remover job/fila, arquivar e auditar atomicamente; intenção SQL é separada conforme ADR 0017. Arquivo/auditoria não expiram. Redis indisponível sinaliza lista parcial e impede operações sobre todo o filtro. Testes não disparam para contatos reais.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
