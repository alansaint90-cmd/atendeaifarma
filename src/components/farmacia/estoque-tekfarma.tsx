import { useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { carregarEstoqueTekFarma } from "@/lib/actions/estoque-tekfarma";
import { EstoqueIcone } from "./estoque-icone";

type Consulta = Extract<Awaited<ReturnType<typeof carregarEstoqueTekFarma>>, { ok: true }>["dados"];

const tamanhoPagina = 20;
const ordenarProduto = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
const formatarData = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

function normalizarBusca(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim();
}

export function EstoqueTekFarma() {
  const [consulta, setConsulta] = useState<Consulta | null>(null);
  const [carregando, setCarregando] = useState<"atual" | "copia" | null>(null);
  const [erro, setErro] = useState("");
  const [termo, setTermo] = useState("");
  const [pagina, setPagina] = useState(1);
  const titulo = useRef<HTMLHeadingElement>(null);

  async function consultar(atualizar: boolean) {
    if (carregando) return;
    setCarregando(atualizar ? "atual" : "copia");
    setErro("");
    try {
      const resultado = await carregarEstoqueTekFarma({ atualizar });
      if (resultado.ok) {
        setConsulta(resultado.dados);
        setPagina(1);
      } else setErro(resultado.erro);
    } catch {
      setErro("Não foi possível consultar o estoque TekFarma. Tente novamente.");
    } finally {
      setCarregando(null);
    }
  }

  const produtos = useMemo(() => consulta?.produtos.map((produto, indice) => ({
    produto, indice,
    busca: normalizarBusca([produto.descricao, produto.codigo, produto.ean].join(" ")),
  })).sort((a, b) => ordenarProduto.compare(a.produto.descricao, b.produto.descricao)) ?? [], [consulta]);
  const filtrados = useMemo(() => {
    const palavras = normalizarBusca(termo).split(/\s+/u);
    return produtos.filter(linha => palavras.every(palavra => linha.busca.includes(palavra)));
  }, [produtos, termo]);
  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / tamanhoPagina));
  const inicio = (pagina - 1) * tamanhoPagina;
  const exibidos = filtrados.slice(inicio, inicio + tamanhoPagina);
  const exibeCopia = consulta?.origem === "copia" || Boolean(carregando || erro);

  return <Dialog.Root onOpenChange={aberto => { if (aberto) void consultar(true); }}>
    <Dialog.Trigger asChild>
      <button type="button" className="secondary estoque-consultar-tekfarma"><EstoqueIcone nome="buscar" />Consultar estoque</button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="estoque-tekfarma-fundo" />
      <Dialog.Content className="farmacia estoque-tekfarma" onOpenAutoFocus={evento => {
        evento.preventDefault();
        titulo.current?.focus();
      }}>
        <header className="estoque-tekfarma-cabecalho">
          <div>
            <Dialog.Title ref={titulo} tabIndex={-1}>Estoque TekFarma</Dialog.Title>
            <Dialog.Description>Consulta somente leitura do estoque registrado no TekFarma.</Dialog.Description>
          </div>
          <Dialog.Close asChild><button type="button" className="estoque-tekfarma-fechar" aria-label="Fechar consulta">×</button></Dialog.Close>
        </header>
        <div className="estoque-tekfarma-corpo">
          {carregando && <p role="status">{carregando === "atual" ? "Consultando o TekFarma…" : "Carregando a última cópia…"}</p>}
          {erro && <p role="alert">{erro}</p>}
          {consulta && <>
            <p className="estoque-tekfarma-origem">
              <strong>{exibeCopia ? "Última cópia" : "Consulta atual"}</strong>
              <time dateTime={consulta.consultadoEm}>{formatarData.format(new Date(consulta.consultadoEm))}</time>
            </p>
            {exibeCopia && <p>Os saldos abaixo correspondem ao horário da cópia.</p>}
            {!erro && consulta.aviso && <p role="status">{consulta.aviso}</p>}
            {produtos.length ? <>
              <label>Buscar no TekFarma<input type="search" value={termo} placeholder="Descrição, código ou EAN"
                onChange={evento => { setTermo(evento.target.value); setPagina(1); }} /></label>
              <p className="estoque-tekfarma-total" role="status">{filtrados.length} {filtrados.length === 1 ? "produto encontrado" : "produtos encontrados"}</p>
              {exibidos.length ? <div className="table estoque-tekfarma-tabela">
                <table aria-label="Produtos TekFarma">
                  <thead><tr><th scope="col">Produto</th><th scope="col">Saldo na consulta</th></tr></thead>
                  <tbody>{exibidos.map(({ produto, indice }) => <tr key={indice}>
                    <th scope="row"><strong>{produto.descricao}</strong>
                      {(produto.codigo || produto.ean) && <small>
                        {[produto.codigo && `Código ${produto.codigo}`, produto.ean && `EAN ${produto.ean}`].filter(Boolean).join(" · ")}
                      </small>}
                    </th>
                    <td>{produto.saldo === null ? "Não informado" : produto.saldo.replace(".", ",")}</td>
                  </tr>)}</tbody>
                </table>
              </div> : <p>Nenhum produto encontrado para a busca atual.</p>}
              {totalPaginas > 1 && <nav className="estoque-tekfarma-paginacao" aria-label="Paginação do estoque TekFarma">
                <button type="button" className="secondary" disabled={pagina === 1} onClick={() => setPagina(pagina - 1)}>Anterior</button>
                <span aria-live="polite">Página {pagina} de {totalPaginas}</span>
                <button type="button" className="secondary" disabled={pagina === totalPaginas} onClick={() => setPagina(pagina + 1)}>Próxima</button>
              </nav>}
            </> : <p>A consulta do TekFarma não retornou produtos.</p>}
          </>}
        </div>
        <footer className="estoque-tekfarma-rodape">
          <button type="button" className="secondary" disabled={carregando !== null} onClick={() => void consultar(false)}>Ver última cópia</button>
          <button type="button" className="primary" disabled={carregando !== null} onClick={() => void consultar(true)}>Atualizar consulta</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
