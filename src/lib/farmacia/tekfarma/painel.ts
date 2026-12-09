import { ErroDeNegocio } from "../../acao";
import type { CopiaEstoqueTekFarma } from "./copia";
import type { ResultadoLeituraEstoqueTekFarma } from "./estoque";

type DadosEstoqueTekFarma = CopiaEstoqueTekFarma & { origem: "atual" | "copia"; aviso?: string };

interface FontesEstoqueTekFarma {
  iniciar: () => Promise<string>;
  consultar: () => Promise<ResultadoLeituraEstoqueTekFarma>;
  ler: () => Promise<CopiaEstoqueTekFarma | null>;
  salvar: (copia: CopiaEstoqueTekFarma & { versao: string }) => Promise<{ gravada: boolean; copia: CopiaEstoqueTekFarma }>;
}

export async function abrirEstoqueTekFarma(atualizar: boolean, fontes: FontesEstoqueTekFarma): Promise<DadosEstoqueTekFarma> {
  let aviso: string | undefined;
  if (atualizar) {
    const versao = await fontes.iniciar();
    const resultado = await fontes.consultar();
    if (resultado.status === "ok" && !resultado.truncado && resultado.linhasInvalidas === 0) {
      try {
        const { copia } = await fontes.salvar({ versao, consultadoEm: resultado.consultadoEm, produtos: resultado.produtos });
        return { ...copia, origem: "atual" };
      } catch (erro) {
        if (erro instanceof ErroDeNegocio) throw erro;
        aviso = "Não foi possível guardar uma nova cópia do estoque TekFarma.";
      }
    } else if (resultado.status === "ok") {
      aviso = resultado.truncado
        ? "A lista do TekFarma excedeu o limite de uma consulta completa."
        : "O TekFarma retornou registros que não puderam ser lidos.";
    } else if (resultado.status === "desativada") {
      aviso = "A consulta ao TekFarma está desativada.";
    } else {
      aviso = resultado.status === "em_andamento"
        ? "Já há uma atualização do TekFarma em andamento."
        : "O TekFarma está indisponível no momento.";
    }
  }

  const copia = await fontes.ler();
  if (!copia) throw new ErroDeNegocio([aviso, "Ainda não há uma cópia do estoque TekFarma salva."].filter(Boolean).join(" "));
  return { ...copia, origem: "copia", ...(aviso ? { aviso } : {}) };
}
