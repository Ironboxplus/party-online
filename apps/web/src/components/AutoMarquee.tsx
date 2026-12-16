// 单行溢出自动往返跑马灯：未超出容器宽度时保持完全静止，超出后边缘柔和渐隐并缓慢来回滚动完整显示全文。
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../lib/utils';

export interface AutoMarqueeProps {
  readonly children: ReactNode;
  readonly as?: 'span' | 'div' | 'h1' | 'h2' | 'b';
  readonly className?: string;
  readonly title?: string;
  readonly style?: CSSProperties;
}

export function AutoMarquee({ children, as = 'span', className, title, style }: AutoMarqueeProps) {
  const boxRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLSpanElement | null>(null);
  const [overflow, setOverflow] = useState(0);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const track = trackRef.current;
    if (!box || !track) return;

    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      const delta = Math.ceil(track.scrollWidth - box.clientWidth);
      const next = delta > 2 ? delta : 0;
      setOverflow((prev) => (prev === next ? prev : next));
    };

    measure();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(box);
      ro.observe(track);
    }
    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(measure);
    }
    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [children]);

  const trackStyle: CSSProperties | undefined =
    overflow > 0
      ? ({
          '--marquee-shift': `${-(overflow + 6)}px`,
          '--marquee-dur': `${Math.max(4.4, Math.min(18, 2.2 + (overflow / 28) * 2)).toFixed(2)}s`,
        } as CSSProperties)
      : undefined;

  const boxClass = cn('marquee-box', overflow > 0 && 'marquee-box--active', className);
  const inner = (
    <span ref={trackRef} className={cn('marquee-track', overflow > 0 && 'marquee-track--run')} style={trackStyle}>
      {children}
    </span>
  );

  if (as === 'div') {
    return (
      <div ref={(el) => { boxRef.current = el; }} className={boxClass} title={title} style={style}>
        {inner}
      </div>
    );
  }
  if (as === 'h1') {
    return (
      <h1 ref={(el) => { boxRef.current = el; }} className={boxClass} title={title} style={style}>
        {inner}
      </h1>
    );
  }
  if (as === 'h2') {
    return (
      <h2 ref={(el) => { boxRef.current = el; }} className={boxClass} title={title} style={style}>
        {inner}
      </h2>
    );
  }
  if (as === 'b') {
    return (
      <b ref={(el) => { boxRef.current = el; }} className={boxClass} title={title} style={style}>
        {inner}
      </b>
    );
  }
  return (
    <span ref={(el) => { boxRef.current = el; }} className={boxClass} title={title} style={style}>
      {inner}
    </span>
  );
}
