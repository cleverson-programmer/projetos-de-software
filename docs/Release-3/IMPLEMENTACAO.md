# Release 3 — Implementação das funcionalidades 2.3 e 2.6

Este documento descreve como as funcionalidades escolhidas no [Lab05S01](../Sprint-5-lab1/Lab05s01.md) foram implementadas, com o padrão de projeto GoF adotado em cada uma e a justificativa técnica.

| # | Funcionalidade | Padrão GoF | Padrões GRASP de apoio |
|---|---|---|---|
| 2.3 | Controle do ciclo de vida dos resgates | **State** | Information Expert, Polymorphism, Controller, Pure Fabrication, Protected Variations |
| 2.6 | Histórico e reversão de operações | **Command** | Indirection, Polymorphism, Information Expert, Pure Fabrication |

---

## 1. Funcionalidade 2.3 — Ciclo de vida dos resgates (State)

### Problema
O resgate muda de comportamento conforme a sua situação: só um cupom "Aguardando utilização" pode ser confirmado ou cancelado; um cupom confirmado não pode voltar a "Solicitado"; um cupom vencido expira. Escrever isso com `if (status === ...)` espalharia as regras pelo service, pelo controller e pelo job.

### Por que State
Cada situação vira um objeto com o mesmo contrato (`solicitar`, `confirmar`, `cancelar`, `expirar`). O `ResgateVantagem` (contexto) só delega ao estado atual. A regra de cada transição fica num único lugar, o estado correspondente, e incluir um estado novo não exige mexer no service nem no controller.

```
SOLICITADO ──solicitar()──▶ AGUARDANDO_UTILIZACAO ──confirmar()──▶ CONFIRMADO  (final)
                                      │ ──cancelar()───▶ CANCELADO   (final)
                                      └ ──expirar()────▶ EXPIRADO    (final)
```

- A classe base `EstadoResgate` **proíbe** todas as transições (lança 409). Cada estado concreto libera apenas as suas.
- `EstadoFinal` (Confirmado, Cancelado, Expirado) não libera nenhuma. Por isso "Confirmado → Solicitado" é impossível por construção.
- `AguardandoUtilizacao` confere o prazo (`expiraEm`) antes de confirmar ou cancelar.
- A interface pergunta ao próprio estado quais botões mostrar (`resgate.acoesDisponiveis()`, que simula cada evento numa cópia). Assim, nem o front-end nem a API têm condicionais por status.

### Arquivos
| Camada | Arquivo |
|---|---|
| Estados | `src/models/resgate/EstadosResgate.js` |
| Contexto | `src/models/ResgateVantagem.js` |
| DAO (transição com `UPDATE ... WHERE status = <anterior>`) | `src/dao/ResgateDAO.js` |
| Casos de uso | `src/services/ResgateService.js` |
| Controller | `src/controllers/ResgateController.js` |
| Expiração automática | `src/jobs/manutencaoJob.js` (a cada minuto) |
| Prazo de validade | `PRAZO_VALIDADE_CUPOM_DIAS` em `src/config/regras.js` (30 dias) |

### Ações de cada transição
| Transição | Quem dispara | Ação |
|---|---|---|
| Solicitado → Aguardando utilização | Aluno, ao resgatar | Debita as moedas, gera o código e a validade e envia os e-mails |
| Aguardando → Confirmado | Empresa dona da vantagem (`PATCH /api/resgates/:id/confirmar`) | Grava `confirmado_em` |
| Aguardando → Cancelado | Aluno dono do resgate (`PATCH /api/resgates/:id/cancelar`) | Devolve as moedas por meio de uma **operação de estorno** (2.6) |
| Aguardando → Expirado | Job de manutenção, ou o primeiro evento recebido depois do prazo | Marca como expirado; as moedas não são devolvidas |

---

## 2. Funcionalidade 2.6 — Histórico e reversão de operações (Command)

### Problema
O envio de moedas e o resgate eram executados direto no DAO. Não havia como registrar o pedido separado da execução, cancelar algo ainda não efetivado nem reverter sem apagar a transação original.

### Por que Command
Cada operação de negócio vira um objeto que guarda seus próprios dados e sabe se executar (`executar`) e se compensar (`compensar`). Quem pede a operação (controller, job, administrador) não precisa saber como ela é executada. Por isso ela pode ser:

