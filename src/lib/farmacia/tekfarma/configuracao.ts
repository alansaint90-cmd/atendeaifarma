import { z } from "zod";

export type AmbienteTekFarma = Readonly<Record<string, string | undefined>>;

const identificador = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_$]{0,30}$/);
const coluna = identificador.transform(nome => nome.toUpperCase());
const credencialLimitada = identificador.refine(nome =>
  !/(?:^|[_$])(?:sysdba|admin(?:istrator|istrador|istradora)?|dba|root)(?:$|[_$])/i.test(nome));
const conexaoSchema = z.strictObject({
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9_.:-]+$/),
  port: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(1).max(65535)),
  database: z.string().trim().min(1).max(1024).refine(texto => !/\p{Cc}/u.test(texto)),
  user: credencialLimitada,
  password: z.string().min(1).max(1024).refine(texto => texto.trim().length > 0 && !/\p{Cc}/u.test(texto)),
  role: credencialLimitada.optional(),
});
const colunasSchema = z.strictObject({
  descricao: coluna,
  saldo: coluna,
  codigo: coluna.optional(),
  ean: coluna.optional(),
}).refine(colunas => {
  const nomes = Object.values(colunas).filter(nome => nome !== undefined);
  return new Set(nomes).size === nomes.length;
});

export function configuracaoConexaoTekFarma(ambiente: AmbienteTekFarma = process.env) {
  const configuracao = conexaoSchema.safeParse({
    host: ambiente.TEKFARMA_HOST,
    port: ambiente.TEKFARMA_PORTA?.trim() || "3050",
    database: ambiente.TEKFARMA_BANCO,
    user: ambiente.TEKFARMA_USUARIO,
    password: ambiente.TEKFARMA_SENHA,
    role: ambiente.TEKFARMA_PAPEL?.trim() || undefined,
  });
  return configuracao.success ? configuracao.data : null;
}

export function configuracaoColunasTekFarma(ambiente: AmbienteTekFarma = process.env) {
  const colunas = colunasSchema.safeParse({
    descricao: ambiente.TEKFARMA_COLUNA_DESCRICAO,
    saldo: ambiente.TEKFARMA_COLUNA_SALDO,
    codigo: ambiente.TEKFARMA_COLUNA_CODIGO?.trim() || undefined,
    ean: ambiente.TEKFARMA_COLUNA_EAN?.trim() || undefined,
  });
  return colunas.success ? colunas.data : null;
}
