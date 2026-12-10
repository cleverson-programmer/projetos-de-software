import { Transacao } from './Transacao.js';

/**
 * Transação compensatória (tipo ESTORNO). Não substitui nem apaga a transação original:
 * aponta para ela em `transacaoOrigemId`, preservando o histórico financeiro.
 */
export class EstornoTransacao extends Transacao {
  constructor({
    id = null,
    dataHora = null,
    quantidade,
    transacaoOrigemId,
    tipoOrigem = null,
    motivo = null,
    alunoNome = null,
    professorNome = null,
    vantagemNome = null,
  }) {
    super({ id, dataHora, quantidade, tipo: 'ESTORNO' });
    this.transacaoOrigemId = Number(transacaoOrigemId);
    this.tipoOrigem = tipoOrigem;
    this.motivo = motivo;
    this.alunoNome = alunoNome;
    this.professorNome = professorNome;
    this.vantagemNome = vantagemNome;
  }

  getDescricao() {
    if (this.tipoOrigem === 'RESGATE') {
      const nome = this.vantagemNome ? ` "${this.vantagemNome}"` : '';
      return `Estorno do resgate${nome}: ${this.quantidade} moedas devolvidas ao aluno`;
    }
    return `Estorno do envio #${this.transacaoOrigemId}: ${this.quantidade} moedas devolvidas ao professor`;
  }

  static fromRow(row) {
    if (!row) return null;
    return new EstornoTransacao({
      id: row.id ?? row.transacao_id,
      dataHora: row.data_hora,
      quantidade: row.quantidade,
      transacaoOrigemId: row.transacao_origem_id,
      tipoOrigem: row.tipo_origem ?? null,
      motivo: row.motivo ?? null,
      alunoNome: row.aluno_nome ?? null,
      professorNome: row.professor_nome ?? null,
      vantagemNome: row.vantagem_nome ?? null,
    });
  }

  toJSON() {
    return {
      ...super.toJSON(),
      transacaoOrigemId: this.transacaoOrigemId,
      tipoOrigem: this.tipoOrigem,
      motivo: this.motivo,
      alunoNome: this.alunoNome ?? undefined,
      professorNome: this.professorNome ?? undefined,
      vantagemNome: this.vantagemNome ?? undefined,
    };
  }
}
