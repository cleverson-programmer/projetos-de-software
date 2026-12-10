import '../testes/prepararBancoTemporario.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getDatabase, withTransaction } from '../config/database.js';
import { PRAZO_VALIDADE_CUPOM_DIAS } from '../config/regras.js';
import { ResgateVantagem } from '../models/ResgateVantagem.js';
import { ESTADOS_RESGATE } from '../models/resgate/EstadosResgate.js';
import { EnvioMoedasOperacao } from '../models/operacoes/EnvioMoedasOperacao.js';
import { EstornoOperacao } from '../models/operacoes/EstornoOperacao.js';
import { operacaoDeRegistro } from '../models/operacoes/fabricaOperacoes.js';
import { EmailService } from './EmailService.js';
import { TransacaoService } from './TransacaoService.js';
import { OperacaoService } from './OperacaoService.js';
import { ResgateService } from './ResgateService.js';
import { AuthService } from './AuthService.js';
import { TransacaoDAO } from '../dao/TransacaoDAO.js';
import { OperacaoDAO } from '../dao/OperacaoDAO.js';
import { executarManutencao } from '../jobs/manutencaoJob.js';
import { rotas } from '../routes.js';
import { paraTextoBanco, deTextoBanco, somarDias } from '../utils/datas.js';

console.log('=== Testando a Release 3: ciclo de vida dos resgates (State) e operações (Command) ===\n');

const db = getDatabase();
const DIA_MS = 24 * 3600 * 1000;

function statusDe(fn) {
  try {
    fn();
  } catch (e) {
    return e.statusCode ?? `sem statusCode: ${e.message}`;
  }
  return 'sem erro';
}

async function statusDeAsync(fn) {
  try {
    await fn();
  } catch (e) {
    return e.statusCode ?? `sem statusCode: ${e.message}`;
  }
  return 'sem erro';
}

// --- Dados de teste próprios (independentes do seed) ------------------------
const sufixo = crypto.randomBytes(4).toString('hex');
let sequencia = 0;
function criarUsuario(tipo) {
  sequencia += 1;
  const login = `r3.${tipo.toLowerCase()}.${sufixo}.${sequencia}`;
  return Number(
    db
      .prepare('INSERT INTO usuarios (nome, email, login, senha_hash, tipo) VALUES (?, ?, ?, ?, ?)')
      .run(`${tipo} R3 ${sequencia}`, `${login}@teste.com`, login, 'x', tipo).lastInsertRowid
  );
}
function criarAluno(saldo) {
  const id = criarUsuario('ALUNO');
  db.prepare(
    'INSERT INTO alunos (usuario_id, cpf, endereco, curso, saldo_moedas, instituicao_id) VALUES (?, ?, ?, ?, ?, 1)'
  ).run(id, `r3-${sufixo}-${id}`, 'Rua X', 'ES', saldo);
  return id;
}
function criarProfessor(saldo) {
  const id = criarUsuario('PROFESSOR');
  db.prepare(
    'INSERT INTO professores (usuario_id, cpf, departamento, saldo_moedas, instituicao_id) VALUES (?, ?, ?, ?, 1)'
  ).run(id, `r3-${sufixo}-${id}`, 'DCC', saldo);
  return id;
}
function criarEmpresaComVantagem(custo) {
  const id = criarUsuario('EMPRESA');
  db.prepare('INSERT INTO empresas_parceiras (usuario_id, cnpj) VALUES (?, ?)').run(id, `r3-${sufixo}-${id}`);
  const vantagemId = Number(
    db
      .prepare(
        "INSERT INTO vantagens (empresa_id, nome, descricao, foto_url, custo_moedas) VALUES (?, 'Vantagem R3', 'd', 'https://x.com/f.png', ?)"
      )
      .run(id, custo).lastInsertRowid
  );
  return { empresaId: id, vantagemId };
}
const saldoAluno = (id) => Number(db.prepare('SELECT saldo_moedas AS s FROM alunos WHERE usuario_id = ?').get(id).s);
const saldoProfessor = (id) =>
  Number(db.prepare('SELECT saldo_moedas AS s FROM professores WHERE usuario_id = ?').get(id).s);
