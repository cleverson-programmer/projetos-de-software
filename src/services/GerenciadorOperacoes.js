import { getDatabase, withTransaction } from '../config/database.js';
import { executarOperacao } from './OperacaoService.js';
import { OperacaoDAO } from '../dao/OperacaoDAO.js';
import { ResgateDAO } from '../dao/ResgateDAO.js';
import { EstornoOperacao } from '../models/operacoes/EstornoOperacao.js';
import { MOTIVO_ESTORNO_MAXIMO } from '../config/regras.js';
import * as v from '../utils/validation.js';

const PERFIS_HISTORICO = ['ALUNO', 'PROFESSOR', 'ADMIN'];

/**
 * GoF Command — Invoker. Recebe qualquer Operacao e cuida de registrá-la, executá-la (agora ou no horário agendado),
 * cancelá-la enquanto pendente e estorná-la depois de efetivada, sem conhecer as regras de cada tipo.
 * Os receivers (DAOs e o cliente da transação) chegam às operações pelo contexto.
 */
export class GerenciadorOperacoes {
  constructor({ operacaoDAO = new OperacaoDAO(), resgateDAO = new ResgateDAO() } = {}) {
    this.operacaoDAO = operacaoDAO;
    this.resgateDAO = resgateDAO;
  }

  contexto(agora = new Date()) {
    return {
      agora, operacaoDAO: this.operacaoDAO, resgateDAO: this.resgateDAO,
      carregarOperacao: (client, id, opcoes) => this.operacaoDAO.buscar(client, id, opcoes),
    };
  }

  /** Registra (Pendente) e executa no mesmo cliente: o status muda junto com a movimentação financeira. */
  async executarNoCliente(client, operacao, agora = new Date()) {
    if (operacao.id === null) await this.operacaoDAO.inserir(client, operacao);
    const resultado = await operacao.executar(client, this.contexto(agora));
    await this.operacaoDAO.marcarEfetivada(client, operacao);
    return { ...resultado, operacaoId: operacao.id };
  }

  /** Execução imediata, protegida pela chave de idempotência da requisição. */
  async executarImediata(actor, chave, operacao) {
    let iniciada = false;
    try {
      return await executarOperacao(actor, chave, operacao.tipo, operacao.dados, (client) => {
        iniciada = true;
        return this.executarNoCliente(client, operacao);
      });
    } catch (error) {
      if (iniciada) await this.#registrarFalha(operacao, error);
      throw error;
    }
  }

  /** Registra a operação como Pendente para ser executada no horário escolhido. */
  async agendar(actor, chave, operacao) {
    const assinatura = { ...operacao.dados, agendadaPara: operacao.agendadaPara.toISOString() };
    return executarOperacao(actor, chave, operacao.tipo + '_AGENDADA', assinatura, async (client) => {
      await this.operacaoDAO.inserir(client, operacao);
      return { agendada: true, operacao: operacao.toJSON(actor) };
    });
  }

  /** Executa as operações agendadas vencidas. Cada uma em sua transação; a falha fica registrada no histórico. */
  async executarAgendadas(limite = 20) {
    const totais = { executadas: 0, falhas: 0 };
    for (let count = 0; count < limite; count++) {
      const resultado = await withTransaction(async (client) => {
        const operacao = await this.operacaoDAO.proximaAgendada(client);
        if (!operacao) return null;
        await client.query('SAVEPOINT executar_agendada');
        try {
          await this.executarNoCliente(client, operacao);
          return 'executadas';
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT executar_agendada');
          if (!error.statusCode) console.error('Operação agendada com falha:', operacao.id, error.code || error.name);
          const mensagem = error.statusCode && error.statusCode < 500 ? error.message : 'Falha inesperada ao executar a operação.';
          await this.operacaoDAO.marcarFalha(client, operacao, mensagem.slice(0, 500));
          return 'falhas';
        }
      });
      if (!resultado) break;
      totais[resultado]++;
    }
    return totais;
  }

  #verificarPerfil(actor) {
    if (!PERFIS_HISTORICO.includes(actor.tipo)) v.fail(403, 'Histórico de operações disponível para alunos, professores e administradores.');
  }

  #visivel(actor, operacao) {
    return Boolean(operacao) && (actor.tipo === 'ADMIN' || operacao.envolve(actor.id));
  }

  async listar(actor, antesDe) {
    this.#verificarPerfil(actor);
    const operacoes = await this.operacaoDAO.listar(getDatabase(), actor, antesDe ? v.id(antesDe) : null);
    return {
      operacoes: operacoes.slice(0, 50).map((operacao) => operacao.toJSON(actor)),
      proximo: operacoes.length > 50 ? operacoes[49].id : null,
    };
  }

  async buscar(actor, id) {
    this.#verificarPerfil(actor);
    const operacao = await this.operacaoDAO.buscar(getDatabase(), v.id(id));
    if (!this.#visivel(actor, operacao)) v.fail(404, 'Operação não encontrada.');
    return operacao.toJSON(actor);
  }

  async cancelar(actor, id) {
    this.#verificarPerfil(actor);
    return withTransaction(async (client) => {
      const operacao = await this.operacaoDAO.buscar(client, v.id(id), { bloquear: true });
      if (!this.#visivel(actor, operacao)) v.fail(404, 'Operação não encontrada.');
      if (actor.tipo !== 'ADMIN' && operacao.solicitanteId !== actor.id) v.fail(403, 'Somente quem solicitou a operação ou um administrador pode cancelá-la.');
      if (!operacao.podeSerCancelada()) v.fail(409, 'Somente operações pendentes podem ser canceladas.');
      await this.operacaoDAO.marcarCancelada(client, operacao);
      return operacao.toJSON(actor);
    });
  }

  /** Estorno administrativo (POST /api/operacoes/:id/estornar). */
  async estornar(actor, id, motivo) {
    if (actor.tipo !== 'ADMIN') v.fail(403, 'Somente administradores podem estornar operações.');
    return this.reverter(actor, v.id(id), v.text(motivo, 'o motivo do estorno', MOTIVO_ESTORNO_MAXIMO));
  }

  /** Cria e executa a operação de estorno. Também usada quando o aluno cancela o próprio resgate. */
  async reverter(actor, operacaoId, motivo) {
    const origem = await this.operacaoDAO.buscar(getDatabase(), operacaoId);
    if (!origem) v.fail(404, 'Operação não encontrada.');
    origem.verificarEstornavel();
    const estorno = EstornoOperacao.de(origem, { solicitanteId: actor.id, motivo });
    let iniciada = false;
    try {
      const resultado = await withTransaction((client) => {
        iniciada = true;
        return this.executarNoCliente(client, estorno);
      });
      return { ...resultado, operacao: estorno.toJSON(actor) };
    } catch (error) {
      if (iniciada) await this.#registrarFalha(estorno, error);
      throw error;
    }
  }

  /** A transação foi desfeita; a tentativa fica no histórico como Falha, com o motivo. */
  async #registrarFalha(operacao, error) {
    if (!(error.statusCode >= 400 && error.statusCode < 500)) return;
    try {
      Object.assign(operacao, { id: null, mensagemErro: String(error.message).slice(0, 500) });
      await this.operacaoDAO.inserir(getDatabase(), operacao, 'FALHA');
    } catch (falha) {
      console.error('Histórico de operações: falha não registrada.', falha.code || falha.name);
    }
  }
}
