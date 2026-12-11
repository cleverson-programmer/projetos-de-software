import { fail } from '../utils/validation.js';

/** Consulta completa do cupom: snapshot do resgate, valor, participantes e emails. */
export const SELECT_CUPOM = 'SELECT r.*, t.quantidade, t.data_hora, COALESCE(r.vantagem_nome, va.nome) AS vantagem, COALESCE(r.empresa_nome, emp.nome) AS empresa, va.empresa_id, aluno.nome AS aluno_nome, aluno.email AS aluno_email, emp.email AS empresa_email FROM resgates_vantagens r JOIN transacoes t ON t.id = r.transacao_id JOIN vantagens va ON va.id = r.vantagem_id JOIN usuarios aluno ON aluno.id = r.aluno_id JOIN usuarios emp ON emp.id = va.empresa_id';

export class ResgateDAO {
  async buscarCupom(client, transacaoId, { bloquear = false } = {}) {
    return (await client.query(SELECT_CUPOM + ' WHERE r.transacao_id = $1' + (bloquear ? ' FOR UPDATE OF r' : ''), [transacaoId])).rows[0] || null;
  }

  async inserir(client, resgate, { vantagemNome, empresaNome }) {
    await client.query(
      'INSERT INTO resgates_vantagens (transacao_id, aluno_id, vantagem_id, codigo_cupom, vantagem_nome, empresa_nome, status, expira_em) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [resgate.transacaoId, resgate.alunoId, resgate.vantagemId, resgate.codigoCupom, vantagemNome, empresaNome, resgate.status, resgate.expiraEm]
    );
  }

  /** Grava a transição somente se o status ainda for o anterior (proteção contra transições concorrentes). */
  async salvarTransicao(client, resgate, statusAnterior, { confirmadoPor = null } = {}) {
    const result = await client.query(
      'UPDATE resgates_vantagens SET status = $2, confirmado_em = $3, confirmado_por = COALESCE($4, confirmado_por), cancelado_em = $5, expirado_em = $6 WHERE transacao_id = $1 AND status = $7',
      [resgate.transacaoId, resgate.status, resgate.confirmadoEm, confirmadoPor, resgate.canceladoEm, resgate.expiradoEm, statusAnterior]
    );
    if (!result.rowCount) fail(409, 'O cupom foi alterado por outra operação. Atualize a página.');
  }

  async idsVencidos(client, limite) {
    const { rows } = await client.query(
      "SELECT transacao_id FROM resgates_vantagens WHERE status = 'AGUARDANDO_UTILIZACAO' AND expira_em < NOW() ORDER BY expira_em LIMIT $1 FOR UPDATE SKIP LOCKED",
      [limite]
    );
    return rows.map((row) => Number(row.transacao_id));
  }
}