const statusResgate = (id) => db.prepare('SELECT status FROM resgates_vantagens WHERE transacao_id = ?').get(id).status;

const enviadas = [];
const emailService = new EmailService({ sendMail: async (m) => (enviadas.push(m), {}) });
let deslocamentoMs = 0;
const relogio = () => new Date(Date.now() + deslocamentoMs);

const transacaoDAO = new TransacaoDAO();
const operacaoDAO = new OperacaoDAO();
const operacaoService = new OperacaoService({ operacaoDAO, transacaoDAO, emailService, relogio });
const transacaoService = new TransacaoService(
  transacaoDAO,
  undefined,
  undefined,
  undefined,
  emailService,
  undefined,
  null,
  operacaoService
);
const resgateService = new ResgateService({ operacaoDAO, operacaoService, relogio });
const admin = { id: criarUsuario('ADMIN'), tipo: 'ADMIN' };

// 1. Utilitários de data
{
  const d = new Date(Date.UTC(2026, 11, 9, 13, 5, 7));
  assert.equal(paraTextoBanco(d), '2026-12-09 13:05:07');
  assert.equal(deTextoBanco('2026-12-09 13:05:07').getTime(), d.getTime());
  assert.equal(deTextoBanco(null), null);
  assert.equal(somarDias(d, 2).getTime() - d.getTime(), 2 * DIA_MS);
  console.log('[OK] datas: conversão Date <-> texto UTC do SQLite e soma de dias.');
}

// 2. Padrão State: regras de transição no próprio modelo
{
  const agora = new Date(Date.UTC(2026, 11, 1, 12, 0, 0));
  const r = new ResgateVantagem({ quantidade: 10, alunoId: 1, vantagemId: 1, codigoCupom: 'C' });
  assert.equal(r.status, 'SOLICITADO');
  assert.deepEqual(r.acoesDisponiveis(agora), [], 'solicitado ainda não pode ser confirmado/cancelado');
  r.solicitar({ agora, prazoValidadeDias: 30 });
  assert.equal(r.status, 'AGUARDANDO_UTILIZACAO');
  assert.equal(r.expiraEm, '2026-12-31 12:00:00');
  assert.deepEqual(r.acoesDisponiveis(agora), ['confirmar', 'cancelar']);
  assert.equal(statusDe(() => r.solicitar({ agora, prazoValidadeDias: 30 })), 409, 'não solicita duas vezes');
  assert.equal(statusDe(() => r.expirar(agora)), 409, 'não expira dentro do prazo');

  const confirmado = r.clonar();
  confirmado.confirmar(agora);
  assert.equal(confirmado.status, 'CONFIRMADO');
  assert.equal(r.status, 'AGUARDANDO_UTILIZACAO', 'clonar() não altera o original');
  assert.ok(confirmado.confirmadoEm);
  assert.equal(confirmado.estado.final, true);
  for (const acao of ['confirmar', 'cancelar', 'expirar']) {
    assert.equal(statusDe(() => confirmado[acao](agora)), 409, `confirmado não pode ${acao}`);
  }
  assert.equal(statusDe(() => confirmado.solicitar({ agora, prazoValidadeDias: 1 })), 409, 'confirmado não volta a solicitado');
  assert.deepEqual(confirmado.acoesDisponiveis(agora), []);

  const depoisDoPrazo = new Date(agora.getTime() + 31 * DIA_MS);
  assert.equal(statusDe(() => r.clonar().confirmar(depoisDoPrazo)), 409, 'vencido não confirma');
  assert.equal(statusDe(() => r.clonar().cancelar(depoisDoPrazo)), 409, 'vencido não cancela');
  const expirado = r.clonar();
  expirado.expirar(depoisDoPrazo);
  assert.equal(expirado.status, 'EXPIRADO');
  assert.equal(statusDe(() => expirado.cancelar(agora)), 409);

  const cancelado = r.clonar();
  cancelado.cancelar(agora);
  assert.equal(cancelado.status, 'CANCELADO');
  assert.ok(cancelado.canceladoEm);
  assert.equal(Object.keys(ESTADOS_RESGATE).length, 5);
  const json = JSON.parse(JSON.stringify(r));
  assert.equal(json.status, 'AGUARDANDO_UTILIZACAO');
  assert.equal(json.statusRotulo, 'Aguardando utilização');
  console.log('[OK] State: transições permitidas e proibidas, estados finais, prazo e ações disponíveis.');
}

