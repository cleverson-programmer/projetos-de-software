import { getDatabase, withTransaction } from '../config/database.js';
import { GerenciadorOperacoes } from './GerenciadorOperacoes.js';
import { emailsDoCupom } from './NotificacaoService.js';
import { ResgateDAO, SELECT_CUPOM } from '../dao/ResgateDAO.js';
import { OperacaoDAO } from '../dao/OperacaoDAO.js';
import { ResgateVantagem, cupomDTO } from '../models/ResgateVantagem.js';
import { CUPOM_VENCIDO } from '../models/resgate/EstadosResgate.js';
import { ResgateVantagemOperacao } from '../models/operacoes/ResgateVantagemOperacao.js';
import * as v from '../utils/validation.js';

export { emailsDoCupom };

function checarPerfil(actor) {
  if (!['ALUNO', 'EMPRESA'].includes(actor.tipo)) v.fail(403, 'Cupons disponíveis para alunos e empresas.');
}
function autorizado(actor, row) {
  return actor.tipo === 'ALUNO' ? Number(row.aluno_id) === actor.id : Number(row.empresa_id) === actor.id;
}

/** Expira cupons vencidos. Usa o relógio do banco, o mesmo da seleção. */
export async function expirarResgatesVencidos(limite = 100) {
  const dao = new ResgateDAO();
  return withTransaction(async (client) => {
    const agora = (await client.query('SELECT NOW() AS agora')).rows[0].agora;
    const ids = await dao.idsVencidos(client, limite);
    for (const id of ids) {
      const resgate = ResgateVantagem.fromRow(await dao.buscarCupom(client, id));
      const anterior = resgate.status;
      resgate.expirar(agora);
      await dao.salvarTransicao(client, resgate, anterior);
    }
    return ids.length;
  });
}

/**
 * Casos de uso do cupom. As regras de cada transição ficam nos estados (GoF State);
 * este serviço apenas carrega o resgate, dispara o evento e persiste o resultado.
 */
export class CupomService {
  constructor({ gerenciador = new GerenciadorOperacoes(), resgateDAO = new ResgateDAO(), operacaoDAO = new OperacaoDAO() } = {}) {
    this.gerenciador = gerenciador;
    this.resgates = resgateDAO;
    this.operacoes = operacaoDAO;
  }

  async resgatar(actor, dados, chave) {
    if (actor.tipo !== 'ALUNO') v.fail(403, 'Somente alunos podem resgatar vantagens.');
    const vantagemId = v.id(dados.vantagemId);
    const custoEsperado = v.integer(dados.custoEsperado, 'Custo da vantagem');
    const operacao = new ResgateVantagemOperacao({ solicitanteId: actor.id, dados: { alunoId: actor.id, vantagemId, custoEsperado } });
    return this.gerenciador.executarImediata(actor, chave, operacao);
  }

  async listar(actor, antesDe) {
    checarPerfil(actor);
    const filter = actor.tipo === 'ALUNO' ? 'r.aluno_id = $1' : 'va.empresa_id = $1';
    const cursor = antesDe ? v.id(antesDe) : null;
    const { rows } = await getDatabase().query(
      SELECT_CUPOM.replace(' FROM resgates_vantagens', ", (SELECT count(*) FROM emails_pendentes ep WHERE ep.transacao_id = r.transacao_id AND ep.status = 'PENDENTE') AS emails_pendentes, (SELECT count(*) FROM emails_pendentes ep WHERE ep.transacao_id = r.transacao_id AND ep.status = 'ENVIADO') AS emails_enviados FROM resgates_vantagens") +
        ' WHERE ' + filter + ' AND ($2::bigint IS NULL OR r.transacao_id < $2) ORDER BY r.transacao_id DESC LIMIT 51',
      [actor.id, cursor]
    );
    const summary = (await getDatabase().query(
      "SELECT count(*) AS total, count(*) FILTER (WHERE r.status = 'AGUARDANDO_UTILIZACAO' AND r.expira_em >= NOW()) AS disponiveis, COALESCE(sum(t.quantidade) FILTER (WHERE r.status <> 'CANCELADO'), 0) AS moedas FROM resgates_vantagens r JOIN vantagens va ON va.id = r.vantagem_id JOIN transacoes t ON t.id = r.transacao_id WHERE " + filter,
      [actor.id]
    )).rows[0];
    const agora = new Date();
    return {
      cupons: rows.slice(0, 50).map((row) => cupomDTO(row, actor, agora)), proximo: rows.length > 50 ? Number(rows[49].transacao_id) : null,
      resumo: { total: Number(summary.total), disponiveis: Number(summary.disponiveis), moedas: Number(summary.moedas) },
    };
  }

