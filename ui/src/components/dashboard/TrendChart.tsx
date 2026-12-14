import React, { useMemo } from 'react';
import type { DashboardTrendSeries } from '../../types/dashboard';
import { formatCurrency, pickMetricColor } from './formatters';

interface TrendChartProps {
  series: DashboardTrendSeries[];
  emptyText?: string;
}

const WIDTH = 640;
const HEIGHT = 220;
const PADDING = 28;

export const TrendChart: React.FC<TrendChartProps> = ({ series, emptyText = '暂无趋势数据' }) => {
  const visibleSeries = useMemo(
    () => series.filter((item) => Array.isArray(item.points) && item.points.length > 0),
    [series]
  );

  const years = useMemo(() => {
    const allYears = new Set<number>();
    visibleSeries.forEach((item) => item.points.forEach((point) => allYears.add(point.year)));
    return Array.from(allYears).sort((left, right) => left - right);
  }, [visibleSeries]);

  const maxValue = useMemo(() => {
    let currentMax = 0;
    visibleSeries.forEach((item) => {
      item.points.forEach((point) => {
        const numeric = Number(point.metric_value || 0);
        if (numeric > currentMax) {
          currentMax = numeric;
        }
      });
    });
    return currentMax;
  }, [visibleSeries]);

  if (visibleSeries.length === 0 || years.length === 0 || maxValue <= 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
        {emptyText}
      </div>
    );
  }

  const chartWidth = WIDTH - PADDING * 2;
  const chartHeight = HEIGHT - PADDING * 2;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-4">
        {visibleSeries.map((item, index) => (
          <div key={item.metric_code} className="flex items-center gap-2 text-sm text-slate-600">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: pickMetricColor(index) }}
            />
            <span>{item.metric_name}</span>
          </div>
        ))}
      </div>

      <div className="mt-5 overflow-x-auto">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="min-w-[640px] w-full">
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = PADDING + chartHeight * ratio;
            const value = maxValue * (1 - ratio);
            return (
              <g key={ratio}>
                <line x1={PADDING} x2={WIDTH - PADDING} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="4 4" />
                <text x={4} y={y + 4} fontSize="11" fill="#64748b">
                  {formatCurrency(value)}
                </text>
              </g>
            );
          })}

          {visibleSeries.map((item, seriesIndex) => {
            const color = pickMetricColor(seriesIndex);
            const points = years.map((year, index) => {
              const found = item.points.find((point) => point.year === year);
              const value = Number(found?.metric_value || 0);
              const x = PADDING + (chartWidth * index) / Math.max(years.length - 1, 1);
              const y = PADDING + chartHeight - (value / maxValue) * chartHeight;
              return { x, y, value, year };
            });

            return (
              <g key={item.metric_code}>
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth="3"
                  points={points.map((point) => `${point.x},${point.y}`).join(' ')}
                />
                {points.map((point) => (
                  <g key={`${item.metric_code}-${point.year}`}>
                    <circle cx={point.x} cy={point.y} r="4" fill={color} />
                  </g>
                ))}
              </g>
            );
          })}

          {years.map((year, index) => {
            const x = PADDING + (chartWidth * index) / Math.max(years.length - 1, 1);
            return (
              <text key={year} x={x} y={HEIGHT - 6} fontSize="11" textAnchor="middle" fill="#64748b">
                {year}
              </text>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