// 3. withTransaction aninhada (SAVEPOINT)
{
  const antes = Number(db.prepare('SELECT COUNT(*) AS n FROM transacoes').get().n);
  assert.throws(() =>
    withTransaction((conexao) => {
      conexao.prepare("INSERT INTO transacoes (quantidade, tipo) VALUES (1, 'CREDITO')").run();
      withTransaction((c) => c.prepare("INSERT INTO transacoes (quantidade, tipo) VALUES (1, 'CREDITO')").run());
      throw new Error('falha externa');
    })
  );
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM transacoes').get().n), antes, 'tudo desfeito');

  const id = withTransaction((conexao) => {
    try {
      withTransaction((c) => {
        c.prepare("INSERT INTO transacoes (quantidade, tipo) VALUES (1, 'CREDITO')").run();
        throw new Error('falha interna');
      });
    } catch {
      // a falha interna desfaz só o savepoint
    }
    return Number(conexao.prepare("INSERT INTO transacoes (quantidade, tipo) VALUES (2, 'CREDITO')").run().lastInsertRowid);
  });
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM transacoes').get().n), antes + 1);
  db.prepare('DELETE FROM transacoes WHERE id = ?').run(id);
  console.log('[OK] withTransaction: aninhamento com SAVEPOINT; falha interna desfaz só o trecho interno.');
}

// 4. Resgate nasce "Aguardando utilização" e vira uma operação no histórico
const alunoA = criarAluno(1000);
const alunoB = criarAluno(0);
const { empresaId, vantagemId } = criarEmpresaComVantagem(100);
const outraEmpresa = criarEmpresaComVantagem(50).empresaId;

const resgate1 = await transacaoService.resgatarVantagem(alunoA, vantagemId);
assert.equal(resgate1.status, 'AGUARDANDO_UTILIZACAO');
assert.equal(resgate1.emailAlunoEnviado, true);
assert.equal(resgate1.emailEmpresaEnviado, true);
const validade = deTextoBanco(resgate1.expiraEm).getTime() - Date.now();
assert.ok(Math.abs(validade - PRAZO_VALIDADE_CUPOM_DIAS * DIA_MS) < 60000, 'validade = prazo configurado');
const opResgate1 = operacaoDAO.buscarPorTransacao(resgate1.transacao.id);
assert.equal(opResgate1.tipo, 'RESGATE_VANTAGEM');
assert.equal(opResgate1.status, 'EFETIVADA');
assert.equal(opResgate1.solicitanteId, alunoA);
assert.equal(saldoAluno(alunoA), 900);
console.log('[OK] resgate: cupom em "Aguardando utilização", validade configurada e operação EFETIVADA no histórico.');

