import { criarErro } from '../../utils/erros.js';
import { somarDias, paraTextoBanco } from '../../utils/datas.js';

/**
 * Padrão GoF State — ciclo de vida de um ResgateVantagem (funcionalidade 2.3).
 *
 * Cada estado é um objeto com o MESMO contrato (solicitar, confirmar, cancelar, expirar).
 * O ResgateVantagem (contexto) apenas delega ao estado atual; cada estado decide se o evento
 * é permitido e qual é o próximo estado. Não há `if/switch` por status no resto do sistema:
 * incluir um novo estado é criar uma nova classe e registrá-la em `ESTADOS_RESGATE`.
 *
 * Por padrão (classe base) toda transição é proibida; cada estado concreto libera só as suas.
 *
 *   SOLICITADO ──solicitar()──▶ AGUARDANDO_UTILIZACAO ──confirmar()──▶ CONFIRMADO   (final)
 *                                         │ ──cancelar()───▶ CANCELADO    (final)
 *                                         └ ──expirar()────▶ EXPIRADO     (final)
 */
export class EstadoResgate {
  /** @param {string} codigo valor gravado em `resgates_vantagens.status` */
  constructor(codigo, rotulo) {
    this.codigo = codigo;
    this.rotulo = rotulo;
  }

  /** Estado final: nenhuma transição de saída. */
  get final() {
    return false;
  }

  /** @param {import('../ResgateVantagem.js').ResgateVantagem} _resgate */
  solicitar(_resgate, _contexto) {
    throw this.transicaoNegada('solicitado');
  }

  confirmar(_resgate, _agora) {
    throw this.transicaoNegada('confirmado');
  }

  cancelar(_resgate, _agora) {
    throw this.transicaoNegada('cancelado');
  }

  expirar(_resgate, _agora) {
    throw this.transicaoNegada('expirado');
  }

  transicaoNegada(acao) {
    return criarErro(409, `Transição não permitida: um resgate "${this.rotulo}" não pode ser ${acao}.`);
  }
}

/** O aluno pediu a vantagem; ainda não há cupom válido. */
class EstadoSolicitado extends EstadoResgate {
  constructor() {
    super('SOLICITADO', 'Solicitado');
  }

  /**
   * Gera a validade do cupom e passa a aguardar a utilização.
   * @param {{ agora: Date, prazoValidadeDias: number }} contexto
   */
  solicitar(resgate, { agora, prazoValidadeDias }) {
    resgate.expiraEm = paraTextoBanco(somarDias(agora, prazoValidadeDias));
    resgate.mudarEstado(ESTADOS_RESGATE.AGUARDANDO_UTILIZACAO);
  }
}

/** Cupom gerado e enviado ao aluno; pode ser confirmado, cancelado ou expirar. */
class EstadoAguardandoUtilizacao extends EstadoResgate {
  constructor() {
    super('AGUARDANDO_UTILIZACAO', 'Aguardando utilização');
  }

  confirmar(resgate, agora) {
    this.#exigirDentroDoPrazo(resgate, agora);
    resgate.confirmadoEm = paraTextoBanco(agora);
    resgate.mudarEstado(ESTADOS_RESGATE.CONFIRMADO);
  }

  cancelar(resgate, agora) {
    this.#exigirDentroDoPrazo(resgate, agora);
    resgate.canceladoEm = paraTextoBanco(agora);
    resgate.mudarEstado(ESTADOS_RESGATE.CANCELADO);
  }

  expirar(resgate, agora) {
    if (!resgate.estaVencido(agora)) {
      throw criarErro(409, 'O cupom ainda está dentro do prazo de validade.');
    }
    resgate.mudarEstado(ESTADOS_RESGATE.EXPIRADO);
  }

  #exigirDentroDoPrazo(resgate, agora) {
    if (resgate.estaVencido(agora)) {
      throw criarErro(409, 'O prazo de utilização deste cupom terminou.');
    }
  }
}

/** Estados finais: herdam a proibição de todas as transições. */
class EstadoFinal extends EstadoResgate {
  get final() {
    return true;
  }
}

class EstadoConfirmado extends EstadoFinal {
  constructor() {
    super('CONFIRMADO', 'Confirmado');
  }
}

class EstadoCancelado extends EstadoFinal {
  constructor() {
    super('CANCELADO', 'Cancelado');
  }
}

class EstadoExpirado extends EstadoFinal {
  constructor() {
    super('EXPIRADO', 'Expirado');
  }
}

/** Instâncias únicas (sem estado próprio), compartilhadas por todos os resgates. */
export const ESTADOS_RESGATE = Object.freeze({
  SOLICITADO: new EstadoSolicitado(),
  AGUARDANDO_UTILIZACAO: new EstadoAguardandoUtilizacao(),
  CONFIRMADO: new EstadoConfirmado(),
  CANCELADO: new EstadoCancelado(),
  EXPIRADO: new EstadoExpirado(),
});

/** Estado correspondente a um código gravado no banco. */
export function estadoResgate(codigo) {
  const estado = ESTADOS_RESGATE[codigo];
  if (!estado) {
    throw new Error(`Status de resgate desconhecido: ${codigo}`);
  }
  return estado;
}
