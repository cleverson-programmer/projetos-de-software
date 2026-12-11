import { fail } from '../../utils/validation.js';

export const STATUS_OPERACAO = Object.freeze({
  PENDENTE: 'PENDENTE', EFETIVADA: 'EFETIVADA', CANCELADA: 'CANCELADA', FALHA: 'FALHA', ESTORNADA: 'ESTORNADA',
});
const ROTULOS_STATUS = { PENDENTE: 'Pendente', EFETIVADA: 'Efetivada', CANCELADA: 'Cancelada', FALHA: 'Falhou', ESTORNADA: 'Estornada' };

/**
 * GoF Command — operação de negócio encapsulada como objeto.
 * Guarda quem solicitou e os dados necessários para ser executada depois, por outro objeto (o invoker),
 * e sabe gerar a própria compensação (estorno) sem apagar a transação original.
 */
export class Operacao {
  static TIPO = null;
  static ROTULO = 'Operação';
  static ESTORNAVEL = false;

  constructor({
    id = null, status = STATUS_OPERACAO.PENDENTE, solicitanteId, solicitanteNome = null, dados = {}, transacaoId = null,
    operacaoOrigemId = null, estornoId = null, agendadaPara = null, mensagemErro = null, criadaEm = null, atualizadaEm = null,
  }) {
    Object.assign(this, {
      id: id === null ? null : Number(id), status, solicitanteId: Number(solicitanteId), solicitanteNome, dados: { ...dados },
      transacaoId: transacaoId === null ? null : Number(transacaoId),
      operacaoOrigemId: operacaoOrigemId === null ? null : Number(operacaoOrigemId),
      estornoId: estornoId === null ? null : Number(estornoId), agendadaPara, mensagemErro, criadaEm, atualizadaEm,
    });
  }

  get tipo() { return this.constructor.TIPO; }

  /**
   * Executa a operação no cliente da transação recebido do invoker e devolve o resultado para quem a solicitou.
   * Deve preencher this.transacaoId com a transação financeira gerada.
   */
  async executar(_client, _contexto) {
    throw new Error('Operação sem implementação de executar(): ' + this.tipo);
  }

  /** Compensa esta operação já efetivada. Por padrão, nenhum tipo pode ser estornado. */
  async compensar(_client, _estorno, _contexto) {
    fail(409, 'Operações do tipo "' + this.constructor.ROTULO + '" não podem ser estornadas.');
  }

  /** Usuários que podem consultar a operação no histórico. */
  envolvidos() { return [this.solicitanteId]; }
  envolve(usuarioId) { return this.envolvidos().includes(Number(usuarioId)); }

  descricao() { return this.constructor.ROTULO; }
  quantidade() { return this.dados.quantidade ?? null; }

  podeSerCancelada() { return this.status === STATUS_OPERACAO.PENDENTE; }
  podeSerEstornada() { return this.constructor.ESTORNAVEL && this.status === STATUS_OPERACAO.EFETIVADA; }

  verificarEstornavel() {
    if (!this.constructor.ESTORNAVEL) fail(409, 'Operações do tipo "' + this.constructor.ROTULO + '" não podem ser estornadas.');
    if (this.status === STATUS_OPERACAO.ESTORNADA) fail(409, 'Esta operação já foi estornada.');
    if (this.status === STATUS_OPERACAO.PENDENTE) fail(409, 'Esta operação ainda não foi efetivada. Cancele-a em vez de estorná-la.');
    if (this.status !== STATUS_OPERACAO.EFETIVADA) fail(409, 'Somente operações efetivadas podem ser estornadas.');
  }

  toJSON(actor = null) {
    const admin = actor?.tipo === 'ADMIN';
    return {
      id: this.id, tipo: this.tipo, tipoRotulo: this.constructor.ROTULO, status: this.status, statusRotulo: ROTULOS_STATUS[this.status],
      descricao: this.descricao(), quantidade: this.quantidade(), motivo: this.dados.motivo ?? null,
      solicitante: { id: this.solicitanteId, nome: this.solicitanteNome },
      transacaoId: this.transacaoId, operacaoOrigemId: this.operacaoOrigemId, estornoId: this.estornoId,
      agendadaPara: this.agendadaPara, mensagemErro: this.mensagemErro, criadaEm: this.criadaEm, atualizadaEm: this.atualizadaEm,
      podeCancelar: Boolean(actor) && this.podeSerCancelada() && (admin || actor.id === this.solicitanteId),
      podeEstornar: admin && this.podeSerEstornada(),
    };
  }
}
