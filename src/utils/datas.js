/**
 * Conversões entre `Date` e o texto de data/hora gravado pelo SQLite
 * (`YYYY-MM-DD HH:MM:SS`, sempre em UTC, igual ao `CURRENT_TIMESTAMP`).
 */

/** `Date` -> `YYYY-MM-DD HH:MM:SS` (UTC). */
export function paraTextoBanco(data) {
  return data.toISOString().slice(0, 19).replace('T', ' ');
}

/** `YYYY-MM-DD HH:MM:SS` (UTC) -> `Date`. Retorna `null` para valor vazio ou inválido. */
export function deTextoBanco(texto) {
  if (texto === null || texto === undefined || texto === '') return null;
  if (texto instanceof Date) return texto;
  const normalizado = String(texto).trim().replace(' ', 'T');
  const data = new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(normalizado) ? normalizado : `${normalizado}Z`);
  return Number.isNaN(data.getTime()) ? null : data;
}

/** Soma dias a uma data, sem alterar a original. */
export function somarDias(data, dias) {
  return new Date(data.getTime() + dias * 24 * 3600 * 1000);
}