  async conferir(actor, codigo) {
    if (actor.tipo !== 'EMPRESA') v.fail(403, 'Somente empresas podem conferir cupons.');
    const clean = v.text(codigo, 'código do cupom', 50).toUpperCase();
    const row = (await getDatabase().query(SELECT_CUPOM + ' WHERE r.codigo_cupom = $1 AND va.empresa_id = $2', [clean, actor.id])).rows[0];
    if (!row) v.fail(404, 'Cupom não encontrado para sua empresa.');
    return cupomDTO(row, actor);
  }

  /**
   * Dispara um evento no estado atual. Se o prazo já terminou, o estado recusa o evento e o resgate
   * é marcado como Expirado; essa mudança é gravada e o erro só é devolvido depois do COMMIT.
   */
  async #transicionar(cupomId, actor, evento) {
    const agora = new Date();
    const resultado = await withTransaction(async (client) => {
      const row = await this.resgates.buscarCupom(client, v.id(cupomId), { bloquear: true });
      if (!row || !autorizado(actor, row)) v.fail(404, actor.tipo === 'EMPRESA' ? 'Cupom não encontrado para sua empresa.' : 'Cupom não encontrado.');
      const resgate = ResgateVantagem.fromRow(row);
      const anterior = resgate.status;
      try {
        await evento({ client, row, resgate, anterior, agora });
      } catch (error) {
        if (error.code !== CUPOM_VENCIDO) throw error;
        const atual = ResgateVantagem.fromRow(row);
        atual.expirar(agora);
        await this.resgates.salvarTransicao(client, atual, anterior);
        return { erro: error };
      }
      return { row, resgate };
    });
    if (resultado.erro) throw resultado.erro;
    return resultado;
  }

  async confirmar(actor, cupomId) {
    if (actor.tipo !== 'EMPRESA') v.fail(403, 'Somente empresas podem confirmar a utilização.');
    const { row, resgate } = await this.#transicionar(cupomId, actor, async ({ client, resgate, anterior, agora }) => {
      resgate.confirmar(agora);
      await this.resgates.salvarTransicao(client, resgate, anterior, { confirmadoPor: actor.id });
    });
    return cupomDTO({ ...row, status: resgate.status, confirmado_em: resgate.confirmadoEm }, actor);
  }

  /** O aluno cancela o próprio resgate: o estado autoriza e a devolução das moedas é um estorno (Command). */
  async cancelar(actor, cupomId) {
    if (actor.tipo !== 'ALUNO') v.fail(403, 'Somente o aluno pode cancelar o próprio resgate.');
    const { row } = await this.#transicionar(cupomId, actor, async ({ resgate, agora }) => {
      resgate.clonar().cancelar(agora);
    });
    const operacao = await this.operacoes.buscarPorTransacao(getDatabase(), row.transacao_id);
    if (!operacao) v.fail(409, 'Este resgate não possui operação registrada para cancelamento.');
    const resultado = await this.gerenciador.reverter(actor, operacao.id, 'Cancelamento do resgate solicitado pelo aluno.');
    return { cupom: resultado.cupom, saldoMoedas: resultado.saldoMoedas, operacao: resultado.operacao };
  }

  async reenviar(actor, cupomId) {
    checarPerfil(actor);
    await this.#transicionar(cupomId, actor, async ({ client, row, resgate, agora }) => {
      resgate.reenviar(agora);
      if (Date.now() - new Date(row.ultimo_reenvio_em).getTime() < 60000) v.fail(429, 'Aguarde um minuto antes de solicitar outro envio.');
      const pending = (await client.query('SELECT processando_ate FROM emails_pendentes WHERE transacao_id = $1 FOR UPDATE', [row.transacao_id])).rows;
      if (pending.some((item) => item.processando_ate && new Date(item.processando_ate).getTime() > Date.now())) v.fail(429, 'Um envio já está em processamento. Aguarde alguns instantes.');
      await emailsDoCupom(client, row);
      await client.query(
        "UPDATE emails_pendentes SET status = 'PENDENTE', enviado_em = NULL, tentativas = 0, disponivel_em = NOW(), ultimo_erro = NULL, destinatario = CASE WHEN chave = $2 THEN $4 ELSE $5 END WHERE transacao_id = $1 AND chave IN ($2, $3)",
        [row.transacao_id, 'resgate-aluno:' + row.transacao_id, 'resgate-empresa:' + row.transacao_id, row.aluno_email, row.empresa_email]
      );
      await client.query('UPDATE resgates_vantagens SET ultimo_reenvio_em = NOW() WHERE transacao_id = $1', [row.transacao_id]);
    });
    return { message: 'O cupom será enviado novamente ao aluno e à empresa.' };
  }
}
