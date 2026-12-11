import { Operacao } from './Operacao.js';
import { creditarNoCliente } from '../../services/CreditoService.js';
import { emailTransferencia, emailsEstornoTransferencia } from '../../services/NotificacaoService.js';
import { fail } from '../../utils/validation.js';

const SALDO_MAXIMO = 2147483647;

/** Comando concreto: envio de moedas do professor para um aluno (imediato ou agendado). */
export class TransferenciaMoedasOperacao extends Operacao {
  static TIPO = 'TRANSFERENCIA';
  static ROTULO = 'Envio de moedas';
  static ESTORNAVEL = true;

  envolvidos() { return [this.dados.professorId, this.dados.alunoId].map(Number); }

  descricao() {
    return this.dados.quantidade + ' moedas de ' + (this.dados.professorNome || 'professor') + ' para ' + (this.dados.alunoNome || 'aluno');
  }

  async executar(client, { agora }) {
    const { professorId, alunoId, quantidade, motivo } = this.dados;
    await creditarNoCliente(client, agora, professorId);
    const professor = (await client.query(
      'SELECT p.*, u.nome FROM professores p JOIN usuarios u ON u.id = p.usuario_id WHERE p.usuario_id = $1 AND u.ativo FOR UPDATE OF p',
      [professorId]
    )).rows[0];
    if (!professor) fail(403, 'Conta de professor indisponível.');
    const aluno = (await client.query(
      'SELECT a.*, u.nome, u.email FROM alunos a JOIN usuarios u ON u.id = a.usuario_id WHERE a.usuario_id = $1 AND u.ativo FOR UPDATE OF a',
      [alunoId]
    )).rows[0];
    if (!aluno || aluno.instituicao_id !== professor.instituicao_id) fail(404, 'Selecione um aluno da sua instituição.');
    if (!aluno.rg || aluno.rg.trim().length < 4) fail(422, 'O aluno precisa completar seu cadastro com o RG.');
    if (professor.saldo_moedas < quantidade) fail(409, 'Seu saldo é insuficiente para este envio.');
    if (aluno.saldo_moedas > SALDO_MAXIMO - quantidade) fail(409, 'O saldo do aluno ultrapassaria o limite permitido.');
    const transacao = (await client.query("INSERT INTO transacoes (quantidade, tipo) VALUES ($1, 'TRANSFERENCIA') RETURNING id, data_hora", [quantidade])).rows[0];
    await client.query('INSERT INTO transferencias_moedas (transacao_id, professor_id, aluno_id, motivo) VALUES ($1, $2, $3, $4)', [transacao.id, professorId, alunoId, motivo]);
    await client.query('UPDATE professores SET saldo_moedas = saldo_moedas - $1 WHERE usuario_id = $2', [quantidade, professorId]);
    await client.query('UPDATE alunos SET saldo_moedas = saldo_moedas + $1 WHERE usuario_id = $2', [quantidade, alunoId]);
    await emailTransferencia(client, { transacaoId: transacao.id, aluno, professorNome: professor.nome, quantidade, motivo });
    this.transacaoId = Number(transacao.id);
    this.dados = { ...this.dados, professorNome: professor.nome, alunoNome: aluno.nome };
    return { transacaoId: this.transacaoId, quantidade, aluno: aluno.nome, motivo, saldoMoedas: professor.saldo_moedas - quantidade, dataHora: transacao.data_hora };
  }

  /** Information Expert: só o envio conhece origem, destino e valor para gerar o movimento inverso. */
  async compensar(client, estorno) {
    const { professorId, alunoId } = this.dados;
    const quantidade = (await client.query('SELECT quantidade FROM transacoes WHERE id = $1', [this.transacaoId])).rows[0].quantidade;
    const professor = (await client.query(
      'SELECT p.saldo_moedas, u.nome, u.email FROM professores p JOIN usuarios u ON u.id = p.usuario_id WHERE p.usuario_id = $1 FOR UPDATE OF p', [professorId]
    )).rows[0];
    const aluno = (await client.query(
      'SELECT a.saldo_moedas, u.nome, u.email FROM alunos a JOIN usuarios u ON u.id = a.usuario_id WHERE a.usuario_id = $1 FOR UPDATE OF a', [alunoId]
    )).rows[0];
    if (aluno.saldo_moedas < quantidade) fail(409, 'Estorno não permitido: o aluno já utilizou parte dessas moedas e o saldo ficaria negativo.');
    if (professor.saldo_moedas > SALDO_MAXIMO - quantidade) fail(409, 'O saldo do professor ultrapassaria o limite permitido.');
    const transacao = (await client.query("INSERT INTO transacoes (quantidade, tipo) VALUES ($1, 'ESTORNO') RETURNING id", [quantidade])).rows[0];
    await client.query('INSERT INTO estornos (transacao_id, transacao_origem_id, solicitante_id, motivo) VALUES ($1, $2, $3, $4)',
      [transacao.id, this.transacaoId, estorno.solicitanteId, estorno.dados.motivo]);
    await client.query('UPDATE alunos SET saldo_moedas = saldo_moedas - $1 WHERE usuario_id = $2', [quantidade, alunoId]);
    await client.query('UPDATE professores SET saldo_moedas = saldo_moedas + $1 WHERE usuario_id = $2', [quantidade, professorId]);
    await emailsEstornoTransferencia(client, { estornoId: transacao.id, aluno, professor, quantidade, motivo: estorno.dados.motivo });
    return { transacaoId: Number(transacao.id), quantidade };
  }
}
