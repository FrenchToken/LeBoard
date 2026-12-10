import { Fragment } from 'react';
import { usePrivateDisplay } from '../lib/privacy';
import { noteParts } from '../lib/linkify';

/**
 * #526: a plan's NOW note, with each http(s) address as a link shown as its host name (new tab, `noopener noreferrer`). The words
 * around it stay as written. A note the private-words display would mask stays plain text: nothing private becomes a link.
 */
export function NoteText({ text }: { text: string }) {
  const shown = usePrivateDisplay(text);
  if (shown !== text) return <>{text}</>;
  return (
    <>
      {noteParts(text).map((part, index) => 'url' in part
        ? <a key={index} href={part.url} className="note-link" target="_blank" rel="noopener noreferrer" title={part.url}>{part.host}</a>
        : <Fragment key={index}>{part.text}</Fragment>)}
    </>
  );
}
