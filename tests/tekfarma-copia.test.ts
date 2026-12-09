import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { systemUserId } from "../src/lib/db/bootstrap";
import { applyMigrations } from "../src/lib/db/migrate";
import type { BancoSql } from "../src/lib/db/porta";
import {
  iniciarLeituraTekFarma,
  lerCopiaTekFarma,
  salvarCopiaTekFarma,
  type CopiaEstoqueTekFarma,
} from "../src/lib/farmacia/tekfarma/copia";

function copiaFicticia(descricao: string, consultadoEm = "2026-01-02T12:00:00.000Z"): CopiaEstoqueTekFarma {
  return { consultadoEm, produtos: [{ descricao, saldo: "3.500", codigo: "00-FICTICIO", ean: "0123456700012" }] };
}

async function criarAtor(banco: BancoSql) {
  const ator = { userId: randomUUID(), papel: "operador" as const };
  await banco.execute(sql`
    INSERT INTO atendeia_users (id, name, role, enabled, modified_by)
    VALUES (${ator.userId}, 'Operador fictício', 'operador', true, ${systemUserId})
  `);
  return ator;
}

test("cópia TekFarma preserva a última leitura offline e revalida a autorização", async () => {
  const cliente = new PGlite();
  const banco = drizzlePGlite(cliente);
  try {
    await applyMigrations(banco);
    const ator = await criarAtor(banco);
    const outroOperador = await criarAtor(banco);
    assert.equal(await lerCopiaTekFarma(banco, ator), null);

    const copia = copiaFicticia("Produto fictício com saldo");
    const versao = await iniciarLeituraTekFarma(banco, ator);
    assert.deepEqual(await salvarCopiaTekFarma(banco, ator, { versao, ...copia }), { gravada: true, copia });
    const atualizada = copiaFicticia("Produto fictício confirmado", "2026-01-02T13:00:00.000Z");
    const atualizacao = await iniciarLeituraTekFarma(banco, ator);
    assert.deepEqual(await salvarCopiaTekFarma(banco, ator, { versao: atualizacao, ...atualizada }),
      { gravada: true, copia: atualizada });
    assert.deepEqual(await salvarCopiaTekFarma(banco, ator, { versao, ...copia }), { gravada: false, copia: atualizada });

    // Uma atualização iniciada sem resposta do ERP não publica conteúdo.
    const tentativa = await iniciarLeituraTekFarma(banco, ator);
    assert.deepEqual(await lerCopiaTekFarma(banco, outroOperador), atualizada);
    const invalidada = { versao: tentativa, ...copia, produtos: [{ ...copia.produtos[0], descricao: "" }] };
    await assert.rejects(salvarCopiaTekFarma(banco, ator, invalidada));
    assert.deepEqual(await lerCopiaTekFarma(banco, outroOperador), atualizada);

    await cliente.query("UPDATE atendeia_users SET role='visualizador' WHERE id=$1 AND is_deleted=false", [ator.userId]);
    await assert.rejects(lerCopiaTekFarma(banco, ator), /Sem permissão/);
    await assert.rejects(iniciarLeituraTekFarma(banco, ator), /Sem permissão/);
    await assert.rejects(salvarCopiaTekFarma(banco, ator, { versao: tentativa, ...copia }), /Sem permissão/);
    assert.deepEqual(await lerCopiaTekFarma(banco, outroOperador), atualizada);

    const auditoria = await cliente.query<{ total: number }>(
      "SELECT count(*)::int total FROM atendeia_audit_logs WHERE action='tekfarma_copia_atualizada' AND modified_by=$1 AND is_deleted=false",
      [ator.userId],
    );
    assert.equal(auditoria.rows[0].total, 2);

    const origemAutomatica = { sistema: true } as const;
    await assert.rejects(lerCopiaTekFarma(banco, origemAutomatica), /atendente autorizado/);
    const versaoAutomatica = await iniciarLeituraTekFarma(banco, origemAutomatica);
    const copiaAutomatica = copiaFicticia("Atualização automática", "2026-01-02T14:00:00.000Z");
    assert.deepEqual(await salvarCopiaTekFarma(banco, origemAutomatica, { versao: versaoAutomatica, ...copiaAutomatica }),
      { gravada: true, copia: copiaAutomatica });
    assert.deepEqual(await lerCopiaTekFarma(banco, outroOperador), copiaAutomatica);
    const autoria = await cliente.query<{ modified_by: string }>(
      "SELECT modified_by FROM atendeia_audit_logs WHERE action='tekfarma_copia_atualizada' AND modified_by=$1 AND is_deleted=false",
      [systemUserId],
    );
    assert.deepEqual(autoria.rows, [{ modified_by: systemUserId }]);
  } finally {
    await cliente.close();
  }
});

test("PostgreSQL 16: cópia TekFarma descarta leitura tardia e publica repetição só uma vez", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/atendefarma_test");
  const primeiroCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const segundoCliente = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const primeiroBanco = drizzlePostgres(primeiroCliente);
  const segundoBanco = drizzlePostgres(segundoCliente);
  try {
    assert.match((await primeiroCliente`SHOW server_version`)[0].server_version, /^16\./);
    await applyMigrations(primeiroBanco);
    const ator = await criarAtor(primeiroBanco);
    const versaoAntiga = await iniciarLeituraTekFarma(primeiroBanco, ator);
    const versaoNova = await iniciarLeituraTekFarma(segundoBanco, ator);
    assert.ok(BigInt(versaoNova) > BigInt(versaoAntiga));

    // A leitura antiga terminou depois, mas sua versão foi reservada antes da nova.
    const nova = copiaFicticia("Última cópia válida");
    assert.deepEqual(await salvarCopiaTekFarma(segundoBanco, ator, { versao: versaoNova, ...nova }), { gravada: true, copia: nova });
    const antiga = copiaFicticia("Cópia antiga que terminou depois", "2026-01-02T13:00:00.000Z");
    assert.deepEqual(await salvarCopiaTekFarma(primeiroBanco, ator, { versao: versaoAntiga, ...antiga }), { gravada: false, copia: nova });
    assert.deepEqual(await lerCopiaTekFarma(primeiroBanco, ator), nova);

    const terceiraVersao = await iniciarLeituraTekFarma(primeiroBanco, ator);
    const terceira = copiaFicticia("Atualização entregue duas vezes");
    const entrada = { versao: terceiraVersao, ...terceira };
    const repeticoes = await Promise.all([salvarCopiaTekFarma(primeiroBanco, ator, entrada), salvarCopiaTekFarma(segundoBanco, ator, entrada)]);
    assert.deepEqual(repeticoes.map(resultado => resultado.gravada).sort(), [false, true]);
    assert.deepEqual(repeticoes.map(resultado => resultado.copia), [terceira, terceira]);
    const [estado] = await primeiroCliente`
      SELECT count(*)::int total FROM atendeia_tekfarma_estoque_copias WHERE is_deleted=false
    `;
    assert.equal(estado.total, 1);
    const [auditoria] = await primeiroCliente`
      SELECT count(*)::int total FROM atendeia_audit_logs
      WHERE action='tekfarma_copia_atualizada' AND modified_by=${ator.userId} AND is_deleted=false
    `;
    assert.equal(auditoria.total, 2);
  } finally {
    await Promise.all([primeiroCliente.end(), segundoCliente.end()]);
  }
});
