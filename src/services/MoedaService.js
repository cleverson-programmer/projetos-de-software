import { getDatabase, withTransaction } from '../config/database.js';
import { sincronizarCreditos } from './CreditoService.js';
import { GerenciadorOperacoes } from './GerenciadorOperacoes.js';
import { TransferenciaMoedasOperacao } from '../models/operacoes/TransferenciaMoedasOperacao.js';
import { AGENDAMENTO_MAXIMO_DIAS, DIA_MS } from '../config/regras.js';
import * as v from '../utils/validation.js';

function dataAgendamento(valor, agora = new Date()) {
  if (valor === undefined || valor === null || valor === '') return null;
  const data = typeof valor === 'string' ? new Date(valor) : null;
  if (!data || Number.isNaN(data.getTime())) v.fail(400, 'Data de agendamento inválida.');
  if (data.getTime() <= agora.getTime()) v.fail(400, 'Escolha uma data futura para o agendamento.');
  if (data.getTime() > agora.getTime() + AGENDAMENTO_MAXIMO_DIAS * DIA_MS) v.fail(400, 'O envio pode ser agendado para até ' + AGENDAMENTO_MAXIMO_DIAS + ' dias.');
  return data;
}

export class MoedaService {
  constructor({ gerenciador = new GerenciadorOperacoes() } = {}) { this.gerenciador = gerenciador; }

  /** Client do Command: cria a operação e a entrega ao invoker, para agora ou para o horário agendado. */
  async transferir(actor, dados, chave) {
    if (actor.tipo !== 'PROFESSOR') v.fail(403, 'Somente professores podem enviar moedas.');
    const alunoId = v.id(dados.alunoId);
    const quantidade = v.integer(dados.quantidade, 'Quantidade');
    const motivo = v.text(dados.motivo, 'motivo do reconhecimento', 2000);
    const agendadaPara = dataAgendamento(dados.agendarPara);
    const operacao = new TransferenciaMoedasOperacao({
      solicitanteId: actor.id, agendadaPara, dados: { professorId: actor.id, alunoId, quantidade, motivo },
    });
    if (!agendadaPara) return this.gerenciador.executarImediata(actor, chave, operacao);

    // O saldo é conferido na execução; no agendamento, valida-se apenas o aluno escolhido.
    const aluno = (await getDatabase().query(
      'SELECT u.nome, a.rg FROM alunos a JOIN usuarios u ON u.id = a.usuario_id JOIN professores p ON p.instituicao_id = a.instituicao_id WHERE a.usuario_id = $1 AND p.usuario_id = $2 AND u.ativo',
      [alunoId, actor.id]
    )).rows[0];
    if (!aluno) v.fail(404, 'Selecione um aluno da sua instituição.');
    if (!aluno.rg || aluno.rg.trim().length < 4) v.fail(422, 'O aluno precisa completar seu cadastro com o RG.');
    const professor = (await getDatabase().query('SELECT nome FROM usuarios WHERE id = $1', [actor.id])).rows[0];
    Object.assign(operacao.dados, { alunoNome: aluno.nome, professorNome: professor.nome });
    return this.gerenciador.agendar(actor, chave, operacao);
  }

  async extrato(actor, antesDe) {
    if (!['ALUNO', 'PROFESSOR'].includes(actor.tipo)) v.fail(403, 'Extrato disponível para alunos e professores.');
    if (actor.tipo === 'PROFESSOR') await sincronizarCreditos(actor.id);
    const cursor = antesDe ? v.id(antesDe) : null;
    const table = actor.tipo === 'PROFESSOR' ? 'professores' : 'alunos';
    return withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const saldo = (await client.query('SELECT saldo_moedas FROM ' + table + ' WHERE usuario_id = $1', [actor.id])).rows[0]?.saldo_moedas;
    // Estornos aparecem como novas linhas; a transação original permanece e é marcada como estornada.
    const estornos = ' LEFT JOIN estornos e ON e.transacao_id = t.id LEFT JOIN estornos ee ON ee.transacao_origem_id = t.id LEFT JOIN transferencias_moedas tmo ON tmo.transacao_id = e.transacao_origem_id';
    let sql;
    if (actor.tipo === 'PROFESSOR') {
      sql = "SELECT t.id, t.data_hora, t.tipo, t.quantidade, CASE WHEN t.tipo IN ('CREDITO', 'ESTORNO') THEN t.quantidade ELSE -t.quantidade END AS delta, COALESCE(tm.motivo, e.motivo) AS motivo, u.nome AS contraparte, c.semestre, NULL::text AS codigo_cupom, NULL::text AS status_resgate, e.transacao_origem_id, CASE WHEN e.transacao_id IS NULL THEN NULL ELSE 'TRANSFERENCIA' END AS tipo_origem, ee.transacao_id IS NOT NULL AS estornada FROM transacoes t LEFT JOIN transferencias_moedas tm ON tm.transacao_id = t.id" + estornos + " LEFT JOIN usuarios u ON u.id = COALESCE(tm.aluno_id, tmo.aluno_id) LEFT JOIN creditos_semestrais c ON c.transacao_id = t.id WHERE (tm.professor_id = $1 OR c.professor_id = $1 OR tmo.professor_id = $1) AND ($2::bigint IS NULL OR t.id < $2) ORDER BY t.id DESC LIMIT 51";
    } else {
      sql = "SELECT t.id, t.data_hora, t.tipo, t.quantidade, CASE WHEN t.tipo = 'RESGATE' OR tmo.transacao_id IS NOT NULL THEN -t.quantidade ELSE t.quantidade END AS delta, COALESCE(tm.motivo, e.motivo, r.vantagem_nome, va.nome) AS motivo, COALESCE(prof.nome, r.empresa_nome, emp.nome) AS contraparte, NULL::text AS semestre, r.codigo_cupom, CASE WHEN t.tipo = 'RESGATE' THEN r.status END AS status_resgate, e.transacao_origem_id, CASE WHEN e.transacao_id IS NULL THEN NULL WHEN tmo.transacao_id IS NOT NULL THEN 'TRANSFERENCIA' ELSE 'RESGATE' END AS tipo_origem, ee.transacao_id IS NOT NULL AS estornada FROM transacoes t LEFT JOIN transferencias_moedas tm ON tm.transacao_id = t.id" + estornos + " LEFT JOIN usuarios prof ON prof.id = COALESCE(tm.professor_id, tmo.professor_id) LEFT JOIN resgates_vantagens r ON r.transacao_id = COALESCE(e.transacao_origem_id, t.id) LEFT JOIN vantagens va ON va.id = r.vantagem_id LEFT JOIN usuarios emp ON emp.id = va.empresa_id WHERE (tm.aluno_id = $1 OR r.aluno_id = $1 OR tmo.aluno_id = $1) AND ($2::bigint IS NULL OR t.id < $2) ORDER BY t.id DESC LIMIT 51";
    }
    const { rows } = await client.query(sql, [actor.id, cursor]);
    return {
      saldoMoedas: saldo,
      transacoes: rows.slice(0, 50).map((row) => ({
        id: Number(row.id), dataHora: row.data_hora, tipo: row.tipo, quantidade: row.quantidade, delta: row.delta,
        motivo: row.motivo, contraparte: row.contraparte, semestre: row.semestre, codigoCupom: row.codigo_cupom,
        statusResgate: row.status_resgate, tipoOrigem: row.tipo_origem, estornada: row.estornada,
        transacaoOrigemId: row.transacao_origem_id === null ? null : Number(row.transacao_origem_id),
      })),
      proximo: rows.length > 50 ? Number(rows[49].id) : null,
    };
    });
  }
}
