"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { alterarAndamentoSolicitacao, listarSolicitacoesCompra } from "@/lib/actions/compras-assistidas";
import {
  DESFECHOS_SOLICITACAO, STATUS_ATENDIMENTO_SOLICITACAO, TAMANHO_PAGINA_SOLICITACOES,
  rotulosDesfechoSolicitacao, rotulosStatusSolicitacao, type SolicitacaoCompraLista,
} from "@/lib/farmacia/compra-assistida/andamento";
import { periodoFarmacia, type AtalhoPeriodo } from "@/lib/farmacia/periodo";
import { useAtualizacaoPedidos } from "./comum";
import { EstoqueIcone } from "./estoque-icone";

type Status = SolicitacaoCompraLista["status"];
type Desfecho = NonNullable<SolicitacaoCompraLista["desfecho"]>;
const formasPagamento = { pix: "Pix", cartao: "Cartão", dinheiro: "Dinheiro" };
const periodos = [["", "Todo o período"], ["hoje", "Hoje"], ["ontem", "Ontem"], ["7dias", "Últimos 7 dias"], ["15dias", "Últimos 15 dias"], ["30dias", "Últimos 30 dias"]] as const;
const formatoData = { timeZone: "America/Sao_Paulo" };

function StatusDaSolicitacao({ solicitacao }: { solicitacao: SolicitacaoCompraLista }) {
  const desfecho = solicitacao.desfecho;
  const concluida = solicitacao.status === "finalizado";
  const cor = desfecho === "devolvido" ? "cancelado" : concluida ? "concluido" : "andamento";
  return <>
    <span className={`pedidos-status ${cor}`}>{desfecho ? rotulosDesfechoSolicitacao[desfecho] : rotulosStatusSolicitacao[solicitacao.status]}</span>
    {desfecho && <small>{rotulosStatusSolicitacao[solicitacao.status]}</small>}
  </>;
}

function DetalhesSolicitacao({ solicitacao, fechar, aoSalvar }: {
  solicitacao: SolicitacaoCompraLista;
  fechar: () => void;
  aoSalvar: () => void;
}) {
  const [status, definirStatus] = useState<Status>(solicitacao.status);
  const [desfecho, definirDesfecho] = useState<Desfecho | "">(solicitacao.desfecho ?? "");
  const [salvando, definirSalvando] = useState(false);
  const [erro, definirErro] = useState("");
  const titulo = useRef<HTMLHeadingElement>(null);
  const mudou = status !== solicitacao.status || (status === "finalizado" && desfecho !== solicitacao.desfecho);

  useEffect(() => { titulo.current?.focus(); }, []);

  async function salvar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (salvando || !mudou || (status === "finalizado" && !desfecho)) return;
    definirErro("");
    definirSalvando(true);
    try {
      const resultado = await alterarAndamentoSolicitacao({
        id: solicitacao.id, atualizadoEm: solicitacao.atualizadoEm, status,
        ...(status === "finalizado" && desfecho ? { desfecho } : {}),
      });
      if (!resultado.ok) {
        definirErro(resultado.erro);
        return;
      }
      aoSalvar();
    } catch {
      definirErro("Não foi possível atualizar o status. Atualize a lista antes de tentar de novo.");
    } finally {
      definirSalvando(false);
    }
  }

  return <section className="panel solicitacao-detalhes" id="solicitacao-detalhes" aria-labelledby="solicitacao-titulo">
    <div className="farmacia-toolbar">
      <h3 ref={titulo} tabIndex={-1} id="solicitacao-titulo">Solicitação de {solicitacao.cliente}</h3>
      <button type="button" className="secondary" onClick={fechar} disabled={salvando}>Fechar detalhes</button>
    </div>
    <dl className="solicitacao-dados">
      <div><dt>Telefone</dt><dd>{solicitacao.telefone ?? "Não informado"}</dd></div>
      <div><dt>Endereço de entrega</dt><dd>{solicitacao.endereco}</dd></div>
      <div><dt>Quem vai receber</dt><dd>{solicitacao.destinatario}</dd></div>
      <div><dt>Preferência de pagamento</dt><dd>{formasPagamento[solicitacao.formaPagamento]}</dd></div>
      <div><dt>Registrada em</dt><dd><time dateTime={solicitacao.data}>{new Date(solicitacao.data).toLocaleString("pt-BR", formatoData)}</time></dd></div>
    </dl>
    <ul aria-label="Itens da solicitação">
      {solicitacao.itens.map(item => <li key={item.descricao}>{item.quantidade} × {item.descricao}</li>)}
    </ul>
    <form className="farmacia-fields solicitacao-form" onSubmit={e => void salvar(e)} aria-label="Atualizar andamento" aria-busy={salvando}>
      <label>Etapa do pedido
        <select value={status} disabled={salvando} onChange={e => {
          const proximo = STATUS_ATENDIMENTO_SOLICITACAO.find(valor => valor === e.target.value);
          if (proximo) definirStatus(proximo);
        }}>
          {STATUS_ATENDIMENTO_SOLICITACAO.map(valor => <option key={valor} value={valor}>{rotulosStatusSolicitacao[valor]}</option>)}
        </select>
      </label>
      {status === "finalizado" && <label>Resultado da entrega
        <select value={desfecho} required disabled={salvando} onChange={e => definirDesfecho(DESFECHOS_SOLICITACAO.find(valor => valor === e.target.value) ?? "")}>
          <option value="">Selecione o resultado</option>
          {DESFECHOS_SOLICITACAO.map(valor => <option key={valor} value={valor}>{rotulosDesfechoSolicitacao[valor]}</option>)}
        </select>
      </label>}
      <button type="submit" className="primary" disabled={salvando || !mudou || (status === "finalizado" && !desfecho)}>{salvando ? "Salvando…" : "Salvar status"}</button>
      {erro && <p className="solicitacao-erro" role="alert">{erro}</p>}
    </form>
  </section>;
}

