import { EnvioMoedasOperacao } from './EnvioMoedasOperacao.js';
import { ResgateVantagemOperacao } from './ResgateVantagemOperacao.js';
import { EstornoOperacao } from './EstornoOperacao.js';

/** Tipo gravado em `operacoes.tipo` -> classe do comando. */
const CLASSES_POR_TIPO = {
  [EnvioMoedasOperacao.TIPO]: EnvioMoedasOperacao,
  [ResgateVantagemOperacao.TIPO]: ResgateVantagemOperacao,
  [EstornoOperacao.TIPO]: EstornoOperacao,
};

/** Reconstrói o comando correto a partir de uma linha da tabela `operacoes`. */
export function operacaoDeRegistro(row) {
  if (!row) return null;
  const Classe = CLASSES_POR_TIPO[row.tipo];
  if (!Classe) {
    throw new Error(`Tipo de operação desconhecido: ${row.tipo}`);
  }

  let dados = {};
  try {
    dados = row.dados ? JSON.parse(row.dados) : {};
  } catch {
    dados = {};
  }

  return new Classe({
    id: row.id,
    status: row.status,
    solicitanteId: row.solicitante_id,
    solicitanteNome: row.solicitante_nome ?? null,
    dados,
    transacaoId: row.transacao_id,
    operacaoOrigemId: row.operacao_origem_id,
    agendadaPara: row.agendada_para,
    mensagemErro: row.mensagem_erro,
    criadaEm: row.criada_em,
    atualizadaEm: row.atualizada_em,
  });
}
