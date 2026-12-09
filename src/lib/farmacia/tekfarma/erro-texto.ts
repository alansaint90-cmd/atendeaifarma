export class ErroDeTextoFirebird extends Error {
  constructor() {
    super("O Firebird não conseguiu converter o texto da consulta de estoque.");
  }
}
