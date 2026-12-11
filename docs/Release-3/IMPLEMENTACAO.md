# Release 3: funcionalidades 2.3 e 2.6

Este documento descreve como as duas funcionalidades escolhidas para a Release 3 foram implementadas. Para cada uma, indica o padrão de projeto GoF adotado e a justificativa técnica.

| # | Funcionalidade | Padrão GoF | Padrões GRASP de apoio |
|---|---|---|---|
| 2.3 | Controle do ciclo de vida dos resgates | **State** | Information Expert, Polymorphism, Pure Fabrication, Protected Variations |
| 2.6 | Histórico e reversão de operações | **Command** | Indirection, Polymorphism, Information Expert, Pure Fabrication |

---

## 1. Funcionalidade 2.3: ciclo de vida dos resgates (State)

### Problema
Antes desta release, o cupom tinha só duas situações, deduzidas de `confirmado_em` ("Disponível" e "Utilizado"). Não havia validade, cancelamento nem expiração. Controlar essas situações com `if (status === ...)` espalharia as regras pelo `CupomService`, pela rotina periódica e pela interface.

### Por que State
Cada situação do resgate é um objeto com o mesmo contrato: `solicitar`, `confirmar`, `cancelar`, `expirar` e `reenviar`. O `ResgateVantagem` (o contexto) apenas delega ao estado atual. A regra de cada transição fica em um único lugar, o estado correspondente. Para incluir um estado novo, basta criar uma classe; o serviço, o controller e a interface não mudam.

```
SOLICITADO ──solicitar()──▶ AGUARDANDO_UTILIZACAO ──confirmar()──▶ CONFIRMADO  (final, rótulo "Utilizado")
                                      │ ──cancelar()───▶ CANCELADO   (final)
                                      └ ──expirar()────▶ EXPIRADO    (final)
```

- A classe base `EstadoResgate` **proíbe** todas as transições e responde 409. Cada estado concreto libera apenas as suas.
- Os estados finais (Confirmado, Cancelado e Expirado) não liberam nenhuma transição. Por isso a transição "Confirmado → Solicitado" é impossível por construção.
- O estado `AguardandoUtilizacao` confere o prazo (`expiraEm`) antes de confirmar, cancelar ou reenviar. Se o prazo terminou, o resgate passa a Expirado, essa mudança é gravada e a resposta é 409.
- A interface não decide quais botões mostrar. O backend pergunta ao próprio estado (`acoesDisponiveis()`, que simula cada evento numa cópia) e envia a lista `acoes`, filtrada pelo perfil: a empresa pode confirmar e o aluno pode cancelar.

### Arquivos
| Papel | Arquivo |
|---|---|
| Estados (State) | `src/models/resgate/EstadosResgate.js` |
| Contexto | `src/models/ResgateVantagem.js` |
| Persistência (`UPDATE ... WHERE status = <anterior>`) | `src/dao/ResgateDAO.js` |
| Casos de uso | `src/services/CupomService.js` |
| Expiração periódica | `src/services/JobService.js` (`executarManutencao`, a cada minuto) |
| Prazo de validade | `src/config/regras.js`: `PRAZO_VALIDADE_CUPOM_DIAS`, 30 dias, configurável por `CUPOM_VALIDADE_DIAS` |

### Transições
| Transição | Quem dispara | O que acontece |
|---|---|---|
| Solicitado → Aguardando utilização | Aluno, ao resgatar (`POST /api/resgates`) | Debita as moedas, gera o código e a validade e enfileira os e-mails |
| Aguardando → Confirmado | Empresa dona da vantagem (`POST /api/cupons/:id/confirmar`) | Grava `confirmado_em` e `confirmado_por` |
| Aguardando → Cancelado | Aluno dono do resgate (`POST /api/cupons/:id/cancelar`) ou administrador (estorno) | Devolve as moedas por uma **operação de estorno** (2.6) e avisa aluno e empresa por e-mail |
| Aguardando → Expirado | Rotina de manutenção, ou o primeiro evento recebido depois do prazo | Grava `expirado_em`; as moedas não são devolvidas |

---

## 2. Funcionalidade 2.6: histórico e reversão de operações (Command)

### Problema
O envio de moedas e o resgate eram executados diretamente nos serviços, de forma imediata. Não havia como registrar um pedido separado da sua execução, cancelar algo que ainda não tinha sido efetivado nem reverter uma operação sem apagar a transação original.

### Por que Command
Cada operação de negócio vira um objeto que guarda quem a solicitou e os próprios dados, e sabe se executar (`executar`) e gerar a própria compensação (`compensar`). Quem pede a operação (o controller, a rotina periódica ou o administrador) não precisa saber como ela é executada. Por isso a operação pode ser:

- **registrada** antes da execução, com status `PENDENTE`;
- **executada** agora ou no horário agendado, terminando em `EFETIVADA` ou, se der erro, em `FALHA` com o motivo;
- **cancelada** enquanto não tiver sido efetivada (`CANCELADA`);
- **estornada** depois de efetivada, por meio de uma nova operação compensatória (a original fica `ESTORNADA`).

| Papel no Command | Classe |
|---|---|
| Command (base) | `src/models/operacoes/Operacao.js` |
| Comandos concretos | `TransferenciaMoedasOperacao`, `ResgateVantagemOperacao`, `EstornoOperacao` |
| Invoker | `src/services/GerenciadorOperacoes.js` |
| Receivers | cliente da transação PostgreSQL, `OperacaoDAO` e `ResgateDAO`, recebidos pelo `contexto` de `executar` |
| Client | `MoedaService` e `CupomService`, que criam os comandos |
| Reconstrução a partir do banco | `src/models/operacoes/fabricaOperacoes.js` |

