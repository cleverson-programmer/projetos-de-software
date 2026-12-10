import { ResgateDAO } from '../dao/ResgateDAO.js';
import { OperacaoDAO } from '../dao/OperacaoDAO.js';
import { OperacaoService } from './OperacaoService.js';
import { criarErro } from '../utils/erros.js';
import { paraTextoBanco } from '../utils/datas.js';
import { inteiroPositivo } from '../utils/validacao.js';

const MOTIVO_CANCELAMENTO_ALUNO = 'Cancelamento do resgate solicitado pelo aluno.';

/**
 * Casos de uso do ciclo de vida dos resgates (funcionalidade 2.3).
 *
 * Quem decide se cada evento é permitido é o objeto de estado do resgate (padrão State);
 * este serviço só carrega o resgate, confere a permissão do usuário, dispara o evento e grava.
 * O cancelamento, que devolve moedas, é feito como uma operação de estorno (padrão Command),
 * para que a devolução fique registrada no histórico financeiro.
 */
export class ResgateService {
  constructor({
    resgateDAO = new ResgateDAO(),
    operacaoDAO = new OperacaoDAO(),
    operacaoService = null,
    relogio = () => new Date(),
  } = {}) {
    this.resgateDAO = resgateDAO;
    this.operacaoDAO = operacaoDAO;
    this.operacaoService = operacaoService ?? new OperacaoService({ operacaoDAO, relogio });
    this.relogio = relogio;
  }

  /** A empresa dona da vantagem confirma que o cupom foi utilizado. */
  confirmar(empresaId, resgateId) {
    const agora = this.relogio();
    const resgate = this.#carregar(resgateId);
    if (resgate.empresaId !== Number(empresaId)) {
      throw criarErro(403, 'Este cupom não pertence a uma vantagem da sua empresa.');
    }
    this.#expirarSeVencido(resgate, agora);

    const statusAnterior = resgate.status;
    resgate.confirmar(agora);
    this.resgateDAO.salvarTransicao(resgate, statusAnterior);
    return resgate;
  }

  /** O aluno cancela um cupom ainda não utilizado e recebe as moedas de volta. */
  async cancelar(alunoId, resgateId) {
    const agora = this.relogio();
    const resgate = this.#carregar(resgateId);
    if (resgate.alunoId !== Number(alunoId)) {
      throw criarErro(403, 'Você só pode cancelar os seus próprios resgates.');
    }
    this.#expirarSeVencido(resgate, agora);
    // Pergunta ao estado (numa cópia) se o cancelamento é permitido, antes de abrir a operação.
    resgate.clonar().cancelar(agora);

    const operacao = this.operacaoDAO.buscarPorTransacao(resgate.id);
    if (!operacao) {
      throw criarErro(409, 'Operação de origem do resgate não encontrada.');
    }
    const { resultado, operacao: estorno } = await this.operacaoService.estornar(
      operacao.id,
      { id: Number(alunoId), tipo: 'ALUNO' },
      MOTIVO_CANCELAMENTO_ALUNO
    );
    return { resgate: resultado.resgate, saldoAluno: resultado.saldoAluno, operacao: estorno };
  }

  /**
   * Marca como expirados os cupons "Aguardando utilização" cujo prazo terminou.
   * @returns {number} quantidade de resgates expirados
   */
  expirarVencidos() {
    const agora = this.relogio();
    let expirados = 0;
    for (const resgate of this.resgateDAO.buscarAguardandoVencidos(paraTextoBanco(agora))) {
      try {
        const statusAnterior = resgate.status;
        resgate.expirar(agora);
        this.resgateDAO.salvarTransicao(resgate, statusAnterior);
        expirados += 1;
      } catch (erro) {
        // Outro processo mudou o resgate entre a consulta e a gravação: segue para o próximo.
        console.warn(`[Resgates] não foi possível expirar o resgate ${resgate.id}: ${erro.message}`);
      }
    }
    return expirados;
  }

  /**
   * Se o prazo do cupom já terminou e ele ainda aguardava utilização, grava a expiração
   * (que o job ainda não tinha feito) e recusa o evento pedido.
   */
  #expirarSeVencido(resgate, agora) {
    const copia = resgate.clonar();
    try {
      copia.expirar(agora); // o próprio estado recusa se não estiver vencido ou não aguardar utilização
    } catch {
      return;
    }
    this.resgateDAO.salvarTransicao(copia, resgate.status);
    throw criarErro(409, 'O prazo de utilização deste cupom terminou; o resgate foi marcado como expirado.');
  }

  #carregar(id) {
    const idValido = inteiroPositivo(id);
    const resgate = idValido === null ? null : this.resgateDAO.buscarPorId(idValido);
    if (!resgate) {
      throw criarErro(404, 'Resgate não encontrado.');
    }
    return resgate;
  }
}
