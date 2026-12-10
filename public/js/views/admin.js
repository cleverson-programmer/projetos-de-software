// ============================================================================
// Perfil ADMINISTRADOR: histórico de todas as operações e estorno (Release 3 - 2.6).
// ============================================================================
import { montarHistorico } from './operacoes.js';

export function abasAdmin(ctx) {
  return [{ id: 'operacoes', rotulo: 'Operações', montar: montarHistorico(ctx, { administrador: true }) }];
}
