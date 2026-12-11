import { Operacao } from './Operacao.js';
import { fail } from '../../utils/validation.js';

/**
 * Comando concreto: reversão de uma operação efetivada.
 * Não desfaz nada diretamente: pede à operação original que gere a própria compensação.
 */
export class EstornoOperacao extends Operacao {
  static TIPO = 'ESTORNO';
  static ROTULO = 'Estorno';
  static ESTORNAVEL = false;

  static de(origem, { solicitanteId, motivo }) {
    return new EstornoOperacao({
      solicitanteId, operacaoOrigemId: origem.id,
      dados: {
        operacaoOrigemId: origem.id, tipoOrigem: origem.tipo, descricaoOrigem: origem.descricao(),
        envolvidosOrigem: origem.envolvidos(), quantidade: origem.quantidade(), motivo,
      },
    });
  }

  envolvidos() { return [...new Set([this.solicitanteId, ...(this.dados.envolvidosOrigem || []).map(Number)])]; }

  descricao() { return 'Estorno da operação #' + this.dados.operacaoOrigemId + ': ' + (this.dados.descricaoOrigem || ''); }

  async executar(client, contexto) {
    const origem = await contexto.carregarOperacao(client, this.operacaoOrigemId, { bloquear: true });
    if (!origem) fail(404, 'Operação não encontrada.');
    origem.verificarEstornavel();
    const resultado = await origem.compensar(client, this, contexto);
    await contexto.operacaoDAO.marcarEstornada(client, origem);
    this.transacaoId = resultado.transacaoId;
    this.dados = { ...this.dados, quantidade: resultado.quantidade };
    return { ...resultado, operacaoOrigemId: origem.id };
  }
}
