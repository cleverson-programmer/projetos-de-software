import { fail } from '../../utils/validation.js';
import { DIA_MS } from '../../config/regras.js';

/** Erro de prazo: o serviço o usa para registrar a expiração antes de responder. */
export const CUPOM_VENCIDO = 'CUPOM_VENCIDO';

function vencido() {
  const error = new Error('O prazo de utilização deste cupom terminou; o resgate foi marcado como expirado.');
  error.statusCode = 409;
  error.code = CUPOM_VENCIDO;
  throw error;
}

/**
 * GoF State — estado abstrato de um ResgateVantagem.
 * Por padrão NENHUMA transição é permitida: cada estado concreto libera apenas as suas.
 * Assim, uma transição proibida (por exemplo, Confirmado → Solicitado) é impossível por construção.
 */
class EstadoResgate {
  constructor(codigo, rotulo) {
    this.codigo = codigo;
    this.rotulo = rotulo;
  }

  get final() { return false; }

  negar(acao) {
    fail(409, 'Transição não permitida: um resgate "' + this.rotulo + '" não pode ser ' + acao + '.');
  }

  solicitar() { this.negar('solicitado novamente'); }
  confirmar() { this.negar('confirmado'); }
  cancelar() { this.negar('cancelado'); }
  expirar() { this.negar('expirado'); }
  reenviar() { this.negar('reenviado'); }
}

/** Estado inicial: o aluno pediu a vantagem, mas o cupom ainda não foi emitido. */
class Solicitado extends EstadoResgate {
  constructor() { super('SOLICITADO', 'Solicitado'); }

  solicitar(resgate, agora, prazoDias) {
    resgate.expiraEm = new Date(agora.getTime() + prazoDias * DIA_MS);
    resgate.mudarPara('AGUARDANDO_UTILIZACAO');
  }
}

/** Cupom emitido e válido até expiraEm: único estado com saídas. */
class AguardandoUtilizacao extends EstadoResgate {
  constructor() { super('AGUARDANDO_UTILIZACAO', 'Aguardando utilização'); }

  confirmar(resgate, agora) {
    if (resgate.estaVencido(agora)) vencido();
    resgate.confirmadoEm = agora;
    resgate.mudarPara('CONFIRMADO');
  }

  cancelar(resgate, agora) {
    if (resgate.estaVencido(agora)) vencido();
    resgate.canceladoEm = agora;
    resgate.mudarPara('CANCELADO');
  }

  expirar(resgate, agora) {
    if (!resgate.estaVencido(agora)) fail(409, 'O cupom ainda está dentro do prazo de utilização.');
    resgate.expiradoEm = agora;
    resgate.mudarPara('EXPIRADO');
  }

  reenviar(resgate, agora) {
    if (resgate.estaVencido(agora)) vencido();
  }
}

/** Estados finais: não liberam nenhuma transição. */
class EstadoFinal extends EstadoResgate {
  get final() { return true; }
}
class Confirmado extends EstadoFinal { constructor() { super('CONFIRMADO', 'Utilizado'); } }
class Cancelado extends EstadoFinal { constructor() { super('CANCELADO', 'Cancelado'); } }
class Expirado extends EstadoFinal { constructor() { super('EXPIRADO', 'Expirado'); } }

/** Os estados não guardam dados do resgate; por isso uma instância de cada é compartilhada. */
export const ESTADOS_RESGATE = Object.freeze(Object.fromEntries(
  [new Solicitado(), new AguardandoUtilizacao(), new Confirmado(), new Cancelado(), new Expirado()]
    .map((estado) => [estado.codigo, Object.freeze(estado)])
));

export function estadoResgate(codigo) {
  const estado = ESTADOS_RESGATE[codigo];
  if (!estado) throw new Error('Estado de resgate desconhecido: ' + codigo);
  return estado;
}
