import { Operacao } from './Operacao.js';

/**
 * Comando: professor envia moedas a um aluno.
 * dados: { professorId, alunoId, quantidade, motivo, professorNome, alunoNome }
 */
export class EnvioMoedasOperacao extends Operacao {
  static TIPO = 'ENVIO_MOEDAS';

  constructor(props) {
    super({ ...props, tipo: EnvioMoedasOperacao.TIPO });
  }

  get rotuloTipo() {
    return 'Envio de moedas';
  }

  get estornavel() {
    return true;
  }

  executar({ transacaoDAO }) {
    const { professorId, alunoId, quantidade, motivo } = this.dados;
    const resultado = transacaoDAO.registrarTransferencia({ professorId, alunoId, quantidade, motivo });
    return { transacaoId: resultado.transferencia.id, ...resultado };
  }

  async notificar(resultado, emailService) {
    const emailEnviado = await emailService.notificarRecebimento({
      aluno: resultado.aluno,
      professor: resultado.professor,
      quantidade: Number(this.dados.quantidade),
      motivo: this.dados.motivo,
      novoSaldo: resultado.saldoAluno,
    });
    return { emailEnviado };
  }

  /** Devolve as moedas ao professor, debitando o aluno. */
  compensar({ transacaoDAO }, estorno) {
    const resultado = transacaoDAO.registrarEstornoTransferencia({
      transacaoOrigemId: this.transacaoId,
      solicitanteId: estorno.solicitanteId,
      motivo: estorno.dados.motivo,
    });
    return { transacaoId: resultado.estorno.id, ...resultado };
  }

  getDescricao() {
    const de = this.dados.professorNome ? ` de ${this.dados.professorNome}` : '';
    const para = this.dados.alunoNome ? ` para ${this.dados.alunoNome}` : '';
    return `Envio de ${this.dados.quantidade} moedas${de}${para}`;
  }
}
