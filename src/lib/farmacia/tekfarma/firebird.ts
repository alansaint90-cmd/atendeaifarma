import { GDSCode, ISOLATION_READ_COMMITTED, ISOLATION_REPEATABLE_READ, NUMERIC_MODE_STRING } from "node-firebird";
import { fromCallback } from "node-firebird/lib/callback";
import Connection from "node-firebird/lib/wire/connection";
import type Database from "node-firebird/lib/wire/database";
import { LIMITE_ESTOQUE_TEKFARMA } from "./estoque-formato";
import { ErroDeTextoFirebird } from "./erro-texto";

type ConexaoFirebird = {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  role?: string;
};

const TEMPO_CONEXAO_MS = 2_500;
const TEMPO_SEM_RESPOSTA_MS = 3_000;
const perfisLeitura = {
  pontual: { tempoMs: 7_000, limiteLinhas: 2_000, tamanhoLote: 100, isolamento: ISOLATION_READ_COMMITTED },
  estoque: { tempoMs: 20_000, limiteLinhas: LIMITE_ESTOQUE_TEKFARMA + 1, tamanhoLote: 250, isolamento: ISOLATION_REPEATABLE_READ },
};

function falhaNaConversao(erro: unknown) {
  if (!erro || typeof erro !== "object") return false;
  const status = "status" in erro && Array.isArray(erro.status) ? erro.status : [];
  return [erro, ...status].some(item => item && typeof item === "object" && "gdscode" in item &&
    [GDSCode.MALFORMED_STRING, GDSCode.TRANSLITERATION_FAILED].some(codigo => codigo === item.gdscode));
}

export async function consultarFirebird(
  config: ConexaoFirebird,
  sql: string,
  parametros: readonly string[],
  perfil: keyof typeof perfisLeitura = "pontual",
): Promise<unknown[]> {
  if (!config.host || !config.database || !config.user || !config.password
    || !Number.isInteger(config.port) || config.port < 1 || config.port > 65_535) {
    throw new Error("A conexão de leitura do TekFarma está incompleta.");
  }

  const leitura = perfisLeitura[perfil];
  const cancelamento = new AbortController();
  const { signal } = cancelamento;
  const opcoes = {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    role: config.role ?? "",
    encoding: "UTF8" as const,
    numericMode: NUMERIC_MODE_STRING,
    socketTimeout: TEMPO_SEM_RESPOSTA_MS,
    // O driver desativa a reconexão automática em conexões marcadas como de pool.
    isPool: true,
  };

  // A conexão exportada pelo driver permite encerrar o próprio socket antes da autenticação.
  const tcp = Promise.withResolvers<void>();
  let conexao: Connection | undefined;
  const abrirConexao = setTimeout(() => cancelamento.abort(), TEMPO_CONEXAO_MS);
  const tempoTotal = setTimeout(() => cancelamento.abort(), leitura.tempoMs);
  const prazo = new Promise<never>((_, rejeitar) => {
    signal.addEventListener("abort", () => rejeitar(signal.reason), { once: true });
  });

  try {
    const canal = new Connection(opcoes.host, opcoes.port, (erro: unknown) => {
      if (erro) tcp.reject(erro);
      else tcp.resolve();
    }, opcoes);
    conexao = canal;
    const consulta = async () => {
      await tcp.promise;
      signal.throwIfAborted();
      await fromCallback(retorno => canal.connect(opcoes, retorno));
      signal.throwIfAborted();
      const banco = await fromCallback<Database>(retorno => canal.attach(opcoes, retorno));
      clearTimeout(abrirConexao);
      signal.throwIfAborted();

      const linhas = await banco.withTransaction(async transacao => {
        const resultado: unknown[] = [];
        await transacao.sequentiallyAsync(sql, [...parametros], (linha: unknown) => {
          signal.throwIfAborted();
          if (resultado.length >= leitura.limiteLinhas) throw new Error("A consulta excedeu o limite de linhas.");
          resultado.push(linha);
        }, { signal, fetchSize: leitura.tamanhoLote });
        return resultado;
      }, { isolation: leitura.isolamento, readOnly: true, wait: false });
      signal.throwIfAborted();
      await fromCallback(retorno => canal.detach(retorno));
      return linhas;
    };
    return await Promise.race([consulta(), prazo]);
  } catch (erro) {
    if (falhaNaConversao(erro)) throw new ErroDeTextoFirebird();
    throw new Error("Não foi possível consultar a conexão de leitura do TekFarma.");
  } finally {
    clearTimeout(abrirConexao);
    clearTimeout(tempoTotal);
    conexao?._socket.destroy();
  }
}
