import { isObserver } from './uiTelemetry';

/*
 * #398 (third Sol pass): in observer mode a control that would write shows that it cannot, instead of looking enabled
 * and failing on click. Spread `observerLock(label)` on the control and wrap its handler in `unlessObserver`. The look
 * is shared CSS (`[data-observer-locked]`, simple.css); the server refuses the write either way.
 */
export function observerLock(label: string): { 'aria-disabled'?: true; 'data-observer-locked'?: ''; title?: string } {
  return isObserver() ? { 'aria-disabled': true, 'data-observer-locked': '', title: label } : {};
}

export function unlessObserver<A extends unknown[]>(run: (...args: A) => void): (...args: A) => void {
  return (...args: A) => { if (!isObserver()) run(...args); };
}
