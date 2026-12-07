import { z } from "zod";
import { configuracaoConexaoTekFarma } from "../src/lib/farmacia/tekfarma/catalogo";
import { consultarFirebird } from "../src/lib/farmacia/tekfarma/firebird";

async function diagnosticar() {
  const conexao = configuracaoConexaoTekFarma();
  if (!conexao) {
    console.error("Configuração de conexão incompleta ou inválida. Confira as variáveis TEKFARMA do serviço.");
    process.exitCode = 1;
    return;
  }

  const resultado = await consultarFirebird(conexao, `SELECT TRIM(f.RDB$FIELD_NAME) AS CAMPO
    FROM RDB$RELATION_FIELDS f JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = f.RDB$RELATION_NAME
    WHERE f.RDB$RELATION_NAME = ? AND r.RDB$VIEW_BLR IS NOT NULL ORDER BY f.RDB$FIELD_POSITION`, ["PRODUTO_ONLINE"]);
  const colunas = z.array(z.strictObject({ CAMPO: z.string().min(1).max(31).regex(/^[^\p{C}]+$/u) })).min(1).parse(resultado);
  await consultarFirebird(conexao, "SELECT FIRST 1 1 AS VERIFICADO FROM PRODUTO_ONLINE", []);
  console.info("Conexão e leitura da visão PRODUTO_ONLINE verificadas.");
  console.info(`Colunas da visão: ${colunas.map(({ CAMPO }) => CAMPO).join(", ")}`);
}

void diagnosticar().catch(() => {
  console.error("Leitura da visão PRODUTO_ONLINE não verificada. Confira rede, credenciais e permissão de leitura.");
  process.exitCode = 1;
});
