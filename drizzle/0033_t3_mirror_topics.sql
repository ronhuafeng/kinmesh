-- A topic never changes, except one mirroring a thread in T3: it takes the
-- thread's title and where its next read starts. It is never deleted.
DROP TRIGGER topics_immutable ON topics;--> statement-breakpoint
CREATE TRIGGER topics_immutable BEFORE DELETE ON topics
  FOR EACH ROW EXECUTE FUNCTION kinmesh_refuse('immutable communication fact');--> statement-breakpoint
CREATE TRIGGER topics_unchanged BEFORE UPDATE ON topics
  FOR EACH ROW WHEN (OLD.t3_thread_id IS NULL
    OR NEW.id IS DISTINCT FROM OLD.id OR NEW.channel_id IS DISTINCT FROM OLD.channel_id
    OR NEW.position IS DISTINCT FROM OLD.position OR NEW.author IS DISTINCT FROM OLD.author
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.t3_environment_id IS DISTINCT FROM OLD.t3_environment_id
    OR NEW.t3_thread_id IS DISTINCT FROM OLD.t3_thread_id)
  EXECUTE FUNCTION kinmesh_refuse('immutable communication fact');
