import React from 'react';
import type { DashboardReportType } from '../../types/dashboard';

interface FilterOption {
  value: string;
  label: string;
}

interface DashboardFilterBarProps {
  years: number[];
  year: number;
  reportType: DashboardReportType;
  onYearChange: (value: number) => void;
  onReportTypeChange: (value: DashboardReportType) => void;
  departments?: FilterOption[];
  selectedDepartmentId?: string;
  onDepartmentChange?: (value: string) => void;
  units?: FilterOption[];
  selectedUnitId?: string;
  onUnitChange?: (value: string) => void;
}

export const DashboardFilterBar: React.FC<DashboardFilterBarProps> = ({
  years,
  year,
  reportType,
  onYearChange,
  onReportTypeChange,
  departments = [],
  selectedDepartmentId = '',
  onDepartmentChange,
  units = [],
  selectedUnitId = '',
  onUnitChange
}) => {
  const resolvedYears = years.length > 0 ? years : [year];

  return (
    <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:grid-cols-2 xl:grid-cols-4">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">年份</span>
        <select
          className="input-field py-2.5"
          value={year}
          onChange={(event) => onYearChange(Number(event.target.value))}
        >
          {resolvedYears.map((value) => (
            <option key={value} value={value}>{value} 年</option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">报告类型</span>
        <select
          className="input-field py-2.5"
          value={reportType}
          onChange={(event) => onReportTypeChange(event.target.value as DashboardReportType)}
        >
          <option value="BUDGET">预算</option>
          <option value="FINAL">决算</option>
        </select>
      </label>

      {onDepartmentChange ? (
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">部门</span>
          <select
            className="input-field py-2.5"
            value={selectedDepartmentId}
            onChange={(event) => onDepartmentChange(event.target.value)}
          >
            <option value="">全部部门</option>
            {departments.map((department) => (
              <option key={department.value} value={department.value}>{department.label}</option>
            ))}
          </select>
        </label>
      ) : <div className="hidden xl:block" />}

      {onUnitChange ? (
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">单位</span>
          <select
            className="input-field py-2.5"
            value={selectedUnitId}
            onChange={(event) => onUnitChange(event.target.value)}
          >
            <option value="">全部单位</option>
            {units.map((unit) => (
              <option key={unit.value} value={unit.value}>{unit.label}</option>
            ))}
          </select>
        </label>
      ) : <div className="hidden xl:block" />}
    </div>
  );
};