- **registrada** antes de executar (status `PENDENTE`);
- **executada** agora ou num horário agendado (`EFETIVADA`, ou `FALHA` com o motivo);
- **cancelada** enquanto não for efetivada (`CANCELADA`);
- **estornada** depois de efetivada, gerando uma operação compensatória (`ESTORNADA`).

| Papel no Command | Classe |
|---|---|
| Command (base) | `src/models/operacoes/Operacao.js` |
| Comandos concretos | `EnvioMoedasOperacao`, `ResgateVantagemOperacao`, `EstornoOperacao` |
| Invoker | `src/services/OperacaoService.js` |
| Receivers | `TransacaoDAO`, `OperacaoDAO` (recebidos no `contexto` de `executar`) |
| Client | `TransacaoService` (cria os comandos), `ResgateService`, `OperacaoController` |
| Reconstrução a partir do banco | `src/models/operacoes/fabricaOperacoes.js` |

### Estorno sem apagar o histórico
`EstornoOperacao.executar()` pede à operação original que gere a sua compensação (Information Expert: só ela conhece origem, destino e valor):

- **Envio de moedas:** debita o aluno e devolve ao professor. É recusado (409) se o aluno já gastou as moedas, para preservar `saldo_moedas >= 0`.
- **Resgate:** cancela o cupom pelo State (recusado se já foi confirmado ou expirou) e devolve as moedas ao aluno.

A compensação grava uma nova transação do tipo `ESTORNO` na tabela `estornos`, com `transacao_origem_id` apontando para a original, que permanece intacta. A operação original passa a `ESTORNADA`, e a de estorno guarda `operacao_origem_id`. A execução do comando e a mudança de status ficam na mesma transação do banco: ou as duas são gravadas, ou nenhuma. Para isso, `withTransaction` passou a aceitar aninhamento com `SAVEPOINT`.

### Endpoints
| Método e rota | Perfil | Descrição |
|---|---|---|
| `POST /api/transacoes/enviar-moedas` com `agendarPara` (ISO) | Professor | Agenda o envio (202, `PENDENTE`). Sem o campo, envia na hora (201). |
| `GET /api/operacoes` | Aluno, Professor, Admin | Histórico (o admin vê todas; os demais, só as em que estão envolvidos) |
| `GET /api/operacoes/:id` | Aluno, Professor, Admin | Detalhe de uma operação |
| `POST /api/operacoes/:id/cancelar` | Quem solicitou, ou o Admin | Cancela uma operação pendente |
| `POST /api/operacoes/:id/estornar` `{ motivo }` | Admin | Estorno administrativo |

---

## 3. Banco de dados e migração

- Novas colunas em `resgates_vantagens`: `status`, `expira_em`, `confirmado_em`, `cancelado_em`.
- Novas tabelas: `estornos` e `operacoes`.
- `CHECK` atualizados: `usuarios.tipo` aceita `ADMIN`; `transacoes.tipo` aceita `ESTORNO`.
- **Bancos existentes são migrados automaticamente** na abertura (`src/config/migracoes.js`). A migração é idempotente, preserva todos os dados, recria `usuarios` e `transacoes` pelo procedimento oficial do SQLite para trocar o `CHECK`, define a validade dos cupons antigos e registra no histórico as transferências e resgates anteriores.
- O perfil **Administrador** não é criado automaticamente em bancos existentes. Use `npm run admin:criar -- <login> <senha> [email]`. Bancos novos trazem o usuário `admin` (senha `123456`).

## 4. Testes

`npm run test:release3` (`src/services/test_release3.js`) cobre:

- as transições permitidas e proibidas do State;
- a confirmação e o cancelamento com permissões;
- a expiração pelo job e no momento do evento;
- o envio agendado (pendente, cancelado, executado e com falha por saldo);
- o estorno administrativo (preservação da original, estorno duplicado, estorno de estorno e saldo já gasto);
- o histórico por perfil;
- as rotas novas e a consistência do schema.

A suíte roda numa cópia temporária do banco.

## 5. Decisões assumidas

- O cancelamento de um resgate pelo aluno é um estorno (Command) disparado pelo State. Assim, a devolução das moedas aparece no extrato e no histórico.
- Cupom expirado não devolve moedas e não pode ser estornado.
- O estado **Pendente** existe na prática para envios **agendados**. Envios e resgates imediatos passam por Pendente e são efetivados na mesma requisição.
- O estorno de um envio é recusado se o aluno já não tiver o saldo correspondente. A tentativa fica registrada como `FALHA`.
