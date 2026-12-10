import { OperacaoService } from '../services/OperacaoService.js';

/** GRASP Controller do histórico de operações (funcionalidade 2.6). */
export class OperacaoController {
  constructor(service = new OperacaoService()) {
    this.service = service;
  }

  listar(req, res) {
    res.sendJson(200, { operacoes: this.service.listar(req.auth) });
  }

  buscar(req, res, id) {
    res.sendJson(200, { operacao: this.service.buscar(id, req.auth) });
  }

  cancelar(req, res, id) {
    const operacao = this.service.cancelar(id, req.auth);
    res.sendJson(200, { message: 'Operação cancelada. Ela não será executada.', operacao });
  }

  async estornar(req, res, id) {
    const { operacao, resultado } = await this.service.estornar(id, req.auth, (req.body || {}).motivo);
    res.sendJson(201, {
      message: 'Estorno realizado. A operação original foi preservada e marcada como estornada.',
      operacao,
      estorno: resultado.estorno,
    });
  }
}
