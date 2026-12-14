import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { DashboardShell } from '../components/dashboard/DashboardShell';
import { DashboardFilterBar } from '../components/dashboard/DashboardFilterBar';
import { MetricCard } from '../components/dashboard/MetricCard';
import { RankingList } from '../components/dashboard/RankingList';
import { SubjectBreakdownTable } from '../components/dashboard/SubjectBreakdownTable';
import { TrendChart } from '../components/dashboard/TrendChart';
import { dashboardApi } from '../services/dashboardApi';
import type { DashboardDepartmentDetailResponse, DashboardReportType } from '../types/dashboard';
import { formatCount, formatCurrency, formatPercent } from '../components/dashboard/formatters';

const CURRENT_YEAR = new Date().getFullYear();

const parseSearchYear = (value: string | null) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1900 ? parsed : CURRENT_YEAR;
};

const parseSearchReportType = (value: string | null): DashboardReportType => {
  return value === 'FINAL' ? 'FINAL' : 'BUDGET';
};

const DashboardDepartmentPage: React.FC = () => {
  const navigate = useNavigate();
  const { departmentId } = useParams<{ departmentId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [year, setYear] = useState<number>(parseSearchYear(searchParams.get('year')));
  const [reportType, setReportType] = useState<DashboardReportType>(parseSearchReportType(searchParams.get('report_type')));
  const [years, setYears] = useState<number[]>([]);
  const [detail, setDetail] = useState<DashboardDepartmentDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const nextParams = new URLSearchParams();
    nextParams.set('year', String(year));
    nextParams.set('report_type', reportType);
    setSearchParams(nextParams, { replace: true });
  }, [reportType, setSearchParams, year]);

  useEffect(() => {
    if (!departmentId) {
      return;
    }

    let active = true;
    const loadYears = async () => {
      try {
        const response = await dashboardApi.getYears({
          report_type: reportType,
          department_id: departmentId
        });
        if (!active) {
          return;
        }
        setYears(response.years || []);
        if (response.years.length > 0 && !response.years.includes(year)) {
          setYear(response.years[0]);
        }
      } catch (loadError) {
        if (!active) {
          return;
        }
        setError(loadError instanceof Error ? loadError.message : '加载年份失败');
      }
    };

    loadYears();
    return () => {
      active = false;
    };
  }, [departmentId, reportType, year]);

  useEffect(() => {
    if (!departmentId) {
      setError('缺少部门标识');
      setIsLoading(false);
      return;
    }

    let active = true;
    const loadDetail = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const response = await dashboardApi.getDepartment(departmentId, {
          year,
          report_type: reportType
        });
        if (!active) {
          return;
        }
        setDetail(response);
      } catch (loadError) {
        if (!active) {
          return;
        }
        setDetail(null);
        setError(loadError instanceof Error ? loadError.message : '加载部门详情失败');
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };

    loadDetail();
    return () => {
      active = false;
    };
  }, [departmentId, reportType, year]);

  const toolbar = useMemo(() => (
    <DashboardFilterBar
      years={years}
      year={year}
      reportType={reportType}
      onYearChange={setYear}
      onReportTypeChange={setReportType}
    />
  ), [reportType, year, years]);

  return (
    <DashboardShell
      title={detail?.department.name || '部门驾驶舱'}
      subtitle={detail?.department.code || '部门维度的汇总、趋势、Top 排名和缺失提醒。'}
      onBack={() => navigate('/dashboard')}
      backLabel="返回驾驶舱首页"
      toolbar={toolbar}
    >
      {isLoading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 shadow-sm">
          <div className="flex items-center justify-center gap-3 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            正在加载部门详情...
          </div>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 shadow-sm">
          {error}
        </div>
      ) : !detail ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 shadow-sm">
          未找到部门详情。
        </div>
      ) : (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <MetricCard title="覆盖单位" value={formatCount(detail.summary.expected_unit_count)} description="部门下应纳入驾驶舱统计的单位数" accent="brand" />
            <MetricCard title="已入库单位" value={formatCount(detail.summary.submitted_unit_count)} description={`缺失 ${formatCount(detail.summary.missing_unit_count)} 个`} accent="emerald" />
            <MetricCard title="完成率" value={formatPercent(detail.summary.completion_rate)} description="基于单位入库覆盖计算" accent="violet" />
            <MetricCard title="支出总计" value={formatCurrency(detail.summary.budget_expenditure_total)} description="部门汇总金额" accent="orange" />
            <MetricCard title="财政拨款支出" value={formatCurrency(detail.summary.fiscal_grant_expenditure_total)} description="首版口径以共享库视图为准" accent="brand" />
          </section>

          <section className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
            <RankingList
              title="下属单位排名"
              items={detail.units.map((item) => ({
                id: item.unit_id,
                title: item.unit_name,
                subtitle: item.unit_code,
                meta: `报告 ${item.report_count} 份`,
                value: formatCurrency(item.budget_expenditure_total)
              }))}
              onSelect={(selectedId) => navigate(`/dashboard/unit/${selectedId}?year=${year}&report_type=${reportType}`)}
            />

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-slate-900">缺失单位提醒</h2>
                <span className="text-xs text-slate-400">按名称排序</span>
              </div>
              {detail.missing_units.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-emerald-200 bg-emerald-50 px-4 py-6 text-center text-sm text-emerald-700">
                  本部门当前没有缺失单位。
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  {detail.missing_units.map((item) => (
                    <button
                      key={item.unit_id}
                      type="button"
                      onClick={() => navigate(`/dashboard/unit/${item.unit_id}?year=${year}&report_type=${reportType}`)}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
                    >
                      <div className="text-sm font-semibold text-slate-900">{item.unit_name}</div>
                      <div className="mt-1 text-xs text-slate-500">{item.unit_code || item.department_name}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          <TrendChart series={detail.trends} />

          <SubjectBreakdownTable title="类级 Top 结构" items={detail.subjects} />
        </>
      )}
    </DashboardShell>
  );
};

export default DashboardDepartmentPage;
