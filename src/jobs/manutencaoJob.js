import { INTERVALO_MANUTENCAO_MS } from '../config/regras.js';
import { ResgateService } from '../services/ResgateService.js';
import { OperacaoService } from '../services/OperacaoService.js';

/**
 * Uma rodada de manutenção da Release 3:
 * - expira os cupons cujo prazo terminou (2.3: AGUARDANDO_UTILIZACAO -> EXPIRADO);
 * - executa os envios de moedas agendados cujo horário chegou (2.6).
 * Nunca lança: uma falha não derruba o servidor.
 */
export async function executarManutencao({
  resgateService = new ResgateService(),
  operacaoService = new OperacaoService(),
} = {}) {
  const resumo = { expirados: 0, executadas: 0, falhas: 0 };
  try {
    resumo.expirados = resgateService.expirarVencidos();
    if (resumo.expirados > 0) {
      console.log(`[Manutenção] ${resumo.expirados} cupom(ns) vencido(s) marcado(s) como expirado(s).`);
    }
  } catch (erro) {
    console.error('[Manutenção] falha ao expirar cupons:', erro.message);
  }
  try {
    const { executadas, falhas } = await operacaoService.executarAgendadas();
    resumo.executadas = executadas;
    resumo.falhas = falhas;
    if (executadas + falhas > 0) {
      console.log(`[Manutenção] operações agendadas: ${executadas} executada(s), ${falhas} com falha.`);
    }
  } catch (erro) {
    console.error('[Manutenção] falha ao executar operações agendadas:', erro.message);
  }
  return resumo;
}

/**
 * Inicia a manutenção automática: executa na hora e depois a cada `INTERVALO_MANUTENCAO_MS`.
 * Deve ser chamado somente na inicialização do servidor, nunca no import dos módulos.
 * @returns {NodeJS.Timeout}
 */
export function iniciarManutencao(servicos = {}) {
  let rodando = false;
  const rodada = async () => {
    if (rodando) return; // não sobrepõe rodadas
    rodando = true;
    try {
      await executarManutencao(servicos);
    } finally {
      rodando = false;
    }
  };
  rodada();
  const temporizador = setInterval(rodada, INTERVALO_MANUTENCAO_MS);
  temporizador.unref();
  return temporizador;
}
