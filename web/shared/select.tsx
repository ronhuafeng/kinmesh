import type { ComponentProps } from 'react';
import { PickIcon } from './icons.js';

/**
 * The system's picker, drawn as ours: the browser's own arrow is hidden and
 * the icon set's chevron sits at its end in the subtle ink. Props go to the
 * select itself.
 */
export function Select(props: ComponentProps<'select'>) {
  return (
    <span className="select">
      <select {...props} />
      <PickIcon />
    </span>
  );
}
