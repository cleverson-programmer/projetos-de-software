import { sincronizarCreditos } from '../src/services/CreditoService.js';
import { processarEmails } from '../src/services/EmailService.js';
import { executarManutencao } from '../src/services/JobService.js';
import { migrateDatabase } from './migrate.mjs';
import { isMain, runCommand } from './cli.mjs';

if (isMain(import.meta.url)) await runCommand(async () => {
  await migrateDatabase();
  console.log('Créditos semestrais:', await sincronizarCreditos());
  console.log('Cupons expirados e envios agendados:', await executarManutencao());
  await processarEmails(100);
});
