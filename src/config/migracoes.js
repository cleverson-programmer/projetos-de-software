import fs from 'node:fs';
import { PRAZO_VALIDADE_CUPOM_DIAS } from './regras.js';

/**
 * Migração idempotente do schema SQLite para a Release 3 (funcionalidades 2.3 e 2.6).
 *
 * Bancos criados antes da Release 3 não têm o perfil ADMIN, o tipo de transação ESTORNO,
 * o status dos resgates nem as tabelas `estornos` e `operacoes`. Esta função traz qualquer
 * banco antigo para o schema atual sem perder dados e pode rodar a cada abertura (não faz
 * nada quando o banco já está atualizado). As definições das tabelas são lidas do próprio
 * `schema_sqlite.sql`, que continua sendo a fonte única do schema.
 *
 * @param {import('node:sqlite').DatabaseSync} db conexão aberta (fora de transação)
 * @param {string} schemaPath caminho do `schema_sqlite.sql`
 * @returns {string[]} descrição das alterações aplicadas (vazio se nada mudou)
 */
export function migrarSchema(db, schemaPath) {
  const sqlDaTabela = (nome) =>
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome)?.sql ?? null;

  // Banco vazio (sem schema aplicado): nada a migrar.
  if (!sqlDaTabela('usuarios') || !sqlDaTabela('transacoes')) return [];

  const schema = fs.readFileSync(schemaPath, 'utf8');
  const ddlDe = (tabela) => {
    const encontrado = new RegExp(`CREATE TABLE ${tabela} \\([\\s\\S]*?\\n\\);`).exec(schema);
    if (!encontrado) throw new Error(`Definição da tabela ${tabela} não encontrada em ${schemaPath}.`);
    return encontrado[0];
  };
  const colunasDe = (tabela) => db.prepare(`PRAGMA table_info(${tabela})`).all().map((c) => c.name);

  const aplicadas = [];

  // 1. CHECKs alterados (ADMIN em usuarios, ESTORNO em transacoes): o SQLite não altera CHECK,
  //    então a tabela é recriada pelo procedimento oficial (foreign_keys OFF, copiar, trocar).
  const recriar = [];
  if (!sqlDaTabela('usuarios').includes("'ADMIN'")) recriar.push('usuarios');
  if (!sqlDaTabela('transacoes').includes("'ESTORNO'")) recriar.push('transacoes');

  if (recriar.length > 0) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec('BEGIN IMMEDIATE TRANSACTION;');
      try {
        for (const tabela of recriar) {
          const temporaria = `${tabela}__migracao`;
          db.exec(ddlDe(tabela).replace(`CREATE TABLE ${tabela} (`, `CREATE TABLE ${temporaria} (`));
          const colunas = colunasDe(tabela).join(', ');
          db.exec(`INSERT INTO ${temporaria} (${colunas}) SELECT ${colunas} FROM ${tabela};`);
          db.exec(`DROP TABLE ${tabela};`);
          db.exec(`ALTER TABLE ${temporaria} RENAME TO ${tabela};`);
          aplicadas.push(`tabela ${tabela} recriada com o novo CHECK`);
        }
        const violacoes = db.prepare('PRAGMA foreign_key_check;').all();
        if (violacoes.length > 0) {
          throw new Error(`Migração abortada: ${violacoes.length} violação(ões) de chave estrangeira.`);
        }
        db.exec('COMMIT;');
      } catch (erro) {
        db.exec('ROLLBACK;');
        throw erro;
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  db.exec('BEGIN IMMEDIATE TRANSACTION;');
  try {
    // 2. Ciclo de vida do resgate (2.3)
    const colunasResgate = colunasDe('resgates_vantagens');
    if (!colunasResgate.includes('status')) {
      db.exec(
        `ALTER TABLE resgates_vantagens ADD COLUMN status VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_UTILIZACAO'
           CHECK (status IN ('SOLICITADO', 'AGUARDANDO_UTILIZACAO', 'CONFIRMADO', 'CANCELADO', 'EXPIRADO'));`
      );
      aplicadas.push('resgates_vantagens.status');
    }
    for (const coluna of ['expira_em', 'confirmado_em', 'cancelado_em']) {
      if (!colunasResgate.includes(coluna)) {
        db.exec(`ALTER TABLE resgates_vantagens ADD COLUMN ${coluna} TIMESTAMP NULL;`);
        aplicadas.push(`resgates_vantagens.${coluna}`);
      }
    }
    // Resgates antigos ganham a validade padrão contada a partir da data do resgate.
    const semValidade = db
      .prepare(
        `UPDATE resgates_vantagens
         SET expira_em = (SELECT datetime(t.data_hora, ?) FROM transacoes t WHERE t.id = resgates_vantagens.transacao_id)
         WHERE expira_em IS NULL`
      )
      .run(`+${PRAZO_VALIDADE_CUPOM_DIAS} days`);
    if (Number(semValidade.changes) > 0) aplicadas.push(`validade definida em ${semValidade.changes} resgate(s)`);

    // 3. Estornos e operações (2.6)
    for (const tabela of ['estornos', 'operacoes']) {
      if (!sqlDaTabela(tabela)) {
        db.exec(ddlDe(tabela));
        aplicadas.push(`tabela ${tabela} criada`);
      }
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_resgates_status_expira ON resgates_vantagens(status, expira_em);
      CREATE INDEX IF NOT EXISTS idx_operacoes_solicitante ON operacoes(solicitante_id);
      CREATE INDEX IF NOT EXISTS idx_operacoes_status_agenda ON operacoes(status, agendada_para);
      CREATE INDEX IF NOT EXISTS idx_operacoes_origem ON operacoes(operacao_origem_id);
    `);

    // 4. Histórico: transações anteriores à Release 3 passam a ter a sua operação registrada.
    const envios = db
      .prepare(
        `INSERT INTO operacoes (tipo, status, solicitante_id, dados, transacao_id, criada_em, atualizada_em)
         SELECT 'ENVIO_MOEDAS', 'EFETIVADA', tm.professor_id,
                json_object('professorId', tm.professor_id, 'alunoId', tm.aluno_id, 'quantidade', t.quantidade,
                            'motivo', tm.motivo, 'professorNome', up.nome, 'alunoNome', ua.nome),
                t.id, t.data_hora, t.data_hora
         FROM transferencias_moedas tm
         INNER JOIN transacoes t ON t.id = tm.transacao_id
         INNER JOIN usuarios up ON up.id = tm.professor_id
         INNER JOIN usuarios ua ON ua.id = tm.aluno_id
         WHERE NOT EXISTS (SELECT 1 FROM operacoes o WHERE o.transacao_id = t.id)
         ORDER BY t.id`
      )
      .run();
    const resgates = db
      .prepare(
        `INSERT INTO operacoes (tipo, status, solicitante_id, dados, transacao_id, criada_em, atualizada_em)
         SELECT 'RESGATE_VANTAGEM', CASE rv.status WHEN 'CANCELADO' THEN 'ESTORNADA' ELSE 'EFETIVADA' END,
                rv.aluno_id,
                json_object('alunoId', rv.aluno_id, 'vantagemId', rv.vantagem_id, 'quantidade', t.quantidade,
                            'alunoNome', ua.nome, 'vantagemNome', v.nome, 'empresaNome', ue.nome),
                t.id, t.data_hora, t.data_hora
         FROM resgates_vantagens rv
         INNER JOIN transacoes t ON t.id = rv.transacao_id
         INNER JOIN usuarios ua ON ua.id = rv.aluno_id
         INNER JOIN vantagens v ON v.id = rv.vantagem_id
         INNER JOIN usuarios ue ON ue.id = v.empresa_id
         WHERE NOT EXISTS (SELECT 1 FROM operacoes o WHERE o.transacao_id = t.id)
         ORDER BY t.id`
      )
      .run();
    const registradas = Number(envios.changes) + Number(resgates.changes);
    if (registradas > 0) aplicadas.push(`${registradas} operação(ões) antiga(s) registrada(s) no histórico`);

    db.exec('COMMIT;');
  } catch (erro) {
    db.exec('ROLLBACK;');
    throw erro;
  }

  return aplicadas;
}
