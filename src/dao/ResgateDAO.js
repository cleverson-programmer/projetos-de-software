import { getDatabase } from '../config/database.js';
import { ResgateVantagem } from '../models/ResgateVantagem.js';
import { criarErro } from '../utils/erros.js';

const SELECT_RESGATE = `
  SELECT t.id, t.data_hora, t.quantidade,
         rv.aluno_id, rv.vantagem_id, rv.codigo_cupom, rv.status, rv.expira_em, rv.confirmado_em, rv.cancelado_em,
         v.nome AS vantagem_nome, v.empresa_id,
         ue.nome AS empresa_nome, ua.nome AS aluno_nome
  FROM resgates_vantagens rv
  INNER JOIN transacoes t ON t.id = rv.transacao_id
  INNER JOIN vantagens v ON v.id = rv.vantagem_id
  INNER JOIN usuarios ue ON ue.id = v.empresa_id
  INNER JOIN usuarios ua ON ua.id = rv.aluno_id`;

/**
 * DAO do ciclo de vida dos resgates (funcionalidade 2.3).
 * Grava as transições decididas pelos objetos de estado com UPDATE condicional
 * (`WHERE status = <anterior>`), para que duas transições concorrentes não se sobreponham.
 */
export class ResgateDAO {
  /** @returns {ResgateVantagem | null} */
  buscarPorId(id) {
    const row = getDatabase().prepare(`${SELECT_RESGATE} WHERE rv.transacao_id = ?`).get(Number(id));
    return ResgateVantagem.fromRow(row);
  }

  /**
   * Persiste o novo estado do resgate. Lança 409 se o resgate não estiver mais em `statusAnterior`.
   * Pode ser chamado dentro de `withTransaction` (usa a mesma conexão).
   */
  salvarTransicao(resgate, statusAnterior) {
    const resultado = getDatabase()
      .prepare(
        `UPDATE resgates_vantagens
         SET status = ?, confirmado_em = ?, cancelado_em = ?
         WHERE transacao_id = ? AND status = ?`
      )
      .run(resgate.status, resgate.confirmadoEm ?? null, resgate.canceladoEm ?? null, resgate.id, statusAnterior);
    if (Number(resultado.changes) !== 1) {
      throw criarErro(409, 'O resgate foi alterado por outra operação. Atualize a página e tente novamente.');
    }
  }

  /**
   * Resgates "Aguardando utilização" cujo prazo terminou antes de `agoraTexto` (UTC, formato do banco).
   * @returns {ResgateVantagem[]}
   */
  buscarAguardandoVencidos(agoraTexto) {
    return getDatabase()
      .prepare(
        `${SELECT_RESGATE}
         WHERE rv.status = 'AGUARDANDO_UTILIZACAO' AND rv.expira_em IS NOT NULL AND rv.expira_em < ?
         ORDER BY rv.expira_em`
      )
      .all(agoraTexto)
      .map((row) => ResgateVantagem.fromRow(row));
  }
}