// 5. Empresa confirma o cupom (2.3)
{
  assert.equal(statusDe(() => resgateService.confirmar(outraEmpresa, resgate1.transacao.id)), 403, 'outra empresa');
  assert.equal(statusDe(() => resgateService.confirmar(empresaId, 999999)), 404);
  const confirmado = resgateService.confirmar(empresaId, resgate1.transacao.id);
  assert.equal(confirmado.status, 'CONFIRMADO');
  assert.equal(statusResgate(resgate1.transacao.id), 'CONFIRMADO');
  assert.equal(statusDe(() => resgateService.confirmar(empresaId, resgate1.transacao.id)), 409, 'não confirma duas vezes');
  assert.equal(await statusDeAsync(() => resgateService.cancelar(alunoA, resgate1.transacao.id)), 409, 'confirmado não cancela');
  assert.equal(
    await statusDeAsync(() => operacaoService.estornar(opResgate1.id, admin, 'teste')),
    409,
    'estorno de cupom já utilizado é recusado pelo estado'
  );
  assert.equal(operacaoDAO.buscarPorId(opResgate1.id).status, 'EFETIVADA', 'origem segue efetivada');
  assert.equal(saldoAluno(alunoA), 900);
  console.log('[OK] confirmação: só a empresa dona; confirmado é final (não confirma, cancela nem estorna).');
}

// 6. Aluno cancela o cupom: estado CANCELADO + operação compensatória (2.3 + 2.6)
{
  const resgate2 = await transacaoService.resgatarVantagem(alunoA, vantagemId);
  assert.equal(saldoAluno(alunoA), 800);
  assert.equal(await statusDeAsync(() => resgateService.cancelar(alunoB, resgate2.transacao.id)), 403, 'outro aluno');
  const cancelamento = await resgateService.cancelar(alunoA, resgate2.transacao.id);
  assert.equal(cancelamento.resgate.status, 'CANCELADO');
  assert.equal(cancelamento.saldoAluno, 900);
  assert.equal(saldoAluno(alunoA), 900, 'moedas devolvidas');
  assert.equal(statusResgate(resgate2.transacao.id), 'CANCELADO');

  const origem = operacaoDAO.buscarPorTransacao(resgate2.transacao.id);
  assert.equal(origem.status, 'ESTORNADA');
  const estorno = cancelamento.operacao;
  assert.equal(estorno.tipo, 'ESTORNO');
  assert.equal(estorno.status, 'EFETIVADA');
  assert.equal(estorno.operacaoOrigemId, origem.id);
  const linhaEstorno = db.prepare('SELECT * FROM estornos WHERE transacao_id = ?').get(estorno.transacaoId);
  assert.equal(linhaEstorno.transacao_origem_id, resgate2.transacao.id);
  assert.ok(db.prepare('SELECT 1 FROM transacoes WHERE id = ?').get(resgate2.transacao.id), 'original preservada');
  assert.equal(await statusDeAsync(() => resgateService.cancelar(alunoA, resgate2.transacao.id)), 409, 'não cancela 2x');

  const extrato = transacaoService.gerarExtrato(alunoA, 'ALUNO');
  const itemEstorno = extrato.transacoes.find((t) => t.tipo === 'ESTORNO');
  assert.equal(itemEstorno.tipoOrigem, 'RESGATE');
  assert.equal(itemEstorno.transacaoOrigemId, resgate2.transacao.id);
  const itemResgate = JSON.parse(JSON.stringify(extrato.transacoes.find((t) => t.id === resgate2.transacao.id)));
  assert.equal(itemResgate.status, 'CANCELADO');
  assert.deepEqual(itemResgate.acoes, []);
  console.log('[OK] cancelamento pelo aluno: CANCELADO, moedas devolvidas por um ESTORNO ligado ao resgate, original preservado.');
}

