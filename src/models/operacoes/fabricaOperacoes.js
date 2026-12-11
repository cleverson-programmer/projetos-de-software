import { TransferenciaMoedasOperacao } from './TransferenciaMoedasOperacao.js';
import { ResgateVantagemOperacao } from './ResgateVantagemOperacao.js';
import { EstornoOperacao } from './EstornoOperacao.js';

const CLASSES = {
  [TransferenciaMoedasOperacao.TIPO]: TransferenciaMoedasOperacao,
  [ResgateVantagemOperacao.TIPO]: ResgateVantagemOperacao,
  [EstornoOperacao.TIPO]: EstornoOperacao,
};

/** Reconstrói o comando gravado na tabela operacoes, para ser executado, cancelado ou estornado depois. */
export function operacaoDeRegistro(row) {
  const Classe = CLASSES[row.tipo];
  if (!Classe) throw new Error('Tipo de operação desconhecido: ' + row.tipo);
  return new Classe({
    id: row.id, status: row.status, solicitanteId: row.solicitante_id, solicitanteNome: row.solicitante_nome ?? null,
    dados: row.dados || {}, transacaoId: row.transacao_id, operacaoOrigemId: row.operacao_origem_id,
    estornoId: row.estorno_id ?? null, agendadaPara: row.agendada_para, mensagemErro: row.mensagem_erro,
    criadaEm: row.criada_em, atualizadaEm: row.atualizada_em,
  });
}
