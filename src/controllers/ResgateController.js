import { ResgateService } from '../services/ResgateService.js';

/** GRASP Controller dos eventos do ciclo de vida do resgate (funcionalidade 2.3). */
export class ResgateController {
  constructor(service = new ResgateService()) {
    this.service = service;
  }

  confirmar(req, res, id) {
    const resgate = this.service.confirmar(req.auth.id, id);
    res.sendJson(200, { message: 'Utilização do cupom confirmada.', resgate });
  }

  async cancelar(req, res, id) {
    const resultado = await this.service.cancelar(req.auth.id, id);
    res.sendJson(200, { message: 'Resgate cancelado. As moedas foram devolvidas ao seu saldo.', ...resultado });
  }
}
