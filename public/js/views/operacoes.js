// ============================================================================
// Histórico de operações (Release 3 - funcionalidade 2.6, padrão Command).
// Usado por Aluno e Professor (suas operações; cancelar as pendentes) e pelo
// Administrador (todas as operações; estornar as efetivadas).
// ============================================================================
import { apiRequest } from '../api.js';
import {
  escapeHtml,
  formatarData,
  formatarMoedas,
  mostrarErro,
  mostrarMensagem,
  renderBadgeStatus,
  renderEstadoVazio,
} from '../util.js';

function detalhesOperacao(op) {
  const linhas = [`<strong>${escapeHtml(op.descricao)}</strong>`];
  if (op.motivo) linhas.push(`<span class="subtext">Motivo: ${escapeHtml(op.motivo)}</span>`);
  if (op.agendadaPara && op.status === 'PENDENTE') {
    linhas.push(`<span class="subtext">Agendada para ${escapeHtml(formatarData(op.agendadaPara))}</span>`);
  }
  if (op.operacaoOrigemId) linhas.push(`<span class="subtext">Reverte a operação #${Number(op.operacaoOrigemId)}</span>`);
  if (op.mensagemErro) linhas.push(`<span class="subtext texto-erro">${escapeHtml(op.mensagemErro)}</span>`);
  return linhas.join('');
}

function acoesOperacao(op, { usuarioId, administrador }) {
  const botoes = [];
  if (op.podeCancelar && (administrador || op.solicitanteId === usuarioId)) {
    botoes.push(`<button type="button" class="btn btn-sm btn-outline" data-cancelar-operacao="${Number(op.id)}">Cancelar</button>`);
  }
  if (administrador && op.podeEstornar) {
    botoes.push(`<button type="button" class="btn btn-sm btn-delete" data-estornar-operacao="${Number(op.id)}">Estornar</button>`);
  }
  return botoes.join(' ');
}

export function renderHistoricoOperacoes(operacoes, { usuarioId = null, administrador = false } = {}) {
  const tabela = operacoes.length
    ? `<div class="table-responsive">
        <table class="data-table">
          <thead><tr><th>#</th><th>Data</th><th>Operação</th><th>Detalhes</th><th>Solicitante</th><th>Situação</th><th>Moedas</th><th>Ações</th></tr></thead>
          <tbody>${operacoes
            .map(
              (op) => `
            <tr>
              <td>${Number(op.id)}</td>
              <td>${escapeHtml(formatarData(op.criadaEm))}</td>
              <td>${escapeHtml(op.tipoRotulo)}</td>
              <td>${detalhesOperacao(op)}</td>
              <td>${escapeHtml(op.solicitanteNome || '-')}</td>
              <td>${renderBadgeStatus(op.status, op.statusRotulo)}</td>
              <td class="col-valor">${op.quantidade === undefined ? '-' : escapeHtml(formatarMoedas(op.quantidade))}</td>
              <td class="actions-cell">${acoesOperacao(op, { usuarioId, administrador })}</td>
            </tr>`
            )
            .join('')}</tbody>
        </table>
      </div>`
    : renderEstadoVazio('Nenhuma operação registrada.');

  const ajuda = administrador
    ? 'Todas as operações do sistema. O estorno não apaga a operação original: cria uma operação compensatória ligada a ela.'
    : 'Envios e resgates em que você está envolvido. Operações pendentes (agendadas) podem ser canceladas por quem as solicitou.';

  return `
    <div class="card">
      <div class="card-header">
        <h2>Histórico de operações</h2>
        <button type="button" class="btn btn-sm btn-outline" data-recarregar-operacoes>Atualizar</button>
      </div>
      <p class="helper-text">${escapeHtml(ajuda)}</p>
      ${tabela}
    </div>`;
}

/** Monta a aba de histórico. `administrador` habilita o estorno. */
export function montarHistorico(ctx, { administrador = false } = {}) {
  return async (painel, { vigente }) => {
    const { operacoes: iniciais } = await apiRequest('/api/operacoes');
    if (!vigente()) return;
    // O painel é reaproveitado entre abas: a escuta fica num contêiner próprio desta aba.
    painel.innerHTML = '<div id="historico-operacoes"></div>';
    const area = painel.querySelector('#historico-operacoes');
    const desenhar = (operacoes) => {
      area.innerHTML = renderHistoricoOperacoes(operacoes, { usuarioId: ctx.usuario.id, administrador });
    };
    const carregar = async () => {
      const { operacoes } = await apiRequest('/api/operacoes');
      if (vigente()) desenhar(operacoes);
    };
    desenhar(iniciais);

    area.addEventListener('click', async (e) => {
      if (e.target.closest('[data-recarregar-operacoes]')) {
        await carregar().catch(mostrarErro);
        return;
      }

      const cancelar = e.target.closest('[data-cancelar-operacao]');
      if (cancelar) {
        const id = Number(cancelar.dataset.cancelarOperacao);
        if (!window.confirm(`Cancelar a operação #${id}? Ela não será executada.`)) return;
        cancelar.disabled = true;
        try {
          const res = await apiRequest(`/api/operacoes/${id}/cancelar`, { method: 'POST' });
          mostrarMensagem(res.message);
          await carregar();
        } catch (erro) {
          mostrarErro(erro);
          cancelar.disabled = false;
        }
        return;
      }

      const estornar = e.target.closest('[data-estornar-operacao]');
      if (estornar) {
        const id = Number(estornar.dataset.estornarOperacao);
        const motivo = window.prompt(`Motivo do estorno da operação #${id}:`);
        if (motivo === null) return;
        estornar.disabled = true;
        try {
          const res = await apiRequest(`/api/operacoes/${id}/estornar`, { method: 'POST', body: { motivo } });
          mostrarMensagem(res.message);
          await carregar();
        } catch (erro) {
          mostrarErro(erro);
          estornar.disabled = false;
        }
      }
    });
  };
}