export function SolicitacoesWhatsApp() {
  const [dados, definirDados] = useState<{ solicitacoes: SolicitacaoCompraLista[]; total: number } | null>(null);
  const [termo, definirTermo] = useState("");
  const [status, definirStatus] = useState<Status | "">("");
  const [periodo, definirPeriodo] = useState<AtalhoPeriodo | "">("");
  const [pagina, definirPagina] = useState(1);
  const [aberta, definirAberta] = useState<SolicitacaoCompraLista | null>(null);
  const [erro, definirErro] = useState("");
  const [sucesso, definirSucesso] = useState("");
  const versao = useRef(0);
  const inicio = useRef<HTMLHeadingElement>(null);
  const botaoAbertura = useRef<HTMLButtonElement>(null);
  const detalheAtual = useRef<SolicitacaoCompraLista | null>(null);
  const invalidar = useCallback(() => { versao.current++; }, []);

  const carregar = useCallback(async () => {
    const atual = ++versao.current;
    try {
      const resultado = await listarSolicitacoesCompra({ termo, status, pagina, periodo: periodo ? periodoFarmacia(periodo) : null });
      if (atual !== versao.current) return;
      if (resultado.ok) {
        const ultimaPagina = Math.max(1, Math.ceil(resultado.dados.total / TAMANHO_PAGINA_SOLICITACOES));
        if (pagina > ultimaPagina) {
          definirDados(null);
          definirPagina(ultimaPagina);
          return;
        }
        definirDados(resultado.dados);
        definirErro("");
      } else definirErro(resultado.erro);
    } catch {
      if (atual === versao.current) definirErro("Não foi possível consultar as solicitações. Tente atualizar.");
    }
  }, [termo, status, pagina, periodo]);
  useAtualizacaoPedidos(carregar, invalidar);

  function mudarConsulta(alterar: () => void) {
    invalidar();
    definirDados(null);
    definirErro("");
    definirSucesso("");
    definirPagina(1);
    detalheAtual.current = null;
    definirAberta(null);
    alterar();
  }

  function fecharDetalhes() {
    detalheAtual.current = null;
    definirAberta(null);
    (botaoAbertura.current?.isConnected ? botaoAbertura.current : inicio.current)?.focus();
  }

  return <section className="pedidos-consulta solicitacoes-pedidos" aria-labelledby="solicitacoes-pedidos-titulo">
    <div className="solicitacoes-cabecalho">
      <h2 ref={inicio} tabIndex={-1} className="pedidos-secao-titulo" id="solicitacoes-pedidos-titulo">Solicitações do WhatsApp</h2>
      {dados && <span>{dados.total.toLocaleString("pt-BR")} {dados.total === 1 ? "solicitação" : "solicitações"}</span>}
    </div>
    <div className="pedidos-filtros">
      <label>Buscar solicitação<span className="pedidos-busca"><EstoqueIcone nome="buscar" />
        <input type="search" maxLength={120} placeholder="Cliente, telefone ou produto" value={termo} onChange={e => mudarConsulta(() => definirTermo(e.target.value))} />
      </span></label>
      <label>Status da solicitação<select value={status} onChange={e => mudarConsulta(() => definirStatus(STATUS_ATENDIMENTO_SOLICITACAO.find(valor => valor === e.target.value) ?? ""))}>
        <option value="">Todos</option>
        {STATUS_ATENDIMENTO_SOLICITACAO.map(valor => <option key={valor} value={valor}>{rotulosStatusSolicitacao[valor]}</option>)}
      </select></label>
      <label>Período das solicitações<select value={periodo} onChange={e => mudarConsulta(() => definirPeriodo(periodos.find(([valor]) => valor === e.target.value)?.[0] ?? ""))}>
        {periodos.map(([valor, rotulo]) => <option key={valor} value={valor}>{rotulo}</option>)}
      </select></label>
      <button type="button" className="secondary" onClick={() => {
        detalheAtual.current = null;
        definirAberta(null);
        void carregar();
      }}><EstoqueIcone nome="atualizar" />Atualizar solicitações</button>
    </div>
    {erro && <p role="alert">{erro}</p>}
    {sucesso && <p role="status">{sucesso}</p>}
    {!dados && !erro && <p role="status">Consultando solicitações…</p>}
    {dados && (dados.solicitacoes.length ? <>
      <div className="table pedidos-tabela solicitacoes-tabela"><table aria-label="Solicitações do WhatsApp">
        <thead><tr>{["Cliente", "Itens", "Status", "Data"].map(rotulo => <th scope="col" key={rotulo}>{rotulo}</th>)}</tr></thead>
        <tbody>{dados.solicitacoes.map(solicitacao => <tr key={solicitacao.id}>
          <td><button type="button" className="pedidos-numero" aria-label={`Abrir solicitação de ${solicitacao.cliente}`} aria-expanded={aberta?.id === solicitacao.id} aria-controls={aberta?.id === solicitacao.id ? "solicitacao-detalhes" : undefined}
            onClick={evento => {
              botaoAbertura.current = evento.currentTarget;
              detalheAtual.current = { ...solicitacao };
              definirSucesso("");
              definirAberta(detalheAtual.current);
            }}>{solicitacao.cliente}</button>
            {solicitacao.telefone && <small>{solicitacao.telefone}</small>}
          </td>
          <td>{solicitacao.itens.map(item => <span className="solicitacao-item" key={item.descricao}>{item.quantidade} × {item.descricao}</span>)}</td>
          <td><StatusDaSolicitacao solicitacao={solicitacao} /></td>
          <td><time dateTime={solicitacao.data}>{new Date(solicitacao.data).toLocaleDateString("pt-BR", formatoData)}</time></td>
        </tr>)}</tbody>
      </table></div>
      <div className="pedidos-paginacao">
        <span>Página {pagina}</span>
        <button type="button" className="secondary" disabled={pagina === 1} onClick={() => mudarConsulta(() => definirPagina(pagina - 1))}>Anterior <span className="sr-only">em solicitações</span></button>
        <button type="button" className="secondary" disabled={pagina * TAMANHO_PAGINA_SOLICITACOES >= dados.total} onClick={() => mudarConsulta(() => definirPagina(pagina + 1))}>Próxima <span className="sr-only">em solicitações</span></button>
      </div>
    </> : <p className="panel">Nenhuma solicitação encontrada.</p>)}
    {aberta && <DetalhesSolicitacao key={`${aberta.id}:${aberta.atualizadoEm}`} solicitacao={aberta} fechar={fecharDetalhes} aoSalvar={() => {
      if (detalheAtual.current !== aberta) return;
      fecharDetalhes();
      definirSucesso("Status atualizado.");
      void carregar();
    }} />}
  </section>;
}
