import { estadoResgate } from './resgate/EstadosResgate.js';

/** Ações que a interface pode oferecer, conforme o perfil de quem consulta. */
const ACOES_POR_PERFIL = { ALUNO: ['cancelar', 'reenviar'], EMPRESA: ['confirmar', 'reenviar'] };

/**
 * GoF State — contexto. Guarda os dados do resgate e delega cada evento ao estado atual.
 * Information Expert: conhece o status e o prazo (expiraEm), portanto decide se a transição é válida.
 */
export class ResgateVantagem {
  constructor({
    transacaoId = null, alunoId, empresaId = null, vantagemId, codigoCupom = null,
    status = 'SOLICITADO', expiraEm = null, confirmadoEm = null, canceladoEm = null, expiradoEm = null,
  }) {
    Object.assign(this, {
      transacaoId: transacaoId === null ? null : Number(transacaoId), alunoId: Number(alunoId),
      empresaId: empresaId === null ? null : Number(empresaId), vantagemId: Number(vantagemId), codigoCupom,
      expiraEm, confirmadoEm, canceladoEm, expiradoEm,
    });
    this.mudarPara(status);
  }

  get status() { return this.estado.codigo; }
  get statusRotulo() { return this.estado.rotulo; }

  mudarPara(codigo) { this.estado = estadoResgate(codigo); }

  solicitar(agora, prazoDias) { this.estado.solicitar(this, agora, prazoDias); }
  confirmar(agora) { this.estado.confirmar(this, agora); }
  cancelar(agora) { this.estado.cancelar(this, agora); }
  expirar(agora) { this.estado.expirar(this, agora); }
  reenviar(agora) { this.estado.reenviar(this, agora); }

  estaVencido(agora = new Date()) {
    return Boolean(this.expiraEm) && agora.getTime() > new Date(this.expiraEm).getTime();
  }

  clonar() { return new ResgateVantagem({ ...this, status: this.status }); }

  /** Simula cada evento em uma cópia: a interface não precisa de condicionais por status. */
  acoesDisponiveis(agora = new Date()) {
    return ['confirmar', 'cancelar', 'reenviar'].filter((acao) => {
      try { this.clonar()[acao](agora); return true; } catch { return false; }
    });
  }

  static fromRow(row) {
    return new ResgateVantagem({
      transacaoId: row.transacao_id, alunoId: row.aluno_id, empresaId: row.empresa_id ?? null, vantagemId: row.vantagem_id,
      codigoCupom: row.codigo_cupom, status: row.status, expiraEm: row.expira_em, confirmadoEm: row.confirmado_em,
      canceladoEm: row.cancelado_em, expiradoEm: row.expirado_em,
    });
  }
}

/** Cupom apresentado ao aluno ou à empresa, com as ações liberadas pelo estado atual. */
export function cupomDTO(row, actor, agora = new Date()) {
  const resgate = ResgateVantagem.fromRow(row);
  const permitidas = ACOES_POR_PERFIL[actor?.tipo] || [];
  return {
    id: Number(row.transacao_id), codigo: row.codigo_cupom, vantagem: row.vantagem, empresa: row.empresa,
    aluno: row.aluno_nome, quantidade: row.quantidade, dataHora: row.data_hora,
    status: resgate.status, statusRotulo: resgate.statusRotulo, vencido: resgate.status === 'AGUARDANDO_UTILIZACAO' && resgate.estaVencido(agora),
    expiraEm: row.expira_em, confirmadoEm: row.confirmado_em, canceladoEm: row.cancelado_em, expiradoEm: row.expirado_em,
    acoes: resgate.acoesDisponiveis(agora).filter((acao) => permitidas.includes(acao)),
    emailsPendentes: Number(row.emails_pendentes || 0), emailsEnviados: Number(row.emails_enviados || 0),
  };
}
