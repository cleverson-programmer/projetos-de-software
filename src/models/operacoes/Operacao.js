import { criarErro } from '../../utils/erros.js';

/** Situações de uma operação (tabela `operacoes.status`). */
export const STATUS_OPERACAO = Object.freeze({
  PENDENTE: 'PENDENTE',
  EFETIVADA: 'EFETIVADA',
  CANCELADA: 'CANCELADA',
  FALHA: 'FALHA',
  ESTORNADA: 'ESTORNADA',
});

const ROTULOS_STATUS = {
  PENDENTE: 'Pendente',
  EFETIVADA: 'Efetivada',
  CANCELADA: 'Cancelada',
  FALHA: 'Falha',
  ESTORNADA: 'Estornada',
};

/**
 * Padrão GoF Command — funcionalidade 2.6 (histórico e reversão de operações).
 *
 * Cada operação de negócio (envio de moedas, resgate de vantagem, estorno) vira um objeto
 * com os seus próprios dados e o método `executar(contexto)`. Assim ela pode ser registrada,
 * consultada, agendada, cancelada enquanto pendente e revertida, sem que quem a solicita
 * (controller, job, administrador) saiba como ela é executada.
 *
 * - Invoker:   `OperacaoService` (registra, executa, cancela e estorna).
 * - Receivers: DAOs recebidos em `contexto` (`transacaoDAO`, `operacaoDAO`).
 * - Comandos:  `EnvioMoedasOperacao`, `ResgateVantagemOperacao`, `EstornoOperacao`.
 */
export class Operacao {
  constructor({
    id = null,
    tipo,
    status = STATUS_OPERACAO.PENDENTE,
    solicitanteId = null,
    solicitanteNome = null,
    dados = {},
    transacaoId = null,
    operacaoOrigemId = null,
    agendadaPara = null,
    mensagemErro = null,
    criadaEm = null,
    atualizadaEm = null,
  }) {
    this.id = id === null ? null : Number(id);
    this.tipo = tipo;
    this.status = status;
    this.solicitanteId = solicitanteId === null ? null : Number(solicitanteId);
    this.solicitanteNome = solicitanteNome;
    this.dados = dados ?? {};
    this.transacaoId = transacaoId === null ? null : Number(transacaoId);
    this.operacaoOrigemId = operacaoOrigemId === null ? null : Number(operacaoOrigemId);
    this.agendadaPara = agendadaPara;
    this.mensagemErro = mensagemErro;
    this.criadaEm = criadaEm;
    this.atualizadaEm = atualizadaEm;
  }

  /** Rótulo do tipo para a interface (cada subclasse define o seu). */
  get rotuloTipo() {
    return this.tipo;
  }

  /**
   * Executa a operação. Roda DENTRO de uma transação do banco aberta pelo invoker.
   * @param {{ transacaoDAO: any, operacaoDAO: any, agora: Date }} _contexto
   * @returns {{ transacaoId: number }} resultado (a transação financeira gerada e detalhes)
   */
  executar(_contexto) {
    throw new Error(`Operação ${this.tipo} não implementa executar().`);
  }

  /**
   * Ações posteriores ao COMMIT (e-mails). Nunca deve lançar.
   * @returns {Promise<Record<string, unknown>>}
   */
  async notificar(_resultado, _emailService) {
    return {};
  }

  /** Se a operação, depois de efetivada, admite uma operação compensatória. */
  get estornavel() {
    return false;
  }

  /**
   * Gera a compensação financeira desta operação (Information Expert: ela conhece origem,
   * destino e valor). Chamado por `EstornoOperacao.executar`, dentro da mesma transação.
   * @param {{ transacaoDAO: any, agora: Date }} _contexto
   * @param {Operacao} _estorno a operação de estorno em execução
   */
  compensar(_contexto, _estorno) {
    throw criarErro(409, 'Este tipo de operação não pode ser estornado.');
  }

  podeSerCancelada() {
    return this.status === STATUS_OPERACAO.PENDENTE;
  }

  podeSerEstornada() {
    return this.status === STATUS_OPERACAO.EFETIVADA && this.estornavel;
  }

  /** Ids dos usuários envolvidos (para o histórico de cada um). */
  envolve(usuarioId) {
    const id = Number(usuarioId);
    return this.solicitanteId === id || Number(this.dados.alunoId) === id || Number(this.dados.professorId) === id;
  }

  getDescricao() {
    return `Operação ${this.tipo}`;
  }

  toJSON() {
    return {
      id: this.id,
      tipo: this.tipo,
      tipoRotulo: this.rotuloTipo,
      status: this.status,
      statusRotulo: ROTULOS_STATUS[this.status] ?? this.status,
      descricao: this.getDescricao(),
      quantidade: this.dados.quantidade === undefined ? undefined : Number(this.dados.quantidade),
      motivo: this.dados.motivo ?? undefined,
      solicitanteId: this.solicitanteId,
      solicitanteNome: this.solicitanteNome ?? undefined,
      transacaoId: this.transacaoId,
      operacaoOrigemId: this.operacaoOrigemId ?? undefined,
      agendadaPara: this.agendadaPara ?? undefined,
      mensagemErro: this.mensagemErro ?? undefined,
      criadaEm: this.criadaEm,
      atualizadaEm: this.atualizadaEm,
      podeCancelar: this.podeSerCancelada(),
      podeEstornar: this.podeSerEstornada(),
    };
  }
}
