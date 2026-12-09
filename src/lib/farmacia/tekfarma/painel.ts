import { ErroDeNegocio } from "../../acao";
import type { BancoSql } from "../../db/porta";
import type { AtorFarmacia } from "../comum";
import { iniciarLeituraTekFarma, lerCopiaTekFarma, salvarCopiaTekFarma, type CopiaEstoqueTekFarma } from "./copia";
import { consultarEstoqueCompletoTekFarma, type ResultadoLeituraEstoqueTekFarma } from "./estoque";

type DadosEstoqueTekFarma = CopiaEstoqueTekFarma & { origem: "atual" | "copia"; aviso?: string };

interface FontesAtualizacaoTekFarma {
  iniciar: () => Promise<string>;
  consultar: () => Promise<ResultadoLeituraEstoqueTekFarma>;
  salvar: (copia: CopiaEstoqueTekFarma & { versao: string }) => Promise<{ gravada: boolean; copia: CopiaEstoqueTekFarma }>;
}

type FontesEstoqueTekFarma = FontesAtualizacaoTekFarma & { ler: () => Promise<CopiaEstoqueTekFarma | null> };

function fontesDeAtualizacao(banco: BancoSql, ator: AtorFarmacia): FontesAtualizacaoTekFarma {
  return {
    iniciar: () => iniciarLeituraTekFarma(banco, ator),
    consultar: consultarEstoqueCompletoTekFarma,
    salvar: copia => salvarCopiaTekFarma(banco, ator, copia),
  };
}

export function criarFontesEstoqueTekFarma(banco: BancoSql, ator: AtorFarmacia): FontesEstoqueTekFarma {
  return { ...fontesDeAtualizacao(banco, ator), ler: () => lerCopiaTekFarma(banco, ator) };
}

async function consultarEPublicar(fontes: FontesAtualizacaoTekFarma): Promise<
  { estado: "atualizado"; copia: CopiaEstoqueTekFarma }
  | { estado: "desativada" | "em_andamento" | "indisponivel" | "incompleta" | "falha_gravacao"; aviso: string }
> {
  const versao = await fontes.iniciar();
  const resultado = await fontes.consultar();
  if (resultado.status === "ok" && !resultado.truncado && resultado.linhasInvalidas === 0) {
    try {
      const { copia } = await fontes.salvar({ versao, consultadoEm: resultado.consultadoEm, produtos: resultado.produtos });
      return { estado: "atualizado", copia };
    } catch (erro) {
      if (erro instanceof ErroDeNegocio) throw erro;
      return { estado: "falha_gravacao", aviso: "Não foi possível guardar uma nova cópia do estoque TekFarma." };
    }
  }
  switch (resultado.status) {
    case "ok":
      return { estado: "incompleta", aviso: resultado.truncado
        ? "A lista do TekFarma excedeu o limite de uma consulta completa."
        : "O TekFarma retornou registros que não puderam ser lidos." };
    case "desativada":
      return { estado: resultado.status, aviso: "A consulta ao TekFarma está desativada." };
    case "em_andamento":
      return { estado: resultado.status, aviso: "Já há uma atualização do TekFarma em andamento." };
    case "indisponivel":
      return { estado: resultado.status, aviso: "O TekFarma está indisponível no momento." };
  }
}

export async function atualizarCopiaTekFarma(banco: BancoSql, ator: AtorFarmacia) {
  const resultado = await consultarEPublicar(fontesDeAtualizacao(banco, ator));
  return resultado.estado;
}

export async function abrirEstoqueTekFarma(atualizar: boolean, fontes: FontesEstoqueTekFarma): Promise<DadosEstoqueTekFarma> {
  const resultado = atualizar ? await consultarEPublicar(fontes) : undefined;
  if (resultado?.estado === "atualizado") return { ...resultado.copia, origem: "atual" };
  const aviso = resultado?.aviso;
  const copia = await fontes.ler();
  if (!copia) throw new ErroDeNegocio([aviso, "Ainda não há uma cópia do estoque TekFarma salva."].filter(Boolean).join(" "));
  return { ...copia, origem: "copia", ...(aviso ? { aviso } : {}) };
}