### Estorno sem apagar o histórico
`EstornoOperacao.executar()` pede à operação original que gere a sua compensação. Pelo princípio Information Expert, só ela conhece a origem, o destino e o valor.

- **Envio de moedas:** debita o aluno e devolve ao professor. É recusado (409) se o aluno já gastou as moedas, para manter `saldo_moedas >= 0`.
- **Resgate:** cancela o cupom passando pelo State, o que é recusado se o cupom já foi utilizado ou expirou, e devolve as moedas ao aluno.
- **Estorno:** não pode ser estornado.

A compensação grava uma nova transação do tipo `ESTORNO` e um registro na tabela `estornos`, ligado à transação original por `transacao_origem_id`, que é `UNIQUE`; assim, uma transação só pode ser estornada uma vez. A transação original permanece intacta. No extrato, as duas aparecem: a original marcada como "Estornada" e o estorno como um novo lançamento. A execução, a mudança de status da operação e os e-mails ficam na mesma transação do banco: ou tudo é gravado, ou nada é.

### Integração com o que já existia
- A idempotência por `Idempotency-Key` (`OperacaoService.executarOperacao`) continua protegendo envios e resgates. O invoker executa o comando dentro dela.
- Quando uma execução imediata falha por regra de negócio (saldo insuficiente, preço alterado e casos semelhantes), a transação é desfeita e a tentativa fica no histórico como `FALHA`.
- Envios agendados são executados pela rotina de manutenção com `FOR UPDATE SKIP LOCKED`, então várias réplicas não executam a mesma operação duas vezes. Cada execução usa um `SAVEPOINT`: se falhar, a movimentação é desfeita e a operação fica registrada como `FALHA` com o motivo.

### Endpoints
| Método e rota | Perfil | Descrição |
|---|---|---|
| `POST /api/transferencias` com `agendarPara` (ISO, até 30 dias) | Professor | Agenda o envio (202, `PENDENTE`). Sem o campo, envia na hora (201). |
| `POST /api/cupons/:id/cancelar` | Aluno | Cancela o resgate e devolve as moedas (estorno) |
| `GET /api/operacoes?antesDe=` | Aluno, Professor, Admin | Histórico paginado. O admin vê todas as operações; os demais, só aquelas em que participam. |
| `GET /api/operacoes/:id` | Aluno, Professor, Admin | Detalhe de uma operação |
| `POST /api/operacoes/:id/cancelar` | Quem solicitou, ou o Admin | Cancela uma operação pendente |
| `POST /api/operacoes/:id/estornar` com `{ "motivo": "..." }` | Admin | Estorno administrativo |

---

## 3. Banco de dados

- **Migration 005 (estrutura):**
  - `usuarios.tipo` passa a aceitar `ADMIN` e `transacoes.tipo` passa a aceitar `ESTORNO`.
  - `resgates_vantagens` ganha as colunas `status`, `expira_em`, `cancelado_em` e `expirado_em`.
  - São criadas as tabelas `estornos` e `operacoes` (`dados JSONB` e `envolvidos BIGINT[]`, com índice GIN).
- **Migration 006 (dados):**
  - Cupons já confirmados passam a `CONFIRMADO`.
  - Os cupons ainda não utilizados recebem 30 dias de validade a partir da migração, para que nenhum cupom antigo expire de repente.
  - Transferências e resgates anteriores entram no histórico como operações `EFETIVADA`.
  - É criada a conta `admin.demo`.
- Nenhum saldo ou transação existente é alterado. As duas migrations são aplicadas pelo entrypoint, como as anteriores.
- Na importação de SQLite, a 006 é aplicada depois da importação, como a 003 e a 004.

## 4. Perfil Administrador

O estorno é uma ação administrativa. A conta `admin.demo` usa a senha `DEFAULT_ADMIN_PASSWORD` (padrão `Admin@123456`) e o e-mail `DEFAULT_ADMIN_EMAIL`. Em uma publicação real, defina essas variáveis antes da primeira execução da migration 006 ou troque a senha em "Minha conta" logo após o primeiro acesso. O administrador vê apenas o Histórico de operações e Minha conta; não tem extrato, cupons nem resgates.

## 5. Decisões assumidas

- O cancelamento de um resgate pelo aluno é um estorno (Command) autorizado pelo State. Assim, a devolução aparece no extrato e no histórico.
- Um cupom expirado não devolve moedas e não pode ser estornado.
- Na prática, o estado Pendente existe para os envios **agendados**. Envios e resgates imediatos passam por Pendente e são efetivados na mesma transação.
- No agendamento, o sistema valida o aluno (mesma instituição e RG preenchido). O saldo do professor é conferido no horário da execução.
- A confirmação de um cupom já utilizado agora responde 409 (transição não permitida), em vez de devolver o cupom sem alterações.
- O reenvio de e-mails só é permitido para cupons que aguardam utilização.

## 6. Validação

Os comandos a seguir foram executados contra um PostgreSQL 16 local:

- Migrações sobre um banco criado pela versão anterior da `prd`, com um envio, um resgate confirmado e um resgate pendente: os dados foram preservados, os estados e o histórico foram preenchidos retroativamente e uma segunda execução não altera nada.
- Migrações sobre um banco vazio.
- Fluxos HTTP:
  - transições permitidas e proibidas;
  - expiração no evento e pela rotina;
  - agendamento, cancelamento, execução e falha por saldo;
  - idempotência;
  - histórico por perfil;
  - estorno administrativo, incluindo concorrência, estorno duplicado, estorno de estorno e saldo já gasto;
  - permissões.
- Interface no navegador com os quatro perfis, sem erros no console.

O roteiro manual está nas seções 9 e 10 de [GUIA_MANUAL.md](../GUIA_MANUAL.md).
