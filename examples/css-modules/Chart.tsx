import { useId, useState } from 'react';
import styles from './Chart.module.css';

const W = 640, H = 220, PAD = 28;

/** A line chart in SVG: an area with a gradient, a dashed goal, and a point to hover for each value. */
export function Chart({ values, goal, labels }: { values: number[]; goal: number; labels: string[] }) {
  const id = useId();
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(...values, goal) * 1.15;
  const x = (i: number) => PAD + (i * (W - PAD * 2)) / (values.length - 1);
  const y = (v: number) => H - PAD - (v / top) * (H - PAD * 2);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  return (
    <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Visits by day" onMouseLeave={() => setAt(null)}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity=".35" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 0.25, 0.5, 0.75, 1].map(k => <line key={k} className={styles.grid} x1={PAD} x2={W - PAD} y1={PAD + k * (H - PAD * 2)} y2={PAD + k * (H - PAD * 2)} />)}
      <path d={`${line} L${x(values.length - 1)} ${H - PAD} L${PAD} ${H - PAD} Z`} fill={`url(#${id})`} />
      <path d={line} className={styles.line} />
      <line className={styles.goal} x1={PAD} x2={W - PAD} y1={y(goal)} y2={y(goal)} />
      {values.map((v, i) => (
        <g key={i} onMouseEnter={() => setAt(i)} data-testid={`point-${i}`}>
          <rect x={x(i) - 20} y={0} width={40} height={H} fill="transparent" />
          <circle className={styles.point} cx={x(i)} cy={y(v)} r={at === i ? 6 : 3.5} />
          <text className={styles.label} x={x(i)} y={H - 8} textAnchor="middle">{labels[i]}</text>
        </g>
      ))}
      {at !== null && (
        <g transform={`translate(${x(at)} ${y(values[at]) - 16})`} pointerEvents="none">
          <rect className={styles.tip} x={-26} y={-20} width={52} height={22} rx={6} />
          <text className={styles.tipText} textAnchor="middle" y={-5}>{values[at]}</text>
        </g>
      )}
    </svg>
  );
}
