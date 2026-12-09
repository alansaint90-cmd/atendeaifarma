import { z } from "zod";

export const LIMITE_ESTOQUE_TEKFARMA = 50_000;
export const LIMITE_DESCRICAO_TEKFARMA = 255;
export const LIMITE_CODIGO_TEKFARMA = 120;
export const LIMITE_SALDO_TEKFARMA = 64;

const textoCatalogo = (limite: number) => z.string().trim().min(1).max(limite)
  .refine(texto => !/[\p{C}\p{Zl}\p{Zp}]/u.test(texto));

export const produtoTekFarmaSchema = z.strictObject({
  descricao: textoCatalogo(LIMITE_DESCRICAO_TEKFARMA),
  saldo: z.string().trim().max(LIMITE_SALDO_TEKFARMA).regex(/^[+-]?\d+(?:\.\d+)?$/).nullable(),
  codigo: textoCatalogo(LIMITE_CODIGO_TEKFARMA).nullable(),
  ean: textoCatalogo(LIMITE_CODIGO_TEKFARMA).nullable(),
});

export type ProdutoTekFarma = z.infer<typeof produtoTekFarmaSchema>;
