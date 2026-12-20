import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Entry } from '../../packages/domain/calendar.js';

type Gesture = {
  entry: Entry; source: string; pointer: number;
  startX: number; startY: number; x: number; y: number;
  active: boolean; hold: number; frame: number;
};
type DragPreview = { entry: Entry; x: number; y: number; target?: string };

export function calendarDayAt(x: number, y: number) {
  return document.elementsFromPoint(x, y).find((element): element is HTMLElement =>
    element instanceof HTMLElement && element.dataset.calendarDay !== undefined)?.dataset.calendarDay;
}

export function useEventDrag(move: (entry: Entry, source: string, target: string) => void) {
  const gesture = useRef<Gesture | null>(null);
  const suppressedClick = useRef(false);
  const [preview, setPreview] = useState<DragPreview | null>(null);

  function clearGesture() {
    if (!gesture.current) return;
    window.clearTimeout(gesture.current.hold);
    window.cancelAnimationFrame(gesture.current.frame);
    gesture.current = null;
  }
  useEffect(() => clearGesture, []);

  function update(active: Gesture) {
    const { entry, x, y } = active;
    const target = calendarDayAt(x, y);
    setPreview(previous => previous?.x === x && previous.y === y && previous.target === target
      ? previous : { entry, x, y, target });
  }

  function activate(active: Gesture) {
    active.active = true;
    suppressedClick.current = true;
    update(active);
    function scroll() {
      const { y } = active;
      const edge = 48;
      const distance = y < edge ? y - edge : Math.max(0, y - (window.innerHeight - edge));
      if (distance) {
        window.scrollBy(0, Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 3)));
        update(active);
      }
      active.frame = window.requestAnimationFrame(scroll);
    }
    active.frame = window.requestAnimationFrame(scroll);
  }

  function start(event: PointerEvent<HTMLButtonElement>, entry: Entry, source: string) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    const { clientX: x, clientY: y, pointerId: pointer } = event;
    const active: Gesture = { entry, source, pointer, startX: x, startY: y, x, y, active: false, hold: 0, frame: 0 };
    gesture.current = active;
    suppressedClick.current = false;
    event.currentTarget.setPointerCapture(pointer);
    if (event.pointerType === 'touch') active.hold = window.setTimeout(() => activate(active), 320);
  }

  function track(event: PointerEvent) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    active.x = event.clientX;
    active.y = event.clientY;
    if (active.active) update(active);
    else if (Math.hypot(active.x - active.startX, active.y - active.startY) >= 6) {
      if (event.pointerType === 'touch') {
        suppressedClick.current = true;
        clearGesture();
      } else activate(active);
    }
  }

  function finish(event: PointerEvent, drop = false) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    clearGesture();
    setPreview(null);
    if (!drop || !active.active) return;
    const destination = calendarDayAt(event.clientX, event.clientY);
    if (destination && destination !== active.source) move(active.entry, active.source, destination);
  }

  return { preview, suppressedClick, start, track, finish };
}
