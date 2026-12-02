-- Run by PostgreSQL container init or migrator
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clientsphere_app') THEN
    CREATE ROLE clientsphere_app WITH LOGIN PASSWORD 'change_me_app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END $$;
