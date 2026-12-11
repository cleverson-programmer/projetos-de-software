import { operacaoDeRegistro } from '../models/operacoes/fabricaOperacoes.js';
import { fail } from '../utils/validation.js';

const SELECT = "SELECT o.*, u.nome AS solicitante_nome, (SELECT e.id FROM operacoes e WHERE e.operacao_origem_id = o.id AND e.status = 'EFETIVADA' ORDER BY e.id LIMIT 1) AS estorno_id FROM operacoes o JOIN usuarios u ON u.id = o.solicitante_id";

export class OperacaoDAO {
  async inserir(client, operacao, status = 'PENDENTE') {
    const row = (await client.query(
      'INSERT INTO operacoes (tipo, status, solicitante_id, envolvidos, dados, operacao_origem_id, agendada_para, mensagem_erro) VALUES ($1, $2, $3, $4::bigint[], $5::jsonb, $6, $7, $8) RETURNING id, status, criada_em, atualizada_em',
      [operacao.tipo, status, operacao.solicitanteId, operacao.envolvidos(), JSON.stringify(operacao.dados), operacao.operacaoOrigemId, operacao.agendadaPara, operacao.mensagemErro]
    )).rows[0];
    Object.assign(operacao, { id: Number(row.id), status: row.status, criadaEm: row.criada_em, atualizadaEm: row.atualizada_em });
    return operacao;
  }

  async buscar(client, id, { bloquear = false } = {}) {
    const row = (await client.query(SELECT + ' WHERE o.id = $1' + (bloquear ? ' FOR UPDATE OF o' : ''), [id])).rows[0];
    return row ? operacaoDeRegistro(row) : null;
  }

  async buscarPorTransacao(client, transacaoId) {
    const row = (await client.query(SELECT + ' WHERE o.transacao_id = $1', [transacaoId])).rows[0];
    return row ? operacaoDeRegistro(row) : null;
  }

  /** Próximo envio agendado vencido; SKIP LOCKED permite várias réplicas sem execução dupla. */
  async proximaAgendada(client) {
    const row = (await client.query(SELECT + " WHERE o.status = 'PENDENTE' AND o.agendada_para <= NOW() ORDER BY o.agendada_para, o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED")).rows[0];
    return row ? operacaoDeRegistro(row) : null;
  }

  async listar(client, actor, antesDe) {
    const { rows } = await client.query(
      SELECT + ' WHERE ($1::boolean OR $2 = ANY(o.envolvidos)) AND ($3::bigint IS NULL OR o.id < $3) ORDER BY o.id DESC LIMIT 51',
      [actor.tipo === 'ADMIN', actor.id, antesDe]
    );
    return rows.map(operacaoDeRegistro);
  }

  async #mudarStatus(client, operacao, { de, para, campos = '', valores = [] }) {
    const result = await client.query(
      'UPDATE operacoes SET status = $2, atualizada_em = NOW()' + campos + ' WHERE id = $1 AND status = $3 RETURNING atualizada_em',
      [operacao.id, para, de, ...valores]
    );
    if (!result.rowCount) fail(409, 'A operação foi alterada por outra solicitação. Atualize a página.');
    operacao.status = para;
    operacao.atualizadaEm = result.rows[0].atualizada_em;
  }

  marcarEfetivada(client, operacao) {
    return this.#mudarStatus(client, operacao, {
      de: 'PENDENTE', para: 'EFETIVADA', campos: ', transacao_id = $4, dados = $5::jsonb, envolvidos = $6::bigint[], mensagem_erro = NULL',
      valores: [operacao.transacaoId, JSON.stringify(operacao.dados), operacao.envolvidos()],
    });
  }

  marcarFalha(client, operacao, mensagem) {
    operacao.mensagemErro = mensagem;
    return this.#mudarStatus(client, operacao, { de: 'PENDENTE', para: 'FALHA', campos: ', mensagem_erro = $4', valores: [mensagem] });
  }

  marcarCancelada(client, operacao) { return this.#mudarStatus(client, operacao, { de: 'PENDENTE', para: 'CANCELADA' }); }
  marcarEstornada(client, operacao) { return this.#mudarStatus(client, operacao, { de: 'EFETIVADA', para: 'ESTORNADA' }); }
}
