import { ChannelTopics } from '../chat/topics.js';
import { useNavigation, useScreen } from './contexts.js';

/**
 * The open conversation's topics, under its row in the sidebar: a
 * channel's under the channel, your own conversation's under the person.
 */
export function OpenTopics() {
  const { selection, setSelection, setView, setCursors, next, leavePage } =
    useNavigation();
  const { data, channelPath, tabValue } = useScreen();
  if (!channelPath) return null;
  return (
    <ChannelTopics
      data={data}
      channelPath={channelPath}
      topic={selection.topic}
      current={tabValue === 'chat' || tabValue === 'board'}
      onTopic={(topic) => {
        leavePage();
        setView('chat');
        setSelection((old) => ({ ...old, topic }));
        setCursors({});
      }}
      next={next}
    />
  );
}