// 7. Expiração (job e verificação no momento do evento)
{
  const resgate3 = await transacaoService.resgatarVantagem(alunoA, vantagemId);
  const resgate4 = await transacaoService.resgatarVantagem(alunoA, vantagemId);
  deslocamentoMs = (PRAZO_VALIDADE_CUPOM_DIAS + 1) * DIA_MS;
  // Evento sobre cupom vencido: grava a expiração e recusa a confirmação.
  assert.equal(statusDe(() => resgateService.confirmar(empresaId, resgate3.transacao.id)), 409);
  assert.equal(statusResgate(resgate3.transacao.id), 'EXPIRADO');
  // Job de manutenção expira o restante.
  const resumo = await executarManutencao({ resgateService, operacaoService });
  assert.ok(resumo.expirados >= 1);
  assert.equal(statusResgate(resgate4.transacao.id), 'EXPIRADO');
  assert.equal(resgateService.expirarVencidos(), 0, 'idempotente');
  assert.equal(await statusDeAsync(() => resgateService.cancelar(alunoA, resgate4.transacao.id)), 409, 'expirado não cancela');
  assert.equal(saldoAluno(alunoA), 700, 'expiração não devolve moedas');
  deslocamentoMs = 0;
  console.log('[OK] expiração: job marca cupons vencidos; evento sobre cupom vencido o expira e é recusado.');
}

// 8. Envio de moedas registrado como operação + estorno administrativo (2.6)
const professor = criarProfessor(500);
const alunoC = criarAluno(0);
{
  const envio = await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 200, motivo: 'Bom trabalho' });
  assert.equal(envio.agendada, false);
  assert.equal(envio.emailEnviado, true);
  const op = operacaoDAO.buscarPorId(envio.operacao.id);
  assert.equal(op.status, 'EFETIVADA');
  assert.equal(op.transacaoId, envio.transacao.id);
  assert.equal(saldoProfessor(professor), 300);
  assert.equal(saldoAluno(alunoC), 200);

  assert.equal(await statusDeAsync(() => operacaoService.estornar(op.id, admin, '   ')), 400, 'motivo obrigatório');
  assert.equal(await statusDeAsync(() => operacaoService.estornar(999999, admin, 'x')), 404);
  const { operacao: estorno, resultado } = await operacaoService.estornar(op.id, admin, 'Lançamento em duplicidade');
  assert.equal(estorno.status, 'EFETIVADA');
  assert.equal(estorno.solicitanteId, admin.id);
  assert.equal(resultado.saldoProfessor, 300 + 200);
  assert.equal(saldoAluno(alunoC), 0);
  assert.equal(operacaoDAO.buscarPorId(op.id).status, 'ESTORNADA');
  assert.ok(db.prepare('SELECT 1 FROM transferencias_moedas WHERE transacao_id = ?').get(envio.transacao.id), 'original preservada');
  assert.equal(await statusDeAsync(() => operacaoService.estornar(op.id, admin, 'de novo')), 409, 'não estorna 2x');
  assert.equal(await statusDeAsync(() => operacaoService.estornar(estorno.id, admin, 'x')), 409, 'estorno não é estornável');

  const extratoProf = transacaoService.gerarExtrato(professor, 'PROFESSOR');
  assert.ok(extratoProf.transacoes.some((t) => t.tipo === 'ESTORNO' && t.transacaoOrigemId === envio.transacao.id));
  const extratoAluno = transacaoService.gerarExtrato(alunoC, 'ALUNO');
  assert.ok(extratoAluno.transacoes.some((t) => t.tipo === 'ESTORNO' && t.tipoOrigem === 'TRANSFERENCIA'));

  // Aluno já gastou: o estorno deixaria saldo negativo -> recusado, registrado como FALHA, nada muda.
  const envio2 = await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 100, motivo: 'Outro' });
  db.prepare('UPDATE alunos SET saldo_moedas = 30 WHERE usuario_id = ?').run(alunoC);
  const antesProf = saldoProfessor(professor);
  assert.equal(await statusDeAsync(() => operacaoService.estornar(envio2.operacao.id, admin, 'x')), 409);
  assert.equal(saldoAluno(alunoC), 30);
  assert.equal(saldoProfessor(professor), antesProf);
  assert.equal(operacaoDAO.buscarPorId(envio2.operacao.id).status, 'EFETIVADA');
  const falha = operacaoDAO.listar({ usuarioId: alunoC }).find((o) => o.tipo === 'ESTORNO' && o.status === 'FALHA');
  assert.ok(falha && falha.mensagemErro.includes('saldo'), 'tentativa registrada como FALHA com o motivo');
  console.log('[OK] estorno administrativo: operação compensatória, origem ESTORNADA e preservada; 2x/estorno de estorno/saldo gasto → 409.');
}

