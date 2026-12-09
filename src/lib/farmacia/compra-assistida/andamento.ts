import { DESFECHOS_SOLICITACAO, STATUS_ATENDIMENTO_SOLICITACAO } from "../../db/schema/_enums";

export { DESFECHOS_SOLICITACAO, STATUS_ATENDIMENTO_SOLICITACAO };
export type StatusAtendimentoSolicitacao = (typeof STATUS_ATENDIMENTO_SOLICITACAO)[number];
export type DesfechoSolicitacao = (typeof DESFECHOS_SOLICITACAO)[number];

export const TAMANHO_PAGINA_SOLICITACOES = 30;
export const rotulosStatusSolicitacao: Record<StatusAtendimentoSolicitacao, string> = {
  a_concluir: "Pedido a concluir", a_finalizar: "A finalizar", enviado: "Enviado", finalizado: "Pedido finalizado",
};
export const rotulosDesfechoSolicitacao: Record<DesfechoSolicitacao, string> = {
  entregue: "Entregue", recebido: "Recebido", devolvido: "Devolvido",
};

export interface SolicitacaoCompraLista {
  id: string;
  cliente: string;
  telefone: string | null;
  data: string;
  atualizadoEm: string;
  status: StatusAtendimentoSolicitacao;
  desfecho: DesfechoSolicitacao | null;
  conversaId: string;
  endereco: string;
  destinatario: string;
  formaPagamento: "pix" | "dinheiro" | "cartao";
  itens: { descricao: string; quantidade: number }[];
}
