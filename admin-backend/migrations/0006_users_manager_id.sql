-- 0006_users_manager_id.sql — DB phase B, step 3 (2026-11-26).
-- users.manager / users.assistant_manager hold a NAME ("pramoth", "PRAMOTH GOPI" — the same
-- person), so a renamed manager silently breaks the team. This adds manager_id /
-- assistant_manager_id (real user ids) next to them. Expand step only: the code keeps
-- writing the names; a trigger fills the ids from them, so both stay in step until the
-- code reads the ids (then the name columns go).
-- Deleting a manager's user row leaves their team without an id (SET NULL), never blocks it.
SET LOCAL lock_timeout = '5s';

-- Name → user id: an exact (case/space-insensitive) name match if exactly one user has
-- it, else the one user whose FIRST name matches ("pramoth" → "PRAMOTH GOPI"), else NULL.
CREATE FUNCTION public.user_id_by_name(n TEXT) RETURNS INTEGER LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM public.users
          WHERE lower(trim(name)) = lower(trim(n))),
        (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM public.users
          WHERE lower(split_part(trim(name), ' ', 1)) = lower(trim(n)))
    )
    WHERE nullif(trim(n), '') IS NOT NULL
$$;

ALTER TABLE public.users
    ADD COLUMN manager_id INTEGER REFERENCES public.users (id) ON DELETE SET NULL,
    ADD COLUMN assistant_manager_id INTEGER REFERENCES public.users (id) ON DELETE SET NULL;

UPDATE public.users SET manager_id = public.user_id_by_name(manager),
                        assistant_manager_id = public.user_id_by_name(assistant_manager)
 WHERE nullif(trim(manager), '') IS NOT NULL OR nullif(trim(assistant_manager), '') IS NOT NULL;

-- Keep the ids in step with whatever name the code saves. A name that matches nobody
-- (or several people) is logged in data_rule_breaks (0003) and the id stays empty.
CREATE FUNCTION public.users_sync_manager_ids() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.manager_id := public.user_id_by_name(NEW.manager);
    NEW.assistant_manager_id := public.user_id_by_name(NEW.assistant_manager);
    IF nullif(trim(NEW.manager), '') IS NOT NULL AND NEW.manager_id IS NULL THEN
        INSERT INTO public.data_rule_breaks AS b (table_name, column_name, value, example_key)
        VALUES ('users', 'manager', left(NEW.manager, 200), NEW.id::text)
        ON CONFLICT (table_name, column_name, value) DO UPDATE SET hits = b.hits + 1, last_seen = now();
    END IF;
    IF nullif(trim(NEW.assistant_manager), '') IS NOT NULL AND NEW.assistant_manager_id IS NULL THEN
        INSERT INTO public.data_rule_breaks AS b (table_name, column_name, value, example_key)
        VALUES ('users', 'assistant_manager', left(NEW.assistant_manager, 200), NEW.id::text)
        ON CONFLICT (table_name, column_name, value) DO UPDATE SET hits = b.hits + 1, last_seen = now();
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER users_sync_manager_ids BEFORE INSERT OR UPDATE OF manager, assistant_manager ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.users_sync_manager_ids();
