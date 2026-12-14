import React from 'react';
import type { DashboardSubjectItem } from '../../types/dashboard';
import { formatCurrency, formatPercent } from './formatters';

interface SubjectBreakdownTableProps {
  title: string;
  items: DashboardSubjectItem[];
  emptyText?: string;
}

export const SubjectBreakdownTable: React.FC<SubjectBreakdownTableProps> = ({
  title,
  items,
  emptyText = '暂无结构化明细'
}) => {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
      {items.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
          {emptyText}
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="py-2 pr-4 font-medium">编码</th>
                <th className="py-2 pr-4 font-medium">名称</th>
                <th className="py-2 pr-4 font-medium">金额</th>
                <th className="py-2 font-medium">占比</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.code} className="align-top">
                  <td className="py-3 pr-4 font-mono text-xs text-slate-500">{item.code}</td>
                  <td className="py-3 pr-4 text-slate-900">{item.name || item.item_name || item.type_name || item.class_name || '--'}</td>
                  <td className="py-3 pr-4 text-slate-700">{formatCurrency(item.amount_total_yuan)}</td>
                  <td className="py-3 text-slate-700">{formatPercent(item.share_ratio)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
