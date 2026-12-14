import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { DashboardShell } from '../components/dashboard/DashboardShell';
import { DashboardFilterBar } from '../components/dashboard/DashboardFilterBar';
import { MetricCard } from '../components/dashboard/MetricCard';
import { RankingList } from '../components/dashboard/RankingList';
import { TrendChart } from '../components/dashboard/TrendChart';
import { dashboardApi } from '../services/dashboardApi';
import type {
  DashboardDepartmentListResponse,
  DashboardMetricCode,
  DashboardOverviewResponse,
  DashboardReportType,
  DashboardTrendSeries,
  DashboardUnitListResponse
} from '../types/dashboard';
import { formatCount, formatCurrency, formatDateTime, formatPercent } from '../components/dashboard/formatters';

const CURRENT_YEAR = new Date().getFullYear();
const OVERVIEW_TREND_METRICS: DashboardMetricCode[] = [
  'budget_revenue_total',
  'budget_expenditure_total',
  'fiscal_grant_expenditure_total',
  'three_public_total'
];

const parseSearchYear = (value: string | null) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1900 ? parsed : CURRENT_YEAR;
};

const parseSearchReportType = (value: string | null): DashboardReportType => {
  return value === 'FINAL' ? 'FINAL' : 'BUDGET';
};

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [year, setYear] = useState<number>(parseSearchYear(searchParams.get('year')));
  const [reportType, setReportType] = useState<DashboardReportType>(parseSearchReportType(searchParams.get('report_type')));
  const [departmentId, setDepartmentId] = useState<string>(searchParams.get('department_id') || '');
  const [unitId, setUnitId] = useState<string>(searchParams.get('unit_id') || '');

  const [years, setYears] = useState<number[]>([]);
  const [overview, setOverview] = useState<DashboardOverviewResponse | null>(null);
  const [departmentOptions, setDepartmentOptions] = useState<DashboardDepartmentListResponse['items']>([]);
  const [unitOptions, setUnitOptions] = useState<DashboardUnitListResponse['items']>([]);
  const [trendSeries, setTrendSeries] = useState<DashboardTrendSeries[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const nextParams = new URLSearchParams();
    nextParams.set('year', String(year));
    nextParams.set('report_type', reportType);
    if (departmentId) {
      nextParams.set('department_id', departmentId);
    }
    if (unitId) {
      nextParams.set('unit_id', unitId);
    }
    setSearchParams(nextParams, { replace: true });
  }, [departmentId, reportType, setSearchParams, unitId, year]);

  useEffect(() => {
    let active = true;

    const loadYears = async () => {
      try {
        const response = await dashboardApi.getYears({ report_type: reportType });
        if (!active) {
          return;
        }

        const nextYears = response.years || [];
        setYears(nextYears);
        if (nextYears.length > 0 && !nextYears.includes(year)) {
          setYear(nextYears[0]);
        }
      } catch (loadError) {
        if (!active) {
          return;
        }
        setYears([]);
        setError(loadError instanceof Error ? loadError.message : '加载年份失败');
      }
    };

    loadYears();
    return () => {
      active = false;
    };
  }, [reportType, year]);

  useEffect(() => {
    let active = true;

    const loadOptionsAndOverview = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const [overviewPayload, departmentsPayload, unitsPayload, trendsPayload] = await Promise.all([
          dashboardApi.getOverview({
            year,
            report_type: reportType,
            department_id: departmentId || undefined,
            unit_id: unitId || undefined
          }),
          dashboardApi.getDepartments({
            year,
            report_type: reportType,
            page: 1,
            page_size: 100,
            sort_by: 'name',
            sort_direction: 'asc'
          }),
          dashboardApi.getUnits({
            year,
            report_type: reportType,
            department_id: departmentId || undefined,
            page: 1,
            page_size: 100,
            sort_by: 'name',
            sort_direction: 'asc'
          }),
          Promise.all(
            OVERVIEW_TREND_METRICS.map((metricCode) => (
              dashboardApi.getTrends({
                metric_code: metricCode,
                report_type: reportType,
                year_from: Math.max(1900, year - 4),
                year_to: year,
                department_id: departmentId || undefined,
                unit_id: unitId || undefined
              })
            ))
          )
        ]);

        if (!active) {
          return;
        }

        setOverview(overviewPayload);
        setDepartmentOptions(departmentsPayload.items || []);
        setUnitOptions(unitsPayload.items || []);
        setTrendSeries(trendsPayload);

        if (departmentId && !(departmentsPayload.items || []).some((item) => item.department_id === departmentId)) {
          setDepartmentId('');
          setUnitId('');
        } else if (unitId && !(unitsPayload.items || []).some((item) => item.unit_id === unitId)) {
          setUnitId('');
        }
      } catch (loadError) {
        if (!active) {
          return;
        }
        setError(loadError instanceof Error ? loadError.message : '加载驾驶舱失败');
        setOverview(null);
        setTrendSeries([]);
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };

    loadOptionsAndOverview();
    return () => {
      active = false;
    };
  }, [departmentId, reportType, unitId, year]);

  const departmentFilterOptions = useMemo(
    () => departmentOptions.map((item) => ({
      value: item.department_id,
      label: `${item.department_name}${item.department_code ? `（${item.department_code}）` : ''}`
    })),
    [departmentOptions]
  );

  const unitFilterOptions = useMemo(
    () => unitOptions.map((item) => ({
      value: item.unit_id,
      label: `${item.unit_name}${item.unit_code ? `（${item.unit_code}）` : ''}`
    })),
    [unitOptions]
  );

  return (
    <DashboardShell
      title="领导驾驶舱"
      subtitle="围绕共享库数据的预算 / 决算概览、排行、趋势与缺失提醒。"
      onBack={() => navigate('/workbench')}
      toolbar={(
        <DashboardFilterBar
          years={years}
          year={year}
          reportType={reportType}
          onYearChange={setYear}
          onReportTypeChange={(value) => {
            setReportType(value);
            setUnitId('');
          }}
          departments={departmentFilterOptions}
          selectedDepartmentId={departmentId}
          onDepartmentChange={(value) => {
            setDepartmentId(value);
            setUnitId('');
          }}
          units={unitFilterOptions}
          selectedUnitId={unitId}
          onUnitChange={setUnitId}
        />
      )}
    >
      {isLoading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 shadow-sm">
          <div className="flex items-center justify-center gap-3 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            正在加载驾驶舱...
          </div>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 shadow-sm">
          {error}
        </div>
      ) : (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <MetricCard
              title="已覆盖部门"
              value={formatCount(overview?.summary.department_count)}
              description={`最近更新时间：${formatDateTime(overview?.summary.latest_updated_at)}`}
              accent="brand"
            />
            <MetricCard
              title="已入库单位"
              value={formatCount(overview?.summary.submitted_unit_count)}
              description={`应覆盖单位 ${formatCount(overview?.summary.expected_unit_count)} 个`}
              accent="emerald"
            />
            <MetricCard
              title="覆盖率"
              value={formatPercent(overview?.summary.completion_rate)}
              description={`缺失单位 ${formatCount(overview?.summary.missing_unit_count)} 个`}
              accent="violet"
            />
            <MetricCard
              title="预算 / 决算总额"
              value={formatCurrency(overview?.summary.budget_expenditure_total)}
              description="来自共享库聚合视图"
              accent="orange"
            />
            <MetricCard
              title="三公经费"
              value={formatCurrency(overview?.summary.three_public_total)}
              description="首版统一折算为元"
              accent="brand"
            />
          </section>

          <section className="grid gap-4 xl:grid-cols-2">
            <RankingList
              title="部门排名"
              items={(overview?.rankings.departments || []).map((item) => ({
                id: item.department_id,
                title: item.department_name,
                subtitle: item.department_code,
                meta: `覆盖单位 ${item.unit_count} 个`,
                value: formatCurrency(item.budget_expenditure_total)
              }))}
              onSelect={(selectedId) => navigate(`/dashboard/department/${selectedId}?year=${year}&report_type=${reportType}`)}
            />

            <RankingList
              title="单位排名"
              items={(overview?.rankings.units || []).map((item) => ({
                id: item.unit_id,
                title: item.unit_name,
                subtitle: item.department_name,
                meta: item.unit_code,
                value: formatCurrency(item.budget_expenditure_total)
              }))}
              onSelect={(selectedId) => navigate(`/dashboard/unit/${selectedId}?year=${year}&report_type=${reportType}`)}
            />
          </section>

          <TrendChart series={trendSeries} />

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">缺失单位提醒</h2>
              <span className="text-xs text-slate-400">按部门 / 单位名称排序</span>
            </div>
            {(overview?.missing_units || []).length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-emerald-200 bg-emerald-50 px-4 py-6 text-center text-sm text-emerald-700">
                当前筛选范围内没有缺失单位。
              </div>
            ) : (
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {(overview?.missing_units || []).map((item) => (
                  <button
                    key={item.unit_id}
                    type="button"
                    onClick={() => navigate(`/dashboard/unit/${item.unit_id}?year=${year}&report_type=${reportType}`)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
                  >
                    <div className="text-sm font-semibold text-slate-900">{item.unit_name}</div>
                    <div className="mt-1 text-xs text-slate-500">
                      {item.department_name}
                      {item.unit_code ? ` · ${item.unit_code}` : ''}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </DashboardShell>
  );
};

export default DashboardPage;
