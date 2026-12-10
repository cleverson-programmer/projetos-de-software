import { withTransaction } from '../config/database.js';
import { MOTIVO_ESTORNO_TAMANHO_MAXIMO } from '../config/regras.js';
import { OperacaoDAO } from '../dao/OperacaoDAO.js';
import { TransacaoDAO } from '../dao/TransacaoDAO.js';
import { EmailService } from './EmailService.js';
import { STATUS_OPERACAO } from '../models/operacoes/Operacao.js';
import { EstornoOperacao } from '../models/operacoes/EstornoOperacao.js';
import { criarErro } from '../utils/erros.js';
import { paraTextoBanco } from '../utils/datas.js';
import { inteiroPositivo, textoObrigatorio } from '../utils/validacao.js';

/**
 * Invoker do padrão Command (funcionalidade 2.6).
 *
 * Recebe qualquer operação (EnvioMoedasOperacao, ResgateVantagemOperacao, EstornoOperacao) e
 * cuida do ciclo comum a todas, sem conhecer os detalhes de cada uma:
 *   registrar (PENDENTE) -> executar (EFETIVADA | FALHA) -> notificar
 *   cancelar (PENDENTE -> CANCELADA) | estornar (EFETIVADA -> ESTORNADA + operação compensatória)
 */
export class OperacaoService {
  constructor({
    operacaoDAO = new OperacaoDAO(),
    transacaoDAO = new TransacaoDAO(),
    emailService = new EmailService(),
    relogio = () => new Date(),
  } = {}) {
    this.operacaoDAO = operacaoDAO;
    this.transacaoDAO = transacaoDAO;
    this.emailService = emailService;
    this.relogio = relogio;
  }

  /** Registra a operação no histórico como PENDENTE. */
  registrar(operacao) {
    operacao.status = STATUS_OPERACAO.PENDENTE;
    return this.operacaoDAO.inserir(operacao);
  }

  /** Registra a operação para ser executada automaticamente em `quando` (cancelável até lá). */
  agendar(operacao, quando) {
    operacao.agendadaPara = paraTextoBanco(quando);
    return this.registrar(operacao);
  }

  /**
   * Executa uma operação PENDENTE. A execução e a mudança para EFETIVADA acontecem na mesma
   * transação do banco: ou as duas são gravadas, ou nenhuma (ROLLBACK). Em caso de erro a
   * operação fica registrada como FALHA, com o motivo, e o erro é relançado.
   * Os e-mails são enviados depois do COMMIT e nunca desfazem a operação.
   *
   * @returns {Promise<{ operacao: import('../models/operacoes/Operacao.js').Operacao, resultado: any, notificacoes: object }>}
   */
  async executar(operacao) {
    const contexto = {
      transacaoDAO: this.transacaoDAO,
      operacaoDAO: this.operacaoDAO,
      agora: this.relogio(),
    };

    let resultado;
    try {
      resultado = withTransaction(() => {
        const efeito = operacao.executar(contexto);
        this.operacaoDAO.marcarEfetivada(operacao.id, efeito.transacaoId);
        return efeito;
      });
    } catch (erro) {
      const mensagem = erro.statusCode && erro.statusCode < 500 ? erro.message : 'Erro interno ao executar a operação.';
      if (this.operacaoDAO.marcarFalha(operacao.id, mensagem)) {
        operacao.status = STATUS_OPERACAO.FALHA;
        operacao.mensagemErro = mensagem;
      }
      throw erro;
    }

    operacao.status = STATUS_OPERACAO.EFETIVADA;
    operacao.transacaoId = resultado.transacaoId;

    let notificacoes = {};
    try {
      notificacoes = await operacao.notificar(resultado, this.emailService);
    } catch (erro) {
      console.error(`[Operações] falha ao notificar a operação ${operacao.id}:`, erro.message);
    }
    return { operacao, resultado, notificacoes };
  }

  /** Registra e executa imediatamente. */
  async solicitarEExecutar(operacao) {
    this.registrar(operacao);
    return this.executar(operacao);
  }

  /** Executa as operações agendadas cujo horário chegou. Nunca lança. */
  async executarAgendadas() {
    const pendentes = this.operacaoDAO.buscarAgendadasVencidas(paraTextoBanco(this.relogio()));
    let executadas = 0;
    let falhas = 0;
    for (const operacao of pendentes) {
      try {
        await this.executar(operacao);
        executadas += 1;
      } catch (erro) {
        falhas += 1;
        console.warn(`[Operações] operação agendada ${operacao.id} não executada: ${erro.message}`);
      }
    }
    return { executadas, falhas };
  }

  /** Histórico: o administrador vê todas; os demais, as operações em que estão envolvidos. */
  listar(usuario) {
    return usuario.tipo === 'ADMIN'
      ? this.operacaoDAO.listar()
      : this.operacaoDAO.listar({ usuarioId: usuario.id });
  }

  buscar(id, usuario) {
    const operacao = this.#carregar(id);
    if (usuario.tipo !== 'ADMIN' && !operacao.envolve(usuario.id)) {
      throw criarErro(404, 'Operação não encontrada.');
    }
    return operacao;
  }

  /** Cancela uma operação ainda não efetivada. Só quem a solicitou (ou o administrador). */
  cancelar(id, usuario) {
    const operacao = this.#carregar(id);
    if (usuario.tipo !== 'ADMIN' && operacao.solicitanteId !== usuario.id) {
      throw criarErro(403, 'Você só pode cancelar operações solicitadas por você.');
    }
    if (!operacao.podeSerCancelada() || !this.operacaoDAO.marcarCancelada(operacao.id)) {
      throw criarErro(409, 'Somente operações pendentes (ainda não efetivadas) podem ser canceladas.');
    }
    return this.operacaoDAO.buscarPorId(operacao.id);
  }

  /**
   * Estorno: cria e executa a operação compensatória de uma operação efetivada.
   * A transação original é preservada; a nova (tipo ESTORNO) aponta para ela.
   *
   * @param {number} id operação a ser estornada
   * @param {{ id: number, tipo: string }} solicitante quem pede o estorno
   * @param {unknown} motivo
   */
  async estornar(id, solicitante, motivo) {
    const motivoLimpo = textoObrigatorio(motivo);
    if (motivoLimpo === null) {
      throw criarErro(400, 'Informe o motivo do estorno.');
    }
    if (motivoLimpo.length > MOTIVO_ESTORNO_TAMANHO_MAXIMO) {
      throw criarErro(400, `O motivo deve ter no máximo ${MOTIVO_ESTORNO_TAMANHO_MAXIMO} caracteres.`);
    }

    const origem = this.#carregar(id);
    if (!origem.podeSerEstornada()) {
      throw criarErro(
        409,
        origem.status === STATUS_OPERACAO.EFETIVADA
          ? 'Este tipo de operação não pode ser estornado.'
          : 'Somente operações efetivadas e ainda não estornadas podem ser estornadas.'
      );
    }

    const estorno = EstornoOperacao.de(origem, { solicitanteId: solicitante.id, motivo: motivoLimpo });
    return this.solicitarEExecutar(estorno);
  }

  #carregar(id) {
    const idValido = inteiroPositivo(id);
    const operacao = idValido === null ? null : this.operacaoDAO.buscarPorId(idValido);
    if (!operacao) {
      throw criarErro(404, 'Operação não encontrada.');
    }
    return operacao;
  }
}
