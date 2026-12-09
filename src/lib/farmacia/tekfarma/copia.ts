import { sql } from "drizzle-orm";
import { z } from "zod";
import { ErroDeNegocio } from "../../acao";
import { linhas, type BancoSql, type TransacaoSql } from "../../db/porta";
import { copiasEstoqueTekFarma, sequenciaCopiaTekFarma } from "../../db/schema/tekfarma";
import { travaDeColisao, vivos } from "../../db/soft-delete";
import { auditar, autorizar, type AtorFarmacia } from "../comum";
import { LIMITE_ESTOQUE_TEKFARMA, produtoTekFarmaSchema } from "./estoque-formato";
import type { ProdutoTekFarma } from "./estoque";

export interface CopiaEstoqueTekFarma {
  consultadoEm: string;
  produtos: ProdutoTekFarma[];
}

const versaoSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .pipe(z.string().refine(versao => BigInt(versao) <= 9_223_372_036_854_775_807n));
const publicacaoSchema = z.strictObject({
  versao: versaoSchema,
  consultadoEm: z.iso.datetime({ offset: true }),
  produtos: z.array(produtoTekFarmaSchema).max(LIMITE_ESTOQUE_TEKFARMA),
});
const tabela = copiasEstoqueTekFarma;

async function lerCopiaNaTransacao(tx: TransacaoSql): Promise<CopiaEstoqueTekFarma | null> {
  const [copia] = linhas<{ consultadoEm: string | Date; produtos: ProdutoTekFarma[] }>(await tx.execute(sql`
    SELECT consultado_em AS "consultadoEm", produtos FROM ${tabela} WHERE ${vivos(tabela)}
  `));
  return copia ? { consultadoEm: new Date(copia.consultadoEm).toISOString(), produtos: copia.produtos } : null;
}

export async function lerCopiaTekFarma(banco: BancoSql, ator: AtorFarmacia): Promise<CopiaEstoqueTekFarma | null> {
  return banco.transaction(async tx => {
    await autorizar(tx, ator, "operador");
    return lerCopiaNaTransacao(tx);
  });
}

export async function iniciarLeituraTekFarma(banco: BancoSql, ator: AtorFarmacia): Promise<string> {
  return banco.transaction(async tx => {
    await autorizar(tx, ator, "operador", true);
    // A versão é reservada antes da leitura externa, sem manter a transação aberta durante a consulta.
    const [leitura] = linhas<{ versao: string }>(await tx.execute(sql`
      SELECT nextval(${sequenciaCopiaTekFarma.seqName}::regclass)::text AS versao
    `));
    return versaoSchema.parse(leitura?.versao);
  });
}

export async function salvarCopiaTekFarma(banco: BancoSql, ator: AtorFarmacia, entrada: unknown):
Promise<{ gravada: boolean; copia: CopiaEstoqueTekFarma }> {
  const dados = publicacaoSchema.parse(entrada);
  const copia = { consultadoEm: new Date(dados.consultadoEm).toISOString(), produtos: dados.produtos };
  return banco.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('atendeia_tekfarma_estoque_copias', 0))`);
    const autor = await autorizar(tx, ator, "operador", true);
    const [atual] = linhas<{ id: string; versao: string; atualizadoEm: string | Date }>(await tx.execute(sql`
      SELECT id, versao::text, updated_at AS "atualizadoEm" FROM ${tabela} WHERE ${vivos(tabela)}
    `));
    if (atual && BigInt(atual.versao) >= BigInt(dados.versao)) {
      const publicada = await lerCopiaNaTransacao(tx);
      if (!publicada) throw new ErroDeNegocio("A cópia do TekFarma está indisponível.");
      return { gravada: false, copia: publicada };
    }

    const produtos = JSON.stringify(copia.produtos);
    const consulta = atual ? sql`
      UPDATE ${tabela} SET versao=${dados.versao}::bigint, consultado_em=${copia.consultadoEm}::timestamptz,
        produtos=${produtos}::jsonb, updated_at=clock_timestamp(), modified_by=${autor}
      WHERE ${travaDeColisao(tabela, atual.id, new Date(atual.atualizadoEm))} AND versao=${atual.versao}::bigint
      RETURNING id
    ` : sql`
      INSERT INTO ${tabela} (versao, consultado_em, produtos, modified_by)
      VALUES (${dados.versao}::bigint, ${copia.consultadoEm}::timestamptz, ${produtos}::jsonb, ${autor})
      RETURNING id
    `;
    const [gravada] = linhas<{ id: string }>(await tx.execute(consulta));
    if (!gravada) throw new ErroDeNegocio("Outra atualização alterou a cópia do TekFarma.");
    await auditar(tx, autor, gravada.id, "tekfarma_copia_atualizada");
    return { gravada: true, copia };
  });
}
