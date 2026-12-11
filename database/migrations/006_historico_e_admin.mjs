import { Usuario } from '../../src/models/Usuario.js';
import { password, email as validateEmail } from '../../src/utils/validation.js';

// Release 3: adapta os dados existentes ao ciclo de vida do resgate (2.3) e ao histórico de operações (2.6),
// e cria a conta administrativa que realiza estornos. Não altera saldos nem transações.
export async function up(client) {
  // Cupons já confirmados antes da Release 3 passam ao estado final "Confirmado".
  await client.query("UPDATE resgates_vantagens SET status = 'CONFIRMADO' WHERE confirmado_em IS NOT NULL AND status = 'AGUARDANDO_UTILIZACAO'");

  // Transferências e resgates anteriores entram no histórico como operações efetivadas.
  await client.query(`
    INSERT INTO operacoes (tipo, status, solicitante_id, envolvidos, dados, transacao_id, criada_em, atualizada_em)
    SELECT 'TRANSFERENCIA', 'EFETIVADA', tm.professor_id, ARRAY[tm.professor_id, tm.aluno_id],
           jsonb_build_object('professorId', tm.professor_id, 'professorNome', prof.nome, 'alunoId', tm.aluno_id,
                              'alunoNome', aluno.nome, 'quantidade', t.quantidade, 'motivo', tm.motivo),
           t.id, t.data_hora, t.data_hora
    FROM transferencias_moedas tm
    JOIN transacoes t ON t.id = tm.transacao_id
    JOIN usuarios prof ON prof.id = tm.professor_id
    JOIN usuarios aluno ON aluno.id = tm.aluno_id
    WHERE NOT EXISTS (SELECT 1 FROM operacoes o WHERE o.transacao_id = t.id)
    ORDER BY t.id`);
  await client.query(`
    INSERT INTO operacoes (tipo, status, solicitante_id, envolvidos, dados, transacao_id, criada_em, atualizada_em)
    SELECT 'RESGATE', 'EFETIVADA', r.aluno_id, ARRAY[r.aluno_id, va.empresa_id],
           jsonb_build_object('alunoId', r.aluno_id, 'alunoNome', aluno.nome, 'vantagemId', r.vantagem_id,
                              'vantagemNome', COALESCE(r.vantagem_nome, va.nome), 'empresaId', va.empresa_id,
                              'empresaNome', COALESCE(r.empresa_nome, emp.nome), 'custoEsperado', t.quantidade,
                              'codigoCupom', r.codigo_cupom),
           t.id, t.data_hora, t.data_hora
    FROM resgates_vantagens r
    JOIN transacoes t ON t.id = r.transacao_id
    JOIN vantagens va ON va.id = r.vantagem_id
    JOIN usuarios aluno ON aluno.id = r.aluno_id
    JOIN usuarios emp ON emp.id = va.empresa_id
    WHERE NOT EXISTS (SELECT 1 FROM operacoes o WHERE o.transacao_id = t.id)
    ORDER BY t.id`);

  // Conta administrativa: mesma convenção das contas iniciais (DEFAULT_* antes da primeira execução).
  const login = 'admin.demo';
  const created = await client.query(
    "INSERT INTO usuarios (nome, email, login, senha_hash, tipo) VALUES ($1, $2, $3, $4, 'ADMIN') ON CONFLICT DO NOTHING RETURNING id",
    ['Administrador', validateEmail(process.env.DEFAULT_ADMIN_EMAIL || 'admin.demo@example.test'), login,
      Usuario.gerarHashSenha(password(process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@123456'))]
  );
  if (!created.rowCount) {
    const existente = (await client.query('SELECT tipo FROM usuarios WHERE lower(login) = $1', [login])).rows[0];
    if (!existente) throw new Error('Email da conta administrativa já está associado a outro login.');
    if (existente.tipo !== 'ADMIN') throw new Error('Login inicial já pertence a outro perfil: ' + login);
  }
}
