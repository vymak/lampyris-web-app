/*
 * Renders the chat model's light Markdown (chatMarkdown.ts) as React text: no HTML from the model ever reaches the
 * DOM. The lines keep their breaks through white-space: pre-wrap on the bubble.
 */
import { Fragment, useMemo, type ReactNode } from 'react';
import { chatMarkdown } from './chatMarkdown';

export function ChatMarkdown({ text }: { text: string }) {
  const lines = useMemo(() => chatMarkdown(text), [text]);
  return (
    <>
      {lines.map((spans, i) => (
        <Fragment key={i}>
          {i > 0 ? '\n' : null}
          {spans.map((s, j) => {
            let node: ReactNode = s.text;
            if (s.italic) node = <em>{node}</em>;
            if (s.bold) node = <strong>{node}</strong>;
            return <Fragment key={j}>{node}</Fragment>;
          })}
        </Fragment>
      ))}
    </>
  );
}
