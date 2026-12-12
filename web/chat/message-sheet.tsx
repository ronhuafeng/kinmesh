import { useEffect, useState } from 'react';
import { REACTIONS } from '../../src/domain/communication.js';
import { request } from '../shared/api.js';
import { Sheet, type SheetAction } from '../shared/sheet.js';
import { react, type Emoji } from './reactions.js';

/**
 * A message's sheet, on a phone: a row of reactions, yours pressed, then
 * what can be done with it. 撤回 asks once more, in a sheet of its own.
 */
export function MessageSheet({
  open,
  path,
  link,
  text,
  mine,
  pinned,
  own,
  canWithdraw,
  permitted,
  onClose,
  onReply,
  onPin,
  onMakeTask,
  onEdit,
  onWithdrawn,
  onDone,
}: {
  open: boolean;
  /** The message's address, `…/messages/<id>`. */
  path: string;
  /** Its address in the workspace, to copy. */
  link: string;
  /** What it says, to copy; empty when it is only files. */
  text: string;
  /** Your reactions to it. */
  mine: Emoji[];
  pinned: boolean;
  /** Written by you, so yours to edit. */
  own: boolean;
  canWithdraw: boolean;
  permitted: boolean;
  onClose: () => void;
  onReply: () => void;
  onPin: () => void;
  onMakeTask: () => void;
  onEdit: () => void;
  onWithdrawn: (message: unknown) => void;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState<'' | 'text' | 'link'>('');
  const [asking, setAsking] = useState(false);
  // What was copied is said for a moment in its row, then the sheet goes.
  useEffect(() => {
    if (copied === '') return;
    const gone = setTimeout(() => {
      setCopied('');
      onClose();
    }, 600);
    return () => {
      clearTimeout(gone);
    };
  }, [copied, onClose]);
  const copy = (what: 'text' | 'link') => {
    navigator.clipboard.writeText(what === 'text' ? text : link).then(
      () => {
        setCopied(what);
      },
      () => {
        onClose();
      },
    );
  };
  const actions: SheetAction[] = [
    { label: '回复', onSelect: onReply },
    ...(text
      ? [
          {
            label: copied === 'text' ? '已复制' : '复制',
            stays: true,
            onSelect: () => {
              copy('text');
            },
          },
        ]
      : []),
    {
      label: copied === 'link' ? '已复制' : '复制链接',
      stays: true,
      onSelect: () => {
        copy('link');
      },
    },
    {
      label: pinned ? '取消置顶' : '置顶',
      disabled: !permitted,
      onSelect: onPin,
    },
    { label: '转为任务', onSelect: onMakeTask },
    ...(own ? [{ label: '编辑', disabled: !permitted, onSelect: onEdit }] : []),
    ...(canWithdraw
      ? [
          {
            label: '撤回',
            danger: true,
            disabled: !permitted,
            stays: true,
            onSelect: () => {
              setAsking(true);
            },
          },
        ]
      : []),
  ];
  return (
    <>
      <Sheet
        open={open && !asking}
        label="消息"
        head={REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className="sheet-reaction"
            aria-pressed={mine.includes(emoji)}
            disabled={!permitted}
            onClick={() => {
              react(path, emoji, !mine.includes(emoji), onDone);
              onClose();
            }}
          >
            {emoji}
          </button>
        ))}
        actions={actions}
        onClose={() => {
          if (!asking) onClose();
        }}
      />
      <Sheet
        open={open && asking}
        label="撤回消息"
        note="撤回后，大家都看不到这条消息。"
        actions={[
          {
            label: '撤回',
            danger: true,
            onSelect: () => {
              void request(path + '/withdraw', {
                operationKey: crypto.randomUUID(),
              }).then(onWithdrawn, () => undefined);
            },
          },
        ]}
        onClose={() => {
          setAsking(false);
          onClose();
        }}
      />
    </>
  );
}
