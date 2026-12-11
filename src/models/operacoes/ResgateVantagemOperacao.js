import crypto from 'node:crypto';
import { Operacao } from './Operacao.js';
import { ResgateVantagem, cupomDTO } from '../ResgateVantagem.js';
import { PRAZO_VALIDADE_CUPOM_DIAS } from '../../config/regras.js';
import { emailsDoCupom, emailsCancelamentoResgate } from '../../services/NotificacaoService.js';
import { fail } from '../../utils/validation.js';

const SALDO_MAXIMO = 2147483647;

/** Comando concreto: resgate de uma vantagem pelo aluno, com emissão de cupom. */
export class ResgateVantagemOperacao extends Operacao {
  static TIPO = 'RESGATE';
  static ROTULO = 'Resgate de vantagem';
  static ESTORNAVEL = true;

  envolvidos() { return [this.dados.alunoId, this.dados.empresaId].filter(Boolean).map(Number); }
  quantidade() { return this.dados.custoEsperado ?? null; }

  descricao() {
    if (!this.dados.vantagemNome) return 'Resgate da vantagem #' + this.dados.vantagemId;
    return this.dados.vantagemNome + ' (' + this.dados.empresaNome + ')' + (this.dados.alunoNome ? ' para ' + this.dados.alunoNome : '');
  }

  async executar(client, { agora, resgateDAO }) {
    const { alunoId, vantagemId, custoEsperado } = this.dados;
    const vantagem = (await client.query(
      'SELECT va.*, u.nome AS empresa_nome FROM vantagens va JOIN usuarios u ON u.id = va.empresa_id WHERE va.id = $1 AND va.ativa AND u.ativo FOR UPDATE OF va',
      [vantagemId]
    )).rows[0];
    if (!vantagem) fail(404, 'Esta vantagem não está mais disponível.');
    if (vantagem.custo_moedas !== custoEsperado) fail(409, 'O custo desta vantagem foi alterado. Atualize o catálogo antes de resgatar.');
    const aluno = (await client.query('SELECT a.* FROM alunos a JOIN usuarios u ON u.id = a.usuario_id WHERE a.usuario_id = $1 AND u.ativo FOR UPDATE OF a', [alunoId])).rows[0];
    if (!aluno || !aluno.rg || aluno.rg.trim().length < 4) fail(422, 'Complete seu cadastro com o RG antes de resgatar.');
    if (aluno.saldo_moedas < vantagem.custo_moedas) fail(409, 'Seu saldo é insuficiente para resgatar esta vantagem.');
    const transacao = (await client.query("INSERT INTO transacoes (quantidade, tipo) VALUES ($1, 'RESGATE') RETURNING id", [vantagem.custo_moedas])).rows[0];

    // State: o resgate nasce "Solicitado" e passa a "Aguardando utilização" com o prazo de validade.
    const resgate = new ResgateVantagem({
      transacaoId: transacao.id, alunoId, empresaId: vantagem.empresa_id, vantagemId,
      codigoCupom: 'ME-' + crypto.randomBytes(16).toString('hex').toUpperCase(),
    });
    resgate.solicitar(agora, PRAZO_VALIDADE_CUPOM_DIAS);
    await resgateDAO.inserir(client, resgate, { vantagemNome: vantagem.nome, empresaNome: vantagem.empresa_nome });
    await client.query('UPDATE alunos SET saldo_moedas = saldo_moedas - $1 WHERE usuario_id = $2', [vantagem.custo_moedas, alunoId]);
    const row = await resgateDAO.buscarCupom(client, transacao.id);
    await emailsDoCupom(client, row);

    this.transacaoId = Number(transacao.id);
    this.dados = {
      ...this.dados, alunoNome: row.aluno_nome, vantagemNome: vantagem.nome, empresaId: Number(vantagem.empresa_id),
      empresaNome: vantagem.empresa_nome, codigoCupom: resgate.codigoCupom,
    };
    return { cupom: { ...cupomDTO(row, { tipo: 'ALUNO' }, agora), emailsPendentes: 2 }, saldoMoedas: aluno.saldo_moedas - vantagem.custo_moedas };
  }

  /** O cancelamento do cupom passa pelo State: só um resgate "Aguardando utilização" pode ser compensado. */
  async compensar(client, estorno, { agora, resgateDAO }) {
    const row = await resgateDAO.buscarCupom(client, this.transacaoId, { bloquear: true });
    const resgate = ResgateVantagem.fromRow(row);
    const anterior = resgate.status;
    resgate.cancelar(agora);
    await resgateDAO.salvarTransicao(client, resgate, anterior);
    const aluno = (await client.query('SELECT saldo_moedas FROM alunos WHERE usuario_id = $1 FOR UPDATE', [row.aluno_id])).rows[0];
    if (aluno.saldo_moedas > SALDO_MAXIMO - row.quantidade) fail(409, 'O saldo do aluno ultrapassaria o limite permitido.');
    const transacao = (await client.query("INSERT INTO transacoes (quantidade, tipo) VALUES ($1, 'ESTORNO') RETURNING id", [row.quantidade])).rows[0];
    await client.query('INSERT INTO estornos (transacao_id, transacao_origem_id, solicitante_id, motivo) VALUES ($1, $2, $3, $4)',
      [transacao.id, this.transacaoId, estorno.solicitanteId, estorno.dados.motivo]);
    await client.query('UPDATE alunos SET saldo_moedas = saldo_moedas + $1 WHERE usuario_id = $2', [row.quantidade, row.aluno_id]);
    await emailsCancelamentoResgate(client, { estornoId: transacao.id, row, motivo: estorno.dados.motivo });
    const atualizado = { ...row, status: resgate.status, cancelado_em: resgate.canceladoEm };
    return {
      transacaoId: Number(transacao.id), quantidade: row.quantidade,
      cupom: cupomDTO(atualizado, { tipo: 'ALUNO' }, agora), saldoMoedas: aluno.saldo_moedas + row.quantidade,
    };
  }
}
