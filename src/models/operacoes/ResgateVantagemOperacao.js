import { Operacao } from './Operacao.js';

/**
 * Comando: aluno resgata uma vantagem (gera o cupom e o ResgateVantagem em "Aguardando utilização").
 * dados: { alunoId, vantagemId, quantidade, alunoNome, vantagemNome, empresaNome }
 */
export class ResgateVantagemOperacao extends Operacao {
  static TIPO = 'RESGATE_VANTAGEM';

  constructor(props) {
    super({ ...props, tipo: ResgateVantagemOperacao.TIPO });
  }

  get rotuloTipo() {
    return 'Resgate de vantagem';
  }

  get estornavel() {
    return true;
  }

  executar({ transacaoDAO, agora }) {
    const resultado = transacaoDAO.registrarResgate({
      alunoId: this.dados.alunoId,
      vantagemId: this.dados.vantagemId,
      agora,
    });
    return { transacaoId: resultado.resgate.id, ...resultado };
  }

  async notificar(resultado, emailService) {
    const { resgate, vantagem, aluno, empresa } = resultado;
    const codigo = resgate.codigoCupom;
    const dadosVantagem = { nome: vantagem.nome, custoMoedas: vantagem.custoMoedas, empresaNome: empresa.nome };

    const [emailAlunoEnviado, emailEmpresaEnviado] = await Promise.all([
      emailService.enviarCupomAluno({ aluno, vantagem: dadosVantagem, codigo }),
      emailService.enviarConferenciaParceiro({
        empresa,
        aluno,
        vantagem: dadosVantagem,
        codigo,
        dataHora: resgate.dataHora,
      }),
    ]);
    return { emailAlunoEnviado, emailEmpresaEnviado };
  }

  /**
   * Cancela o cupom (transição do State) e devolve as moedas ao aluno.
   * Só é possível enquanto o resgate estiver "Aguardando utilização" e dentro do prazo.
   */
  compensar({ transacaoDAO, agora }, estorno) {
    const resultado = transacaoDAO.registrarEstornoResgate({
      transacaoOrigemId: this.transacaoId,
      solicitanteId: estorno.solicitanteId,
      motivo: estorno.dados.motivo,
      agora,
    });
    return { transacaoId: resultado.estorno.id, ...resultado };
  }

  getDescricao() {
    const nome = this.dados.vantagemNome ? ` "${this.dados.vantagemNome}"` : '';
    const aluno = this.dados.alunoNome ? ` por ${this.dados.alunoNome}` : '';
    return `Resgate da vantagem${nome}${aluno} (${this.dados.quantidade} moedas)`;
  }
}
