import { getDatabase } from '../config/database.js';
import { operacaoDeRegistro } from '../models/operacoes/fabricaOperacoes.js';
import { criarErro } from '../utils/erros.js';

const SELECT_OPERACAO = `
  SELECT o.id, o.tipo, o.status, o.solicitante_id, o.dados, o.transacao_id, o.operacao_origem_id,
         o.agendada_para, o.mensagem_erro, o.criada_em, o.atualizada_em,
         us.nome AS solicitante_nome
  FROM operacoes o
  LEFT JOIN usuarios us ON us.id = o.solicitante_id`;

/** Limite padrão de linhas no histórico. */
const LIMITE_HISTORICO = 300;

/**
 * DAO do histórico de operações (funcionalidade 2.6, padrão Command).
 * As mudanças de status são UPDATEs condicionais ao status anterior: assim uma operação
 * cancelada nunca é executada e uma operação estornada nunca é estornada de novo, mesmo
 * com requisições concorrentes.
 */
export class OperacaoDAO {
  /** Registra a operação (status PENDENTE) e preenche `id`, `criadaEm` e `atualizadaEm`. */
  inserir(operacao) {
    const db = getDatabase();
    const id = Number(
      db
        .prepare(
          `INSERT INTO operacoes (tipo, status, solicitante_id, dados, operacao_origem_id, agendada_para)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          operacao.tipo,
          operacao.status,
          operacao.solicitanteId,
          JSON.stringify(operacao.dados ?? {}),
          operacao.operacaoOrigemId,
          operacao.agendadaPara
        ).lastInsertRowid
    );
    const row = db.prepare('SELECT criada_em, atualizada_em FROM operacoes WHERE id = ?').get(id);
    operacao.id = id;
    operacao.criadaEm = row.criada_em;
    operacao.atualizadaEm = row.atualizada_em;
    return operacao;
  }

  buscarPorId(id) {
    return operacaoDeRegistro(getDatabase().prepare(`${SELECT_OPERACAO} WHERE o.id = ?`).get(Number(id)));
  }

  buscarPorTransacao(transacaoId) {
    return operacaoDeRegistro(
      getDatabase().prepare(`${SELECT_OPERACAO} WHERE o.transacao_id = ?`).get(Number(transacaoId))
    );
  }

  /**
   * Histórico, mais recentes primeiro. Com `usuarioId`, só as operações que o usuário
   * solicitou ou em que aparece como aluno/professor envolvido; sem ele, todas (administrador).
   */
  listar({ usuarioId = null, limite = LIMITE_HISTORICO } = {}) {
    const db = getDatabase();
    if (usuarioId === null) {
      return db
        .prepare(`${SELECT_OPERACAO} ORDER BY o.id DESC LIMIT ?`)
        .all(limite)
        .map(operacaoDeRegistro);
    }
    const id = Number(usuarioId);
    return db
      .prepare(
        `${SELECT_OPERACAO}
         WHERE o.solicitante_id = ?
            OR json_extract(o.dados, '$.alunoId') = ?
            OR json_extract(o.dados, '$.professorId') = ?
         ORDER BY o.id DESC
         LIMIT ?`
      )
      .all(id, id, id, limite)
      .map(operacaoDeRegistro);
  }

  /** Operações agendadas cujo horário chegou (`agoraTexto` UTC no formato do banco). */
  buscarAgendadasVencidas(agoraTexto) {
    return getDatabase()
      .prepare(
        `${SELECT_OPERACAO}
         WHERE o.status = 'PENDENTE' AND o.agendada_para IS NOT NULL AND o.agendada_para <= ?
         ORDER BY o.agendada_para, o.id`
      )
      .all(agoraTexto)
      .map(operacaoDeRegistro);
  }

  /** PENDENTE -> EFETIVADA, ligando a transação gerada. Lança 409 se não estiver mais pendente. */
  marcarEfetivada(id, transacaoId) {
    const alterou = this.#mudarStatus(id, 'PENDENTE', 'EFETIVADA', { transacaoId });
    if (!alterou) {
      throw criarErro(409, 'A operação não está mais pendente: ela foi cancelada ou já executada.');
    }
  }

  /** PENDENTE -> FALHA. Retorna `false` se a operação não estava pendente. */
  marcarFalha(id, mensagem) {
    return this.#mudarStatus(id, 'PENDENTE', 'FALHA', { mensagemErro: String(mensagem).slice(0, 500) });
  }

  /** PENDENTE -> CANCELADA. Retorna `false` se a operação não estava pendente. */
  marcarCancelada(id) {
    return this.#mudarStatus(id, 'PENDENTE', 'CANCELADA');
  }

  /** EFETIVADA -> ESTORNADA. Lança 409 se a operação não estiver efetivada (ex.: já estornada). */
  marcarEstornada(id) {
    if (!this.#mudarStatus(id, 'EFETIVADA', 'ESTORNADA')) {
      throw criarErro(409, 'A operação não está efetivada ou já foi estornada.');
    }
  }

  #mudarStatus(id, de, para, { transacaoId = undefined, mensagemErro = undefined } = {}) {
    const resultado = getDatabase()
      .prepare(
        `UPDATE operacoes
         SET status = ?,
             transacao_id = COALESCE(?, transacao_id),
             mensagem_erro = COALESCE(?, mensagem_erro),
             atualizada_em = CURRENT_TIMESTAMP
         WHERE id = ? AND status = ?`
      )
      .run(para, transacaoId ?? null, mensagemErro ?? null, Number(id), de);
    return Number(resultado.changes) === 1;
  }
}
