import { enfileirarEmail } from './EmailService.js';

// Mensagens registradas na mesma transação da movimentação financeira.

export async function emailTransferencia(client, { transacaoId, aluno, professorNome, quantidade, motivo }) {
  await enfileirarEmail(client, {
    transacaoId, chave: 'transferencia:' + transacaoId, destinatario: aluno.email,
    assunto: 'Você recebeu ' + quantidade + ' moedas estudantis',
    texto: 'Olá, ' + aluno.nome + '!\n\n' + professorNome + ' reconheceu seu mérito com ' + quantidade + ' moedas.\n\nMotivo: ' + motivo +
      '\n\nSeu saldo após este recebimento: ' + (aluno.saldo_moedas + quantidade) + ' moedas.\nAcesse sua conta para consultar o extrato.',
  });
}

export async function emailsDoCupom(client, row) {
  const validade = row.expira_em ? '\nVálido até: ' + new Date(row.expira_em).toLocaleString('pt-BR', { timeZone: process.env.APP_TIMEZONE || 'America/Sao_Paulo' }) : '';
  const detalhes = 'Código do cupom: ' + row.codigo_cupom + '\nVantagem: ' + row.vantagem + '\nParceiro: ' + row.empresa +
    '\nAluno: ' + row.aluno_nome + '\nValor: ' + row.quantidade + ' moedas.' + validade + '\n\nApresente este código no estabelecimento para a troca presencial.';
  await enfileirarEmail(client, {
    transacaoId: row.transacao_id, chave: 'resgate-aluno:' + row.transacao_id, destinatario: row.aluno_email,
    assunto: 'Seu cupom: ' + row.vantagem, texto: 'Olá, ' + row.aluno_nome + '!\n\nSeu resgate foi concluído.\n\n' + detalhes,
  });
  await enfileirarEmail(client, {
    transacaoId: row.transacao_id, chave: 'resgate-empresa:' + row.transacao_id, destinatario: row.empresa_email,
    assunto: 'Novo resgate: ' + row.vantagem, texto: 'Um aluno resgatou uma vantagem da sua empresa.\n\n' + detalhes +
      '\n\nConfira o código na área de cupons da empresa e confirme a utilização na entrega.',
  });
}

export async function emailsCancelamentoResgate(client, { estornoId, row, motivo }) {
  await enfileirarEmail(client, {
    transacaoId: estornoId, chave: 'estorno-aluno:' + estornoId, destinatario: row.aluno_email,
    assunto: 'Resgate cancelado: ' + row.vantagem,
    texto: 'Olá, ' + row.aluno_nome + '!\n\nO resgate do cupom ' + row.codigo_cupom + ' (' + row.vantagem + ') foi cancelado e ' +
      row.quantidade + ' moedas foram devolvidas ao seu saldo.\n\nMotivo: ' + motivo,
  });
  await enfileirarEmail(client, {
    transacaoId: estornoId, chave: 'estorno-empresa:' + estornoId, destinatario: row.empresa_email,
    assunto: 'Cupom cancelado: ' + row.vantagem,
    texto: 'O cupom ' + row.codigo_cupom + ' (' + row.vantagem + ') do aluno ' + row.aluno_nome +
      ' foi cancelado e não deve mais ser aceito.\n\nMotivo: ' + motivo,
  });
}

export async function emailsEstornoTransferencia(client, { estornoId, aluno, professor, quantidade, motivo }) {
  await enfileirarEmail(client, {
    transacaoId: estornoId, chave: 'estorno-aluno:' + estornoId, destinatario: aluno.email,
    assunto: 'Estorno de ' + quantidade + ' moedas estudantis',
    texto: 'Olá, ' + aluno.nome + '!\n\nO envio de ' + quantidade + ' moedas feito por ' + professor.nome +
      ' foi estornado pela administração e o valor foi retirado do seu saldo.\n\nMotivo: ' + motivo,
  });
  await enfileirarEmail(client, {
    transacaoId: estornoId, chave: 'estorno-professor:' + estornoId, destinatario: professor.email,
    assunto: 'Estorno do envio para ' + aluno.nome,
    texto: 'Olá, ' + professor.nome + '!\n\nO envio de ' + quantidade + ' moedas para ' + aluno.nome +
      ' foi estornado pela administração e o valor voltou ao seu saldo.\n\nMotivo: ' + motivo,
  });
}
