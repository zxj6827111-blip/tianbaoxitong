export type DashboardReportType = 'BUDGET' | 'FINAL';
export type DashboardMetricCode =
  | 'budget_revenue_total'
  | 'budget_revenue_fiscal'
  | 'budget_revenue_business'
  | 'budget_revenue_operation'
  | 'budget_revenue_other'
  | 'budget_expenditure_total'
  | 'budget_expenditure_basic'
  | 'budget_expenditure_project'
  | 'fiscal_grant_revenue_total'
  | 'fiscal_grant_expenditure_total'
  | 'fiscal_grant_expenditure_general'
  | 'fiscal_grant_expenditure_gov_fund'
  | 'fiscal_grant_expenditure_capital'
  | 'three_public_total'
  | 'three_public_outbound'
  | 'three_public_reception'
  | 'three_public_vehicle_total'
  | 'three_public_vehicle_purchase'
  | 'three_public_vehicle_operation'
  | 'operation_fund';

export interface DashboardFilters {
  year: number;
  report_type: DashboardReportType;
  department_id?: string | null;
  unit_id?: string | null;
  q?: string | null;
  sort_by?: string | null;
  sort_direction?: string | null;
  table_key?: string | null;
  level?: string | null;
}

export interface DashboardPagination {
  page: number;
  page_size: number;
}

export interface DashboardSummary {
  department_count?: number | null;
  unit_count?: number | null;
  report_count: number;
  expected_unit_count?: number | null;
  submitted_unit_count?: number | null;
  missing_unit_count?: number | null;
  completion_rate?: number | null;
  budget_revenue_total: number | null;
  budget_expenditure_total: number | null;
  fiscal_grant_expenditure_total: number | null;
  three_public_total: number | null;
  latest_updated_at?: string | null;
}

export interface DashboardDepartmentRanking {
  department_id: string;
  department_code: string | null;
  department_name: string;
  unit_count: number;
  report_count: number;
  budget_revenue_total: number | null;
  budget_expenditure_total: number | null;
  fiscal_grant_expenditure_total: number | null;
  three_public_total: number | null;
}

export interface DashboardUnitRanking {
  unit_id: string;
  unit_code: string | null;
  unit_name: string;
  department_id: string;
  department_code: string | null;
  department_name: string | null;
  report_count: number;
  budget_revenue_total: number | null;
  budget_expenditure_total: number | null;
  fiscal_grant_expenditure_total: number | null;
  three_public_total: number | null;
}

export interface DashboardMissingUnit {
  unit_id: string;
  unit_code: string | null;
  unit_name: string;
  department_id: string;
  department_code: string | null;
  department_name: string | null;
}

export interface DashboardTrendPoint {
  year: number;
  metric_value: number | null;
}

export interface DashboardTrendSeries {
  metric_code: DashboardMetricCode | string;
  metric_name: string;
  points: DashboardTrendPoint[];
}

export interface DashboardSubjectItem {
  code: string;
  class_code: string | null;
  class_name: string | null;
  type_code: string | null;
  type_name: string | null;
  item_code: string | null;
  item_name: string | null;
  name: string | null;
  amount_total_yuan: number | null;
  share_ratio: number | null;
}

export interface DashboardYearsResponse {
  report_type: DashboardReportType | null;
  years: number[];
}

export interface DashboardOverviewResponse {
  filters: DashboardFilters;
  summary: DashboardSummary;
  rankings: {
    departments: DashboardDepartmentRanking[];
    units: DashboardUnitRanking[];
  };
  missing_units: DashboardMissingUnit[];
}

export interface DashboardDepartmentListResponse extends DashboardPagination {
  filters: DashboardFilters;
  total: number;
  items: DashboardDepartmentRanking[];
}

export interface DashboardUnitListResponse extends DashboardPagination {
  filters: DashboardFilters;
  total: number;
  items: DashboardUnitRanking[];
}

export interface DashboardDepartmentDetailResponse {
  filters: DashboardFilters;
  department: {
    id: string;
    code: string | null;
    name: string;
  };
  summary: DashboardSummary;
  units: DashboardUnitRanking[];
  subjects: DashboardSubjectItem[];
  missing_units: DashboardMissingUnit[];
  trends: DashboardTrendSeries[];
}

export interface DashboardUnitDetailResponse {
  filters: DashboardFilters;
  unit: {
    id: string;
    code: string | null;
    name: string;
    department_id: string;
    department_code: string | null;
    department_name: string | null;
  };
  summary: DashboardSummary;
  subjects: DashboardSubjectItem[];
  trends: DashboardTrendSeries[];
}

export interface DashboardTrendsResponse {
  metric_code: DashboardMetricCode | string;
  metric_name: string;
  report_type: DashboardReportType;
  points: DashboardTrendPoint[];
}

export interface DashboardSubjectBreakdownResponse extends DashboardPagination {
  filters: DashboardFilters;
  total: number;
  total_amount_yuan: number;
  items: DashboardSubjectItem[];
}
