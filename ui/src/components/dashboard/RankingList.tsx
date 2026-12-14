import React from 'react';

interface RankingItem {
  id: string;
  title: string;
  subtitle?: string | null;
  value: string;
  meta?: string | null;
}

interface RankingListProps {
  title: string;
  items: RankingItem[];
  emptyText?: string;
  onSelect?: (id: string) => void;
}

export const RankingList: React.FC<RankingListProps> = ({
  title,
  items,
  emptyText = '暂无数据',
  onSelect
}) => {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        <span className="text-xs text-slate-400">Top {items.length}</span>
      </div>
      <div className="mt-4 space-y-3">
        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
            {emptyText}
          </div>
        ) : items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect?.(item.id)}
            className="flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-sm font-bold text-slate-700">
              {index + 1}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-slate-900">{item.title}</div>
              {item.subtitle ? <div className="truncate text-xs text-slate-500">{item.subtitle}</div> : null}
              {item.meta ? <div className="mt-1 text-xs text-slate-400">{item.meta}</div> : null}
            </div>
            <div className="text-right text-sm font-semibold text-slate-800">{item.value}</div>
          </button>
        ))}
      </div>
    </div>
  );
};
