import { useEffect, useRef } from 'react';

const hills = [[.05, .79], [.32, .40], [.64, .70], [.94, .25]] as const;

function trailHeight(x: number) {
  const segment = x < hills[1][0] ? 0 : x < hills[2][0] ? 1 : 2;
  const [left, lower] = hills[segment];
  const [right, upper] = hills[segment + 1];
  const blend = (1 - Math.cos(Math.PI * (x - left) / (right - left))) / 2;
  return lower + (upper - lower) * blend;
}

function trail(width: number, height: number) {
  let distance = 0;
  let previous = { x: hills[0][0] * width, y: hills[0][1] * height };
  return Array.from({ length: 151 }, (_, index) => {
    const x = hills[0][0] + (hills[3][0] - hills[0][0]) * index / 150;
    const point = { x: x * width, y: trailHeight(x) * height };
    distance += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
    return { ...point, distance };
  });
}

function buildings(ctx: CanvasRenderingContext2D, width: number, height: number, scale: number) {
  function landmark(x: number, draw: () => void) {
    ctx.save();
    ctx.translate(x * width, trailHeight(x) * height - 3 * scale);
    ctx.scale(scale, scale);
    draw();
    ctx.restore();
  }

  landmark(.25, () => {
    ctx.fillStyle = '#fffefa';
    ctx.fillRect(-14, -25, 28, 25);
    ctx.fillStyle = '#f0d998';
    ctx.fillRect(-15, -25, 30, 4);
    ctx.fillStyle = '#f2a388';
    ctx.beginPath();
    ctx.moveTo(-17, -27);
    ctx.lineTo(0, -40);
    ctx.lineTo(17, -27);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#7b8cc1';
    ctx.fillRect(-4, -14, 8, 14);
  });
  landmark(.51, () => {
    for (const [x, size] of [[-8, 11], [9, 9]]) {
      ctx.fillStyle = '#587970';
      ctx.fillRect(x - 1.5, -24, 3, 24);
      ctx.fillStyle = size === 11 ? '#81b38d' : '#6fa480';
      ctx.beginPath();
      ctx.arc(x, -25, size, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  landmark(.76, () => {
    ctx.fillStyle = '#fffefa';
    ctx.fillRect(-5, -42, 10, 42);
    ctx.fillStyle = '#dca8b1';
    ctx.fillRect(-5, -15, 10, 5);
    ctx.fillRect(-5, -29, 10, 5);
    ctx.fillStyle = '#efdca8';
    ctx.fillRect(-5, -46, 10, 7);
    ctx.fillStyle = '#9badd3';
    ctx.beginPath();
    ctx.moveTo(-7, -47);
    ctx.lineTo(0, -56);
    ctx.lineTo(7, -47);
    ctx.closePath();
    ctx.fill();
  });
}

function walker(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  ctx.save();
  ctx.translate(x, y - 3);
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#2c4951';
  ctx.lineWidth = 2.8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-6, -1);
  ctx.lineTo(0, -12);
  ctx.lineTo(5, 0);
  ctx.stroke();
  ctx.fillStyle = '#38a788';
  ctx.beginPath();
  ctx.roundRect(-5, -25, 10, 15, 4);
  ctx.fill();
  ctx.fillStyle = '#f8c7a6';
  ctx.beginPath();
  ctx.arc(0, -31, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#667abd';
  ctx.beginPath();
  ctx.arc(0, -32, 5.4, Math.PI, 0);
  ctx.fill();
  ctx.restore();
}

export function StepTrail({ progress }: { progress: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx) return;
    function draw() {
      if (!node || !ctx) return;
      const { width, height } = node.getBoundingClientRect();
      if (!width || !height) return;
      const pixels = window.devicePixelRatio || 1;
      node.width = Math.round(width * pixels);
      node.height = Math.round(height * pixels);
      ctx.scale(pixels, pixels);
      const scale = Math.max(.69, Math.min(1.3, width / 650));
      const points = trail(width, height);
      const start = points[0];
      const end = points[points.length - 1];
      const distance = end.distance * progress;
      const next = points.findIndex(point => point.distance > distance);
      const reached = next === -1 ? points : points.slice(0, next);
      const before = reached[reached.length - 1];
      const after = points[next];
      const fraction = after ? (distance - before.distance) / (after.distance - before.distance) : 0;
      const position = after ? {
        x: before.x + (after.x - before.x) * fraction,
        y: before.y + (after.y - before.y) * fraction,
      } : before;

      ctx.fillStyle = '#d1e8d9';
      ctx.beginPath();
      ctx.moveTo(0, start.y);
      for (const point of points) ctx.lineTo(point.x, point.y);
      ctx.lineTo(width, end.y);
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.fill();
      buildings(ctx, width, height, scale);

      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      for (const point of points) ctx.lineTo(point.x, point.y);
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#fffefa';
      ctx.lineWidth = 13 * scale;
      ctx.stroke();
      ctx.strokeStyle = '#c9d6d3';
      ctx.lineWidth = 1.7 * scale;
      ctx.setLineDash([6 * scale, 7 * scale]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (progress > 0) {
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        for (const point of reached) ctx.lineTo(point.x, point.y);
        ctx.lineTo(position.x, position.y);
        ctx.strokeStyle = '#2c9b82';
        ctx.lineWidth = 5 * scale;
        ctx.stroke();
      }

      ctx.strokeStyle = '#688981';
      ctx.lineWidth = 1.7 * scale;
      ctx.beginPath();
      ctx.moveTo(end.x, end.y - 5);
      ctx.lineTo(end.x, end.y - 36 * scale);
      ctx.stroke();
      ctx.fillStyle = '#efd48e';
      ctx.beginPath();
      ctx.moveTo(end.x, end.y - 36 * scale);
      ctx.lineTo(end.x - 15 * scale, end.y - 30 * scale);
      ctx.lineTo(end.x, end.y - 25 * scale);
      ctx.fill();
      walker(ctx, position.x, position.y, scale);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return () => observer.disconnect();
  }, [progress]);

  return <canvas className="steps-trail" ref={canvas} aria-hidden="true" />;
}
