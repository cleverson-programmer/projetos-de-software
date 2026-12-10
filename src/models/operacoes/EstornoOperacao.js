import { Operacao } from './Operacao.js';
import { criarErro } from '../../utils/erros.js';

/**
 * Comando: operação compensatória de outra operação já efetivada.
 *
 * Não apaga nada: pede à operação original que gere a sua compensação (`origem.compensar`),
 * grava uma nova transação do tipo ESTORNO ligada à original e marca a original como ESTORNADA.
 * dados: { motivo, tipoOrigem, descricaoOrigem, quantidade, alunoId, professorId }
 */
export class EstornoOperacao extends Operacao {
  static TIPO = 'ESTORNO';

  /** @param {object} props  @param {Operacao | null} [props.origem] operação a ser revertida */
  constructor({ origem = null, ...props }) {
    super({ ...props, tipo: EstornoOperacao.TIPO });
    this.origem = origem;
    if (origem && this.operacaoOrigemId === null) {
      this.operacaoOrigemId = origem.id;
    }
  }

  /** Cria o estorno de `origem`, copiando os dados necessários para o histórico. */
  static de(origem, { solicitanteId, motivo }) {
    return new EstornoOperacao({
      origem,
      solicitanteId,
      dados: {
        motivo,
        tipoOrigem: origem.tipo,
        descricaoOrigem: origem.getDescricao(),
        quantidade: origem.dados.quantidade,
        alunoId: origem.dados.alunoId,
        professorId: origem.dados.professorId,
      },
    });
  }

  get rotuloTipo() {
    return 'Estorno';
  }

  executar(contexto) {
    if (!this.origem) {
      throw criarErro(500, 'Estorno sem a operação original carregada.');
    }
    if (!this.origem.podeSerEstornada()) {
      throw criarErro(409, 'Esta operação não pode ser estornada.');
    }
    const resultado = this.origem.compensar(contexto, this);
    contexto.operacaoDAO.marcarEstornada(this.origem.id);
    return resultado;
  }

  getDescricao() {
    const origem = this.dados.descricaoOrigem ? ` de: ${this.dados.descricaoOrigem}` : '';
    return `Estorno da operação #${this.operacaoOrigemId}${origem}`;
  }
}
