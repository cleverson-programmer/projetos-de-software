import { getDatabase } from '../config/database.js';
import { sincronizarCreditos } from './CreditoService.js';
import { processarEmails, pararEmails } from './EmailService.js';
import { expirarResgatesVencidos } from './CupomService.js';
import { GerenciadorOperacoes } from './GerenciadorOperacoes.js';
import { INTERVALO_MANUTENCAO_MS } from '../config/regras.js';

/** Expira cupons vencidos (State) e executa envios agendados (Command). */
export async function executarManutencao() {
  const expirados = await expirarResgatesVencidos();
  const agendadas = await new GerenciadorOperacoes().executarAgendadas();
  return { expirados, ...agendadas };
}

export function iniciarJobs() {
  let creditRun;
  let maintenanceRun;
  const runCredits = () => {
    if (!creditRun) creditRun = sincronizarCreditos()
      .catch((error) => console.error('Crédito semestral pendente:', error.code || 'CREDIT_ERROR'))
      .finally(() => { creditRun = null; });
    return creditRun;
  };
  const runMaintenance = () => {
    if (!maintenanceRun) maintenanceRun = executarManutencao()
      .catch((error) => console.error('Manutenção de cupons e agendamentos:', error.code || 'MAINTENANCE_ERROR'))
      .finally(() => { maintenanceRun = null; });
    return maintenanceRun;
  };
  const runMail = () => processarEmails().catch((error) => console.error('Fila de emails:', error.code || 'EMAIL_ERROR'));
  const creditTimer = setInterval(runCredits, 60000);
  const maintenanceTimer = setInterval(runMaintenance, INTERVALO_MANUTENCAO_MS);
  const mailTimer = setInterval(runMail, 15000);
  const cleanupTimer = setInterval(() => {
    getDatabase().query('DELETE FROM sessoes WHERE expira_em < NOW()').catch((error) => console.error('Limpeza de sessões:', error.code));
  }, 3600000);
  const timers = [creditTimer, maintenanceTimer, mailTimer, cleanupTimer];
  for (const timer of timers) timer.unref();
  void runMail();
  void runMaintenance();
  return async () => {
    for (const timer of timers) clearInterval(timer);
    await Promise.all([creditRun, maintenanceRun, pararEmails()]);
  };
}
