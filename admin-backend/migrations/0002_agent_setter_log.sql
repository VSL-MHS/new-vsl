-- 0002_agent_setter_log.sql — the Setter Lead Logic Agent's share log (DB phase A, 2026-11-26).
-- Until now lib/setter-agent.js created this table on first use; production never had it
-- because the agent had not logged a share there yet. From here the migration owns it.
CREATE TABLE IF NOT EXISTS public.agent_setter_log (
    id          BIGSERIAL PRIMARY KEY,
    lead_phone  TEXT NOT NULL,
    caller_id   INT NOT NULL,
    pay_state   TEXT,
    why         TEXT,                          -- 'turn' | 'owed' | 'next'
    passed      INT[] NOT NULL DEFAULT '{}',   -- whose turn it was, but who don't take this state
    source      TEXT NOT NULL DEFAULT 'agent', -- 'agent' (every 5 min) | 'done' (Leads Logic Done)
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_setter_log_at ON public.agent_setter_log (created_at DESC);
