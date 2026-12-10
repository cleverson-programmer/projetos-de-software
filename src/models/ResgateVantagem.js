import crypto from 'node:crypto';
import { Transacao } from './Transacao.js';
import { ESTADOS_RESGATE, estadoResgate } from './resgate/EstadosResgate.js';
import { deTextoBanco } from '../utils/datas.js';

const ALFABETO_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Eventos que a interface pode disparar sobre um resgate já criado. */
const ACOES_DO_USUARIO = ['confirmar', 'cancelar'];

/**
 * Resgate de uma vantagem por um aluno (Transacao tipo RESGATE), com código de cupom.
 *
 * É o contexto do padrão State (funcionalidade 2.3): guarda o estado atual e delega a ele
 * os eventos `solicitar`, `confirmar`, `cancelar` e `expirar`.
 */
export class ResgateVantagem extends Transacao {
  constructor({
    id = null,
    dataHora = null,
    quantidade,
    alunoId = null,
    vantagemId = null,
    codigoCupom = null,
    alunoNome = null,
    vantagemNome = null,
    empresaNome = null,
    empresaId = null,
    status = ESTADOS_RESGATE.SOLICITADO.codigo,
    expiraEm = null,
    confirmadoEm = null,
    canceladoEm = null,
  }) {
    super({ id, dataHora, quantidade, tipo: 'RESGATE' });
    this.alunoId = alunoId === null ? null : Number(alunoId);
    this.vantagemId = vantagemId === null ? null : Number(vantagemId);
    this.codigoCupom = codigoCupom;
    this.alunoNome = alunoNome;
    this.vantagemNome = vantagemNome;
    this.empresaNome = empresaNome;
    this.empresaId = empresaId === null ? null : Number(empresaId);
    this.estado = estadoResgate(status);
    this.expiraEm = expiraEm;
    this.confirmadoEm = confirmadoEm;
    this.canceladoEm = canceladoEm;
  }

  /**
   * Gera o código do cupom: `CUPOM-<ano>-<8 caracteres base32 (A-Z, 2-7)>`.
   * Usa `crypto.randomBytes` e `byte % 32` (256 é divisível por 32, sem viés).
   */
  static gerarCodigo(data = new Date()) {
    const bytes = crypto.randomBytes(8);
    let sufixo = '';
    for (const byte of bytes) {
      sufixo += ALFABETO_BASE32[byte % 32];
    }
    return `CUPOM-${data.getFullYear()}-${sufixo}`;
  }

  get status() {
    return this.estado.codigo;
  }

  /** Chamado somente pelos objetos de estado. */
  mudarEstado(novoEstado) {
    this.estado = novoEstado;
  }

  // --- Eventos (delegados ao estado atual) ---------------------------------

  /** @param {{ agora: Date, prazoValidadeDias: number }} contexto */
  solicitar(contexto) {
    this.estado.solicitar(this, contexto);
  }

  confirmar(agora = new Date()) {
    this.estado.confirmar(this, agora);
  }

  cancelar(agora = new Date()) {
    this.estado.cancelar(this, agora);
  }

  expirar(agora = new Date()) {
    this.estado.expirar(this, agora);
  }

  // --- Information Expert: o resgate conhece o próprio prazo ---------------

  estaVencido(agora = new Date()) {
    const limite = deTextoBanco(this.expiraEm);
    return limite !== null && agora.getTime() > limite.getTime();
  }

  /** Cópia independente, usada para testar uma transição sem alterar este objeto. */
  clonar() {
    return new ResgateVantagem({ ...this, status: this.status });
  }

  /**
   * Ações que a interface pode oferecer agora (ex.: botão "Confirmar").
   * Pergunta ao próprio estado, simulando cada evento numa cópia, sem condicionais por status.
   */
  acoesDisponiveis(agora = new Date()) {
    return ACOES_DO_USUARIO.filter((acao) => {
      try {
        this.clonar()[acao](agora);
        return true;
      } catch {
        return false;
      }
    });
  }

  getDescricao() {
    const nome = this.vantagemNome ? ` "${this.vantagemNome}"` : '';
    return `Resgate da vantagem${nome} (${this.quantidade} moedas)`;
  }

  static fromRow(row) {
    if (!row) return null;
    return new ResgateVantagem({
      id: row.id ?? row.transacao_id,
      dataHora: row.data_hora,
      quantidade: row.quantidade,
      alunoId: row.aluno_id ?? null,
      vantagemId: row.vantagem_id ?? null,
      codigoCupom: row.codigo_cupom,
      alunoNome: row.aluno_nome ?? null,
      vantagemNome: row.vantagem_nome ?? null,
      empresaNome: row.empresa_nome ?? null,
      empresaId: row.empresa_id ?? null,
      status: row.status ?? ESTADOS_RESGATE.AGUARDANDO_UTILIZACAO.codigo,
      expiraEm: row.expira_em ?? null,
      confirmadoEm: row.confirmado_em ?? null,
      canceladoEm: row.cancelado_em ?? null,
    });
  }

  toJSON() {
    return {
      ...super.toJSON(),
      alunoId: this.alunoId ?? undefined,
      alunoNome: this.alunoNome ?? undefined,
      vantagemId: this.vantagemId ?? undefined,
      vantagemNome: this.vantagemNome ?? undefined,
      empresaNome: this.empresaNome ?? undefined,
      codigoCupom: this.codigoCupom,
      status: this.status,
      statusRotulo: this.estado.rotulo,
      expiraEm: this.expiraEm,
      confirmadoEm: this.confirmadoEm ?? undefined,
      canceladoEm: this.canceladoEm ?? undefined,
      acoes: this.acoesDisponiveis(),
    };
  }
}