// 9. Envio agendado: pendente, cancelável, executado pelo job ou com FALHA
{
  const daqui1h = new Date(Date.now() + 3600 * 1000).toISOString();
  assert.equal(await statusDeAsync(() => transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 1, motivo: 'm', agendarPara: 'ontem' })), 400);
  assert.equal(await statusDeAsync(() => transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 1, motivo: 'm', agendarPara: new Date(Date.now() - 1000).toISOString() })), 400, 'passado');
  assert.equal(await statusDeAsync(() => transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 1, motivo: 'm', agendarPara: new Date(Date.now() + 40 * DIA_MS).toISOString() })), 400, 'longe demais');

  const saldoProfAntes = saldoProfessor(professor);
  const ag1 = await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 10, motivo: 'Agendado 1', agendarPara: daqui1h });
  assert.equal(ag1.agendada, true);
  assert.equal(ag1.operacao.status, 'PENDENTE');
  assert.equal(ag1.saldoProfessor, saldoProfAntes, 'nada debitado ao agendar');
  assert.equal(saldoProfessor(professor), saldoProfAntes);

  const outroProf = { id: criarProfessor(0), tipo: 'PROFESSOR' };
  assert.equal(statusDe(() => operacaoService.cancelar(ag1.operacao.id, outroProf)), 403);
  assert.equal(statusDe(() => operacaoService.buscar(ag1.operacao.id, outroProf)), 404, 'não vê operação alheia');
  const cancelada = operacaoService.cancelar(ag1.operacao.id, { id: professor, tipo: 'PROFESSOR' });
  assert.equal(cancelada.status, 'CANCELADA');
  assert.equal(statusDe(() => operacaoService.cancelar(ag1.operacao.id, { id: professor, tipo: 'PROFESSOR' })), 409);

  const ag2 = await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 20, motivo: 'Agendado 2', agendarPara: daqui1h });
  const ag3 = await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: saldoProfAntes, motivo: 'Agendado 3', agendarPara: daqui1h });
  const efetivada = operacaoDAO.buscarPorId((await transacaoService.enviarMoedas(professor, { alunoId: alunoC, quantidade: 1, motivo: 'Imediato' })).operacao.id);
  assert.equal(statusDe(() => operacaoService.cancelar(efetivada.id, { id: professor, tipo: 'PROFESSOR' })), 409, 'efetivada não cancela');

  // Antes do horário o job não executa nada.
  assert.deepEqual(await operacaoService.executarAgendadas(), { executadas: 0, falhas: 0 });
  deslocamentoMs = 2 * 3600 * 1000;
  const saldoAlunoAntes = saldoAluno(alunoC);
  const rodada = await operacaoService.executarAgendadas();
  deslocamentoMs = 0;
  assert.deepEqual(rodada, { executadas: 1, falhas: 1 });
  assert.equal(operacaoDAO.buscarPorId(ag2.operacao.id).status, 'EFETIVADA');
  const opFalha = operacaoDAO.buscarPorId(ag3.operacao.id);
  assert.equal(opFalha.status, 'FALHA', 'sem saldo na hora da execução');
  assert.equal(opFalha.mensagemErro, 'Saldo insuficiente');
  assert.equal(saldoAluno(alunoC), saldoAlunoAntes + 20);
  assert.equal(operacaoDAO.buscarPorId(ag1.operacao.id).status, 'CANCELADA', 'cancelada nunca executa');
  console.log('[OK] agendamento: PENDENTE sem débito, cancelamento só pelo solicitante, job executa no horário, FALHA sem saldo.');
}

