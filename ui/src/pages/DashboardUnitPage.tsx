import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { DashboardShell } from '../components/dashboard/DashboardShell';
import { DashboardFilterBar } from '../components/dashboard/DashboardFilterBar';
import { MetricCard } from '../components/dashboard/MetricCard';
import { SubjectBreakdownTable } from '../components/dashboard/SubjectBreakdownTable';
import { TrendChart } from '../components/dashboard/TrendChart';
import { dashboardApi } from '../services/dashboardApi';
import type { DashboardReportType, DashboardUnitDetailResponse } from '../types/dashboard';
import { formatCount, formatCurrency } from '../components/dashboard/formatters';

const CURRENT_YEAR = new Date().getFullYear();

const parseSearchYear = (value: string | null) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1900 ? parsed : CURRENT_YEAR;
};

const parseSearchReportType = (value: string | null): DashboardReportType => {
  return value === 'FINAL' ? 'FINAL' : 'BUDGET';
};

const DashboardUnitPage: React.FC = () => {
  const navigate = useNavigate();
  const { unitId } = useParams<{ unitId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [year, setYear] = useState<number>(parseSearchYear(searchParams.get('year')));
  const [reportType, setReportType] = useState<DashboardReportType>(parseSearchReportType(searchParams.get('report_type')));
  const [years, setYears] = useState<number[]>([]);
  const [detail, setDetail] = useState<DashboardUnitDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const nextParams = new URLSearchParams();
    nextParams.set('year', String(year));
    nextParams.set('report_type', reportType);
    setSearchParams(nextParams, { replace: true });
  }, [reportType, setSearchParams, year]);

  useEffect(() => {
    if (!unitId) {
      return;
    }

    let active = true;
    const loadYears = async () => {
      try {
        const response = await dashboardApi.getYears({
          report_type: reportType,
          unit_id: unitId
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
  }, [reportType, unitId, year]);

  useEffect(() => {
    if (!unitId) {
      setError('缺少单位标识');
      setIsLoading(false);
      return;
    }

    let active = true;
    const loadDetail = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const response = await dashboardApi.getUnit(unitId, {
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
        setError(loadError instanceof Error ? loadError.message : '加载单位详情失败');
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
  }, [reportType, unitId, year]);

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
      title={detail?.unit.name || '单位驾驶舱'}
      subtitle={detail?.unit.department_name || '单位维度的趋势、预算摘要和明细下钻。'}
      onBack={() => navigate('/dashboard')}
      backLabel="返回驾驶舱首页"
      toolbar={toolbar}
    >
      {isLoading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 shadow-sm">
          <div className="flex items-center justify-center gap-3 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            正在加载单位详情...
          </div>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 shadow-sm">
          {error}
        </div>
      ) : !detail ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 shadow-sm">
          未找到单位详情。
        </div>
      ) : (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <MetricCard title="报告份数" value={formatCount(detail.summary.report_count)} description={detail.unit.department_name || '所属部门'} accent="brand" />
            <MetricCard title="收入总计" value={formatCurrency(detail.summary.budget_revenue_total)} description="共享库聚合口径" accent="emerald" />
            <MetricCard title="支出总计" value={formatCurrency(detail.summary.budget_expenditure_total)} description="共享库聚合口径" accent="orange" />
            <MetricCard title="三公经费" value={formatCurrency(detail.summary.three_public_total)} description="首版折算为元" accent="violet" />
          </section>

          <TrendChart series={detail.trends} />

          <SubjectBreakdownTable title="项目 Top 明细" items={detail.subjects} />
        </>
      )}
    </DashboardShell>
  );
};

export default DashboardUnitPage;
