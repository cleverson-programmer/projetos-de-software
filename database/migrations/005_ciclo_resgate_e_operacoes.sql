-- Release 3: 2.3 ciclo de vida dos resgates (State) e 2.6 histórico e reversão de operações (Command).
-- Somente estrutura; os dados existentes são tratados pela migration 006.

-- Perfil administrativo (estorno) e transação compensatória.
ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_tipo_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_tipo_check CHECK (tipo IN ('ALUNO', 'PROFESSOR', 'EMPRESA', 'ADMIN'));
ALTER TABLE transacoes DROP CONSTRAINT IF EXISTS transacoes_tipo_check;
ALTER TABLE transacoes ADD CONSTRAINT transacoes_tipo_check CHECK (tipo IN ('TRANSFERENCIA', 'CREDITO', 'RESGATE', 'ESTORNO'));

-- 2.3 Estado do resgate. O prazo padrão também vale para registros importados do SQLite.
ALTER TABLE resgates_vantagens ADD COLUMN status VARCHAR(25) NOT NULL DEFAULT 'AGUARDANDO_UTILIZACAO';
ALTER TABLE resgates_vantagens ADD CONSTRAINT resgates_status_check
    CHECK (status IN ('SOLICITADO', 'AGUARDANDO_UTILIZACAO', 'CONFIRMADO', 'CANCELADO', 'EXPIRADO'));
ALTER TABLE resgates_vantagens ADD COLUMN expira_em TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days');
ALTER TABLE resgates_vantagens ADD COLUMN cancelado_em TIMESTAMPTZ;
ALTER TABLE resgates_vantagens ADD COLUMN expirado_em TIMESTAMPTZ;
CREATE INDEX resgates_aguardando_expiracao ON resgates_vantagens(expira_em) WHERE status = 'AGUARDANDO_UTILIZACAO';

-- 2.6 Estorno: nova transação ligada à original, que permanece intacta. Cada transação só pode ser estornada uma vez.
CREATE TABLE estornos (
    transacao_id BIGINT PRIMARY KEY REFERENCES transacoes(id) ON DELETE CASCADE,
    transacao_origem_id BIGINT NOT NULL UNIQUE REFERENCES transacoes(id) ON DELETE RESTRICT,
    solicitante_id BIGINT NOT NULL REFERENCES usuarios(id),
    motivo TEXT NOT NULL CHECK (length(btrim(motivo)) > 0)
);

-- 2.6 Operações (Command): registradas antes da execução e administráveis depois dela.
CREATE TABLE operacoes (
    id BIGSERIAL PRIMARY KEY,
    tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('TRANSFERENCIA', 'RESGATE', 'ESTORNO')),
    status VARCHAR(12) NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'EFETIVADA', 'CANCELADA', 'FALHA', 'ESTORNADA')),
    solicitante_id BIGINT NOT NULL REFERENCES usuarios(id),
    envolvidos BIGINT[] NOT NULL DEFAULT '{}',
    dados JSONB NOT NULL DEFAULT '{}'::jsonb,
    transacao_id BIGINT UNIQUE REFERENCES transacoes(id),
    operacao_origem_id BIGINT REFERENCES operacoes(id),
    agendada_para TIMESTAMPTZ,
    mensagem_erro VARCHAR(500),
    criada_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizada_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX operacoes_envolvidos_idx ON operacoes USING GIN (envolvidos);
CREATE INDEX operacoes_agendadas_idx ON operacoes(agendada_para, id) WHERE status = 'PENDENTE';
CREATE INDEX operacoes_origem_idx ON operacoes(operacao_origem_id);
