// Regras de negócio da Release 3 (ciclo de vida do resgate e histórico de operações).

function inteiroPositivo(valor, padrao) {
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero > 0 ? numero : padrao;
}

/** Dias em que um cupom fica "Aguardando utilização" antes de expirar. */
export const PRAZO_VALIDADE_CUPOM_DIAS = inteiroPositivo(process.env.CUPOM_VALIDADE_DIAS, 30);

/** Antecedência máxima para agendar um envio de moedas. */
export const AGENDAMENTO_MAXIMO_DIAS = 30;

/** Tamanho máximo do motivo informado em um estorno. */
export const MOTIVO_ESTORNO_MAXIMO = 500;

/** Intervalo da rotina que expira cupons e executa envios agendados. */
export const INTERVALO_MANUTENCAO_MS = 60000;

export const DIA_MS = 24 * 60 * 60 * 1000;
