"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { carregarProdutos,gravarProduto,receberEstoque,carregarHistorico,ajustarInventario } from "@/lib/actions/farmacia";
import type { Produto } from "@/lib/farmacia/catalogo";
import { buscaSchema } from "@/lib/farmacia/validacao";
import { ProdutoForm } from "./produto-form";
import { ImportarProdutos } from "./importar-produtos";
import { dinheiro,useConfirmacao } from "./comum";
import type { z } from "zod";
import { EstoqueVisao } from "./estoque-visao";
import { EstoqueIcone as Icone } from "./estoque-icone";
import { EstoqueTekFarma } from "./estoque-tekfarma";
import { produtoVazio } from "@/lib/farmacia/cadastro";
import type { ProdutoEntrada } from "@/lib/farmacia/validacao";
type Historico=Extract<Awaited<ReturnType<typeof carregarHistorico>>,{ok:true}>["dados"];
export function EstoquePage({gestor}:{gestor:boolean}) {
  const [filtro,setFiltro]=useState<z.infer<typeof buscaSchema>>({termo:"",categoria:"",disponibilidade:"todos",ordenar:"nome",pagina:1,porPagina:10});
  const [dados,setDados]=useState<{produtos:Produto[];total:number}|null>(null);const [erro,setErro]=useState("");
  const [editor,setEditor]=useState<Produto|null|undefined>(undefined);const [selecionado,selecionar]=useState<Produto|null>(null);
  const [historico,setHistorico]=useState<Historico|null>(null);
  const [importando,setImportando]=useState(false);const [aviso,setAviso]=useState("");
  const [categorias,setCategorias]=useState<string[]>([]),[recomendacoes,setRecomendacoes]=useState(false);
  const versaoConsulta=useRef(0),tabela=useRef<HTMLElement>(null);
  const invalidarConsulta=useCallback(()=>{versaoConsulta.current++;},[]);
  const carregar=useCallback(async()=>{const versao=++versaoConsulta.current;try{const r=await carregarProdutos(filtro);if(versao!==versaoConsulta.current)return;if(r.ok){setDados(r.dados);setErro("");}else setErro(r.erro);}catch{if(versao===versaoConsulta.current)setErro("Consulta indisponível.");}},[filtro]);
  useEffect(()=>{const inicial=setTimeout(()=>void carregar(),200);const timer=setInterval(()=>void carregar(),10000);return()=>{invalidarConsulta();clearTimeout(inicial);clearInterval(timer);};},[carregar,invalidarConsulta]);
  const abrirHistorico=async(p:Produto)=>{selecionar(p);setHistorico(null);const r=await carregarHistorico(p.id);if(r.ok)setHistorico(r.dados);else setErro(r.erro);};
  const c=useConfirmacao(()=>{setEditor(undefined);void carregar();if(selecionado)void abrirHistorico(selecionado);});
  const mudar=<K extends keyof typeof filtro>(k:K,v:typeof filtro[K])=>{versaoConsulta.current++;setDados(null);setFiltro({...filtro,[k]:v,pagina:k==="pagina"?Number(v):1});};
  const inativar=(p:Produto)=>{const cadastro=Object.fromEntries(Object.keys(produtoVazio).map(k=>[k,p[k as keyof Produto]])) as ProdutoEntrada;c.confirmar(`Inativar ${p.nome}? O produto ficará indisponível para novas vendas. Cadastro, lotes, pedidos e histórico serão preservados. Você poderá reativá-lo em Editar.`,()=>gravarProduto({id:p.id,atualizadoEm:p.atualizadoEm,produto:{...cadastro,ativo:false}}));};
  return <div className="page-stack farmacia estoque-pro"><header className="page-head estoque-cabecalho"><div className="estoque-titulo"><span className="estoque-titulo-icone"><Icone nome="caixa"/></span><div><h1>Estoque</h1><p>Gerencie seus produtos, lotes e disponibilidade com mais controle e inteligência.</p></div></div>
    <div className="estoque-acoes-cabecalho">
      <EstoqueTekFarma />
      {gestor&&<><button className="secondary" onClick={()=>{setEditor(undefined);setImportando(true);setAviso("");}}><Icone nome="importar"/>Importar Excel</button><button className="primary" onClick={()=>{setImportando(false);setEditor(null);}}><Icone nome="mais"/>Novo produto</button></>}
    </div></header>
    {(erro||c.erro)&&<p role="alert">{erro||c.erro}</p>}
    {aviso&&<p role="status">{aviso}</p>}
    <EstoqueVisao revisao={dados} recomendar={()=>{setRecomendacoes(true);}} categoriasCarregadas={setCategorias}/>
    {recomendacoes&&<section className="panel estoque-recomendacoes" aria-label="Recomendações de reposição"><div><h2>Recomendações de reposição</h2><p>Confira os produtos sem saldo ou abaixo do mínimo cadastrado. A reposição é feita em Lotes / entrada, sem compra ou ajuste automático.</p></div><button className="secondary" onClick={()=>{mudar("disponibilidade","baixo");tabela.current?.scrollIntoView?.({block:"start"});}}>Ver estoque baixo</button><button className="secondary" onClick={()=>{mudar("disponibilidade","esgotado");tabela.current?.scrollIntoView?.({block:"start"});}}>Ver sem estoque</button><button className="secondary" onClick={()=>setRecomendacoes(false)}>Fechar recomendações</button></section>}
    {gestor&&importando&&<ImportarProdutos cancelar={()=>setImportando(false)} concluido={()=>{setImportando(false);setAviso("Importação concluída. Produtos e estoque cadastrados com sucesso.");void carregar();}}/>}
    {editor!==undefined&&<ProdutoForm key={editor?.id??"novo"} inicial={editor} cancelar={()=>setEditor(undefined)} salvar={(produto,estoqueInicial)=>c.confirmar(estoqueInicial?`Cadastrar ${produto.nome} com ${estoqueInicial.quantidade} embalagens no lote ${estoqueInicial.codigo}, ao preço de ${dinheiro(produto.promocional??produto.preco)}?`:"Salvar o cadastro e os preços deste produto?",()=>gravarProduto({id:editor?.id??null,atualizadoEm:editor?.atualizadoEm??null,produto,estoqueInicial}))}/>}
    <section ref={tabela} className="panel estoque-listagem"><div className="estoque-filtros"><label>Buscar produto<span className="estoque-busca"><Icone nome="buscar"/><input type="search" placeholder="Nome, princípio ativo, EAN ou código" value={filtro.termo} onChange={e=>mudar("termo",e.target.value)}/></span></label>
      <label>Categoria<select value={filtro.categoria} onChange={e=>mudar("categoria",e.target.value)}><option value="">Todas</option>{Array.from(new Set([...categorias,...(filtro.categoria?[filtro.categoria]:[])])).map(c=><option key={c} value={c}>{c}</option>)}</select></label>
      <label>Disponibilidade<select value={filtro.disponibilidade} onChange={e=>mudar("disponibilidade",e.target.value as typeof filtro.disponibilidade)}>{[["todos","Todos"],["disponivel","Disponível"],["baixo","Estoque baixo"],["esgotado","Esgotado"],["vencendo","Vence em até 30 dias"],["vencido","Com lote vencido"]].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
      <label>Ordenação<select value="nome" onChange={()=>{}} title="Ordem alfabética (A–Z)"><option value="nome">Alfabética (A–Z)</option></select></label>
      <button className="primary" onClick={()=>void carregar()}><Icone nome="atualizar"/>Atualizar</button></div>
      {!dados&&!erro&&<p role="status">Consultando estoque…</p>}{dados&&<><p className="estoque-total">{dados.total} {dados.total===1?"produto encontrado":"produtos encontrados"}</p>{!dados.produtos.length?<p>Nenhum produto encontrado para os filtros atuais.</p>:<div className="table"><table><thead><tr>{["Medicamento / produto","Apresentação","Preço","Estoque","Validade","Status","Ações"].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{dados.produtos.map(p=><tr key={p.id}>
        <td><div className="estoque-produto"><span className="estoque-produto-icone"><Icone nome={p.medicamento?"comprimidos":"caixa"}/></span><div><strong>{p.nome}</strong><small>{p.principio?p.principio+" · ":""}{p.sku}</small></div></div></td><td>{p.concentracao} {p.apresentacao}<br/>{p.embalagem} por embalagem</td><td className="estoque-preco">{dinheiro(p.promocional??p.preco)}</td>
        <td><strong>{p.disponivel} disponíveis</strong><br/><small>{p.fisico} físicos · {p.reservado} reservados</small></td><td>{p.validade??"—"}{p.vencendo&&<span className="farmacia-badge aviso">Próximo do vencimento</span>}{p.vencido&&<span className="farmacia-badge perigo">Lote vencido</span>}</td>
        <td><span className={`farmacia-badge ${!p.ativo||!p.disponivel?"perigo":p.disponivel<=p.minimo?"aviso":"ok"}`}>{!p.ativo?"Inativo":!p.disponivel?"Indisponível":p.disponivel<=p.minimo?"Estoque baixo":"Disponível"}</span>{(p.receita||p.controle)&&<small>Conferência de receita</small>}</td>
        <td><div className="estoque-acoes-linha">{gestor&&<button aria-label={`Editar ${p.nome}`} title="Editar produto" onClick={()=>setEditor(p)}><Icone nome="editar"/></button>}<button aria-label={`Lotes / entrada de ${p.nome}`} title="Lotes / entrada" onClick={()=>void abrirHistorico(p)}><Icone nome="lotes"/></button>{gestor&&<button className="estoque-inativar" disabled={!p.ativo} aria-label={`Inativar ${p.nome}`} title="Inativar produto, preservando os registros" onClick={()=>inativar(p)}><Icone nome="lixeira"/></button>}</div></td></tr>)}</tbody></table></div>}
        <div className="estoque-paginacao"><label>Itens por página<select value={filtro.porPagina} onChange={e=>mudar("porPagina",Number(e.target.value) as 10|20|40)}>{[10,20,40].map(n=><option key={n} value={n}>{n}</option>)}</select></label><span>Página {filtro.pagina} de {Math.max(1,Math.ceil(dados.total/filtro.porPagina))}</span><div><button className="secondary" disabled={filtro.pagina===1} onClick={()=>mudar("pagina",filtro.pagina-1)}>‹ Anterior</button><span className="estoque-pagina-atual" aria-current="page">{filtro.pagina}</span><button className="secondary" disabled={filtro.pagina*filtro.porPagina>=dados.total} onClick={()=>mudar("pagina",filtro.pagina+1)}>Próxima ›</button></div></div></>}
    </section>
    {selecionado&&<section className="panel"><div className="farmacia-toolbar"><h2>{selecionado.nome} · lotes e movimentações</h2><button onClick={()=>selecionar(null)}>Fechar</button></div>
      <form className="farmacia-fields" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const v={produtoId:selecionado.id,codigo:String(f.get("codigo")),validade:String(f.get("validade"))||null,quantidade:Number(f.get("quantidade")),bloqueado:f.get("bloqueado")==="on",chave:crypto.randomUUID()};c.confirmar(`Registrar entrada de ${v.quantidade} embalagens, lote ${v.codigo}?`,()=>receberEstoque(v));}}>
        <label>Lote<input name="codigo" required maxLength={180}/></label><label>Validade<input name="validade" type="date" required={selecionado.medicamento}/></label><label>Quantidade de embalagens<input name="quantidade" type="number" min="1" required/></label><label><input name="bloqueado" type="checkbox"/> Bloquear para venda</label><button className="primary" type="submit">Entrada de mercadoria</button>
      </form>{!historico?<p role="status">Carregando lotes…</p>:<><div className="table"><table><thead><tr><th>Lote</th><th>Validade</th><th>Físico</th><th>Condição</th><th>Ajuste de inventário</th></tr></thead><tbody>{historico.lotes.map(l=><tr key={l.id}><td>{l.codigo}</td><td>{l.validade??"—"}</td><td>{l.quantidade}</td><td>{l.bloqueado?"Bloqueado":"Normal"}</td><td>{gestor&&<form className="farmacia-toolbar" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const v={loteId:l.id,quantidade:Number(f.get("qtd")),motivo:String(f.get("motivo")),atualizadoEm:l.atualizadoEm,chave:crypto.randomUUID()};c.confirmar(`Ajustar o saldo físico de ${l.quantidade} para ${v.quantidade}? Motivo: ${v.motivo}`,()=>ajustarInventario(v));}}><label>Saldo contado<input name="qtd" type="number" min="0" required defaultValue={l.quantidade}/></label><label>Motivo<input name="motivo" required minLength={5}/></label><button type="submit">Ajustar</button></form>}</td></tr>)}</tbody></table></div>
        <h3>Histórico recente</h3>{!historico.movimentos.length&&<p>Nenhuma movimentação.</p>}<ul className="farmacia-historico">{historico.movimentos.map(m=><li key={m.id}>{new Date(m.data).toLocaleString("pt-BR")} · {m.tipo} · lote {m.codigo} · {m.anterior} → {m.posterior} · {m.autor}<br/><small>{m.motivo}</small></li>)}</ul></>}
    </section>}{c.modal}
  </div>;
}
