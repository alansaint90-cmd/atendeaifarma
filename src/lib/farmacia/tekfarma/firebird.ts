import { ISOLATION_READ_COMMITTED, NUMERIC_MODE_STRING } from "node-firebird";
import { fromCallback } from "node-firebird/lib/callback";
import Connection from "node-firebird/lib/wire/connection";
import type Database from "node-firebird/lib/wire/database";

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
const TEMPO_TOTAL_MS = 7_000;
const MAXIMO_LINHAS = 2_000;

export async function consultarFirebird(
  config: ConexaoFirebird,
  sql: string,
  parametros: readonly string[],
): Promise<unknown[]> {
  if (!config.host || !config.database || !config.user || !config.password
    || !Number.isInteger(config.port) || config.port < 1 || config.port > 65_535) {
    throw new Error("A conexão de leitura do TekFarma está incompleta.");
  }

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
  const tempoTotal = setTimeout(() => cancelamento.abort(), TEMPO_TOTAL_MS);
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
          if (resultado.length >= MAXIMO_LINHAS) throw new Error("A consulta excedeu o limite de linhas.");
          resultado.push(linha);
        }, { signal, fetchSize: 100 });
        return resultado;
      }, { isolation: ISOLATION_READ_COMMITTED, readOnly: true, wait: false });
      signal.throwIfAborted();
      await fromCallback(retorno => canal.detach(retorno));
      return linhas;
    };
    return await Promise.race([consulta(), prazo]);
  } catch {
    throw new Error("Não foi possível consultar a conexão de leitura do TekFarma.");
  } finally {
    clearTimeout(abrirConexao);
    clearTimeout(tempoTotal);
    conexao?._socket.destroy();
  }
}
