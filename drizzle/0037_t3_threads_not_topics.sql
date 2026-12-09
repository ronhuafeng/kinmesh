-- Threads people open in T3 are read from T3 and no longer copied into
-- channels. The copies go: they hold nothing a person wrote here, and the
-- threads themselves stay in T3. Anything that would be lost with them stops
-- the migration instead.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM messages m JOIN topics t ON t.id = m.topic_id
    WHERE t.t3_thread_id IS NOT NULL AND (
      m.author NOT LIKE '%"kind":"t3"%'
      OR EXISTS (SELECT 1 FROM messages f WHERE f.source_message_id = m.id)
      OR EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)
      OR EXISTS (SELECT 1 FROM message_mentions x WHERE x.message_id = m.id)
      OR EXISTS (SELECT 1 FROM inbox_results r WHERE r.message_id = m.id)
      OR EXISTS (SELECT 1 FROM agent_inbox i
        WHERE i.message_id = m.id OR i.result_message_id = m.id))
  ) OR EXISTS (
    SELECT 1 FROM topics t WHERE t.t3_thread_id IS NOT NULL AND (
      EXISTS (SELECT 1 FROM tasks k WHERE k.topic_id = t.id)
      OR EXISTS (SELECT 1 FROM agent_inbox i WHERE i.topic_id = t.id))
  ) THEN
    RAISE EXCEPTION 'a mirrored T3 topic holds work of this workspace';
  END IF;
END $$;--> statement-breakpoint
CREATE TEMPORARY TABLE mirrored_messages ON COMMIT DROP AS
  SELECT m.id FROM messages m JOIN topics t ON t.id = m.topic_id
  WHERE t.t3_thread_id IS NOT NULL;--> statement-breakpoint
CREATE TEMPORARY TABLE mirrored_topics ON COMMIT DROP AS
  SELECT id FROM topics WHERE t3_thread_id IS NOT NULL;--> statement-breakpoint
DELETE FROM message_reactions WHERE message_id IN (SELECT id FROM mirrored_messages);--> statement-breakpoint
DELETE FROM channel_pins WHERE message_id IN (SELECT id FROM mirrored_messages);--> statement-breakpoint
DELETE FROM message_edits WHERE message_id IN (SELECT id FROM mirrored_messages);--> statement-breakpoint
DELETE FROM notifications
  WHERE message_id IN (SELECT id FROM mirrored_messages)
    OR topic_id IN (SELECT id FROM mirrored_topics);--> statement-breakpoint
ALTER TABLE communication_outbox DISABLE TRIGGER communication_outbox_immutable;--> statement-breakpoint
DELETE FROM communication_outbox
  WHERE fact::jsonb ->> 'messageId' IN (SELECT id FROM mirrored_messages)
    OR fact::jsonb ->> 'topicId' IN (SELECT id FROM mirrored_topics);--> statement-breakpoint
ALTER TABLE communication_outbox ENABLE TRIGGER communication_outbox_immutable;--> statement-breakpoint
ALTER TABLE messages DISABLE TRIGGER messages_immutable;--> statement-breakpoint
DELETE FROM messages WHERE id IN (SELECT id FROM mirrored_messages);--> statement-breakpoint
ALTER TABLE messages ENABLE TRIGGER messages_immutable;--> statement-breakpoint
-- A topic never changes again, as before threads were mirrored.
DROP TRIGGER topics_unchanged ON topics;--> statement-breakpoint
DROP TRIGGER topics_immutable ON topics;--> statement-breakpoint
DELETE FROM topics WHERE id IN (SELECT id FROM mirrored_topics);--> statement-breakpoint
CREATE TRIGGER topics_immutable BEFORE UPDATE OR DELETE ON topics
  FOR EACH ROW EXECUTE FUNCTION kinmesh_refuse('immutable communication fact');--> statement-breakpoint
ALTER TABLE "topics" DROP CONSTRAINT "topic_t3_thread_whole";--> statement-breakpoint
DROP INDEX "topic_t3_thread";--> statement-breakpoint
ALTER TABLE "channel_spaces" DROP COLUMN "t3_mirrored_until";--> statement-breakpoint
ALTER TABLE "topics" DROP COLUMN "t3_environment_id";--> statement-breakpoint
ALTER TABLE "topics" DROP COLUMN "t3_thread_id";--> statement-breakpoint
ALTER TABLE "topics" DROP COLUMN "t3_after_position";