// 10. Histórico (consulta) e fábrica de comandos
{
  const doAluno = operacaoService.listar({ id: alunoA, tipo: 'ALUNO' });
  assert.ok(doAluno.length >= 5);
  assert.ok(doAluno.every((o) => o.envolve(alunoA)), 'aluno só vê as suas');
  const todas = operacaoService.listar(admin);
  assert.ok(todas.length >= doAluno.length);
  assert.ok(todas.every((o, i) => i === 0 || todas[i - 1].id > o.id), 'mais recentes primeiro');
  const json = JSON.parse(JSON.stringify(doAluno[0]));
  for (const campo of ['id', 'tipo', 'tipoRotulo', 'status', 'statusRotulo', 'descricao', 'podeCancelar', 'podeEstornar']) {
    assert.ok(campo in json, `JSON da operação tem ${campo}`);
  }
  assert.equal('origem' in json, false);
  assert.ok(operacaoDeRegistro({ id: 1, tipo: 'ENVIO_MOEDAS', status: 'PENDENTE', dados: '{"quantidade":5}' }) instanceof EnvioMoedasOperacao);
  assert.ok(operacaoDeRegistro({ id: 2, tipo: 'ESTORNO', status: 'EFETIVADA', dados: '{}' }) instanceof EstornoOperacao);
  assert.throws(() => operacaoDeRegistro({ id: 3, tipo: 'XYZ', dados: '{}' }));
  console.log('[OK] histórico: aluno vê só as suas operações, admin vê todas; fábrica recria o comando certo.');
}

// 11. Perfil ADMIN, rotas e migração do seed
{
  const auth = new AuthService();
  const perfil = auth.carregarPerfil(admin.id, 'ADMIN');
  assert.equal(perfil.tipo, 'ADMIN');
  assert.equal(auth.carregarPerfil(alunoA, 'ADMIN'), null, 'aluno não vira admin pelo token');
  const adminSeed = db.prepare("SELECT tipo FROM usuarios WHERE login = 'admin'").get();
  if (adminSeed) assert.equal(adminSeed.tipo, 'ADMIN');

  const rota = (metodo, caminho) => rotas.find((r) => r.metodo === metodo && r.padrao.test(caminho));
  assert.deepEqual(rota('PATCH', '/api/resgates/1/confirmar').perfis, ['EMPRESA']);
  assert.deepEqual(rota('PATCH', '/api/resgates/1/cancelar').perfis, ['ALUNO']);
  assert.deepEqual(rota('POST', '/api/operacoes/1/estornar').perfis, ['ADMIN']);
  assert.ok(rota('GET', '/api/operacoes').perfis.includes('ADMIN'));
  assert.ok(rota('POST', '/api/operacoes/1/cancelar'));
  for (const r of [rota('GET', '/api/operacoes'), rota('POST', '/api/operacoes/1/estornar')]) {
    assert.equal(r.publica, undefined, 'exige token');
  }

  const colunas = db.prepare('PRAGMA table_info(resgates_vantagens)').all().map((c) => c.name);
  for (const c of ['status', 'expira_em', 'confirmado_em', 'cancelado_em']) assert.ok(colunas.includes(c));
  const semOperacao = db
    .prepare(
      `SELECT COUNT(*) AS n FROM transacoes t
       WHERE t.tipo IN ('TRANSFERENCIA', 'RESGATE')
         AND NOT EXISTS (SELECT 1 FROM operacoes o WHERE o.transacao_id = t.id)`
    )
    .get().n;
  assert.equal(Number(semOperacao), 0, 'toda transferência/resgate tem operação no histórico');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  console.log('[OK] ADMIN autentica/carrega perfil; rotas novas com perfis corretos; schema e histórico consistentes.');
}

console.log('\n=== Todos os testes da Release 3 passaram! ===');
