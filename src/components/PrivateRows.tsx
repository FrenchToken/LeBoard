import { Children, Fragment, isValidElement, useEffect, type ReactNode } from 'react';
import { LockKeyhole } from 'lucide-react';
import { useI18n } from '../i18n';
import { PrivateGuard, usePrivacy } from '../lib/privacy';
import { privateRow } from '../lib/todayPage';

/** No private field, link or identifier enters a collapsed group's DOM. */
export function PrivateGroup({ count, as: Tag = 'div' }: { count: number; as?: 'div' | 'li' | 'span' }) {
  const privacy = usePrivacy();
  const { t } = useI18n();
  useEffect(() => { if (count) privacy.found(); }, [count, privacy.found]);
  if (!count) return null;
  const label = <><LockKeyhole aria-hidden="true" size={13} />{t.privacy.group(count)}</>;
  return <Tag className="private-group">{privacy.observer || Tag === 'span' ? label : <button type="button" onClick={privacy.toggle} aria-label={t.privacy.reveal}>{label}</button>}</Tag>;
}

/** Consecutive private rows collapse in place. Kanban lanes collect them at the end. */
export function PrivateRows<T>({ items, fields, children, atEnd = false, as, masked, limit = Infinity, beforeEnd }: {
  items: readonly T[]; fields: (item: T) => unknown[]; children: (item: T, index: number) => ReactNode;
  beforeEnd?: ReactNode; limit?: number; atEnd?: boolean; as?: 'div' | 'li' | 'span'; masked?: (item: T) => boolean;
}) {
  const privacy = usePrivacy();
  let hidden = 0, shown = 0;
  const output: ReactNode[] = [];
  items.forEach((item, index) => {
    if (masked?.(item) || (!privacy.reveal && privateRow(fields(item)))) { hidden++; return; }
    if (shown >= limit) return;
    const child = children(item, index);
    // A renderer may wrap its guard in a list item or fragment. Count that row before emitting its wrapper.
    const wrapped=maskedChildCount(child,privacy.reveal);
    if(wrapped){hidden+=wrapped;return;}
    if(child===null||child===undefined||child===false)return;
    if (hidden && !atEnd) { output.push(<PrivateGroup key={`private-${index}`} count={hidden} as={as} />); hidden = 0; }
    shown++;
    output.push(<Fragment key={isValidElement(child) && child.key !== null ? child.key : `row-${index}`}>{child}</Fragment>);
  });
  if (beforeEnd) output.push(<Fragment key="before-private-end">{beforeEnd}</Fragment>);
  if (hidden) output.push(<PrivateGroup key="private-end" count={hidden} as={as} />);
  return <>{output}</>;
}

/** Only transparent HTML/fragment wrappers qualify. Visible text and opaque components remain list boundaries. */
function maskedChildCount(node:ReactNode,reveal:boolean):number{
  if(!isValidElement(node))return 0;
  const props=node.props as {fields?:unknown[];count?:number;children?:ReactNode};
  if(node.type===PrivateGroup)return props.count??0;
  if(node.type===PrivateGuard)return !reveal&&privateRow(props.fields??[])?1:0;
  if(node.type!==Fragment&&typeof node.type!=='string')return 0;
  const children=Children.toArray(props.children);
  const counts=children.map(child=>maskedChildCount(child,reveal));
  return counts.length&&counts.every(Boolean)?counts.reduce((a,b)=>a+b,0):0;
}
