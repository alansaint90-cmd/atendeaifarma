const marcadorInicial = /^[-\u2010-\u2015]+\s*/u;
const anotacaoDaDescricao = /\s*\/\s*OUT\s+([^/]+?)\s*\/\s*\(\s*ND\s*\)$/iu;
const publico = /\b(?:ADULTO|INFANTIL)\b/u;
const publicoInicial = /^(?:ADULTO|INFANTIL) /u;
const varianteDeCadastro = /^(?:SOD(?:IC[AO])?|MONOH?IDRATAD[AO]|MICRONIZAD[AO]) /u;
const formaInicial = /^(?:GTS|GOTAS?|SPRAY|SOL(?: |[.-]\s*)NASAL|SOLUCAO(?: NASAL)?|SOL|SUSP(?:ENSAO)?|XPE|XAROPE|LIQ(?:UID[AO])?|CPR?S?|COMPRIMIDOS?|CAPS(?:ULAS?)?|ORODISPERSIV(?:EL|EIS)|AMP(?:OLAS?)?|INJETAVEL|CR(?:EME)?|POM(?:ADA)?|GEL|ENV(?:ELOPE)?|CX|CAIXA|FR(?:ASCO)?|SACHE(?:S)?|PASTILHAS?|CARTELAS?|PO|POTES?|BISNAGAS?|BARRAS?)(?=[ .-]|$)\.?\s*/u;
const medidaInicial = /^(?:(?:C\/|PCT\s*)?\s*\d+(?:[.,]\d+)*\s*(?:X\s*\d+\s*)?(?:(?:MG|MCG|G|UI|ML|%)(?:\s*\/\s*(?:\d+(?:[.,]\d+)*\s*)?(?:ML|G))?|(?:CPR?S?|CAPS(?:ULAS?)?|UN(?:ID(?:ADES?)?)?|AMP(?:OLAS?)?|SACHES?|COMPRIMIDOS?|DOSES?|M|CM|MM|L)))(?=\s|$)/u;
const unidadePacoteInicial = /^(?:C\/|PCT\s*)\s*\d+(?=\s|$)/u;
const associacao = /[+&]|(?:^|\s)E\s|\bCOM\s+\p{L}|(?:^|\s|\bC)\/\s*\p{L}/u;
const outraConcentracao = /\b\d+(?:[.,]\d+)*\s*(?:MG|MCG|G|UI)\b/u;
const nomeTolerante = /^[A-Z]{7,38}$/u;
export const separadorDeMarcaTekFarma = " - ";

export function normalizarNomeTekFarma(valor: string) {
  return valor.trim().replace(marcadorInicial, "").normalize("NFD").replace(/\p{M}/gu, "")
    .toUpperCase().replace(/[\u2010-\u2015]/gu, "-").replace(/’/gu, "'").replace(/\s+/gu, " ");
}

export function descricaoTekFarma(resposta: string, busca: string) {
  const descricao = resposta.trim().replace(marcadorInicial, "");
  const anotacao = anotacaoDaDescricao.exec(descricao);
  // Remover apenas metadados que repetem a identidade buscada.
  return anotacao && normalizarNomeTekFarma(anotacao[1]) === normalizarNomeTekFarma(busca)
    ? descricao.slice(0, anotacao.index).trimEnd() : descricao;
}

function temApresentacao(detalhe: string) {
  const forma = formaInicial.exec(detalhe);
  const depoisDaForma = forma ? detalhe.slice(forma[0].length) : detalhe;
  const medida = medidaInicial.exec(depoisDaForma) ?? unidadePacoteInicial.exec(depoisDaForma);
  if (!forma && !medida) return false;

  // A concentração inicial pode identificar a oferta. Uma segunda medida de
  // princípio ativo sem qualificador comercial torna a apresentação ambígua.
  if (medida) return !outraConcentracao.test(depoisDaForma.slice(medida[0].length));
  const medidaDepoisDaForma = outraConcentracao.exec(depoisDaForma);
  return !medidaDepoisDaForma || !outraConcentracao.test(depoisDaForma.slice(
    medidaDepoisDaForma.index + medidaDepoisDaForma[0].length,
  ));
}

function temComplementoDeMarca(detalhe: string) {
  // O separador editorial permite que a marca seja seguida pelo nome ou uma
  // descrição do conteúdo, desde que também exista uma apresentação legível.
  let restante = detalhe;
  for (let palavras = 0; palavras <= 4; palavras++) {
    if (temApresentacao(restante)) return true;
    const palavra = /^[A-Z]+(?:[-'][A-Z]+)* /u.exec(restante);
    if (!palavra) break;
    restante = restante.slice(palavra[0].length);
  }
  return false;
}

function correspondeAoNome(completa: string, buscado: string) {
  if (completa === buscado) return true;
  const prefixo = `${buscado} `;
  if (!completa.startsWith(prefixo)) return false;

  const detalhe = completa.slice(prefixo.length);
  const semVariante = detalhe.replace(varianteDeCadastro, "");
  const complemento = publico.test(buscado) ? semVariante : semVariante.replace(publicoInicial, "");
  if (associacao.test(complemento) || publico.test(complemento)) return false;
  if (complemento.startsWith("-")) return temComplementoDeMarca(complemento.slice(1).trimStart());
  return temApresentacao(complemento);
}

function complementoDaMarca(descricao: string) {
  const indice = descricao.indexOf(separadorDeMarcaTekFarma);
  if (indice <= 0 || associacao.test(descricao.slice(0, indice))) return "";
  return descricao.slice(indice + separadorDeMarcaTekFarma.length);
}

export function apresentacaoDoNomeTekFarma(descricao: string, nome: string) {
  const buscado = normalizarNomeTekFarma(nome);
  if (!buscado) return false;
  const completa = normalizarNomeTekFarma(descricaoTekFarma(descricao, buscado));
  if (/\bADULTO\b/u.test(completa) && /\bINFANTIL\b/u.test(completa)) return false;
  return correspondeAoNome(completa, buscado) || correspondeAoNome(complementoDaMarca(completa), buscado);
}

export function comecaPeloNomeTekFarma(descricao: string, nome: string) {
  const texto = normalizarNomeTekFarma(descricao);
  return [texto, complementoDaMarca(texto)].some(parte => parte === nome || parte.startsWith(`${nome} `));
}

export function nomeInicialTekFarma(descricao: string) {
  return normalizarNomeTekFarma(descricao).split(" ", 1)[0];
}

export function nomeComErroUnicoTekFarma(busca: string, nome: string) {
  const informado = normalizarNomeTekFarma(busca);
  const cadastrado = normalizarNomeTekFarma(nome);
  if (informado === cadastrado || !nomeTolerante.test(informado) || !nomeTolerante.test(cadastrado)) return false;

  const [menor, maior] = informado.length <= cadastrado.length ? [informado, cadastrado] : [cadastrado, informado];
  const diferenca = maior.length - menor.length;
  if (diferenca > 1) return false;
  let indice = 0;
  while (indice < menor.length && menor[indice] === maior[indice]) indice++;

  if (diferenca === 1) return menor.slice(indice) === maior.slice(indice + 1);
  if (menor.slice(indice + 1) === maior.slice(indice + 1)) return true;
  return menor[indice] === maior[indice + 1] && menor[indice + 1] === maior[indice]
    && menor.slice(indice + 2) === maior.slice(indice + 2);
}
