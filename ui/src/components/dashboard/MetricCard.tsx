import React from 'react';

interface MetricCardProps {
  title: string;
  value: string;
  description?: string;
  accent?: 'brand' | 'emerald' | 'violet' | 'orange';
}

const ACCENT_CLASS_MAP: Record<NonNullable<MetricCardProps['accent']>, string> = {
  brand: 'from-brand-500 to-brand-600',
  emerald: 'from-emerald-500 to-emerald-600',
  violet: 'from-violet-500 to-violet-600',
  orange: 'from-orange-500 to-orange-600'
};

export const MetricCard: React.FC<MetricCardProps> = ({
  title,
  value,
  description,
  accent = 'brand'
}) => {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className={`absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r ${ACCENT_CLASS_MAP[accent]}`} />
      <div className="pt-3">
        <p className="text-sm font-medium text-slate-500">{title}</p>
        <p className="mt-3 text-2xl font-bold text-slate-900">{value}</p>
        {description ? <p className="mt-2 text-xs leading-5 text-slate-500">{description}</p> : null}
      </div>
    </div>
  );
};
