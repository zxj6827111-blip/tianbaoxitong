import { apiClient } from '../utils/apiClient';
import type {
  DashboardDepartmentDetailResponse,
  DashboardDepartmentListResponse,
  DashboardOverviewResponse,
  DashboardSubjectBreakdownResponse,
  DashboardTrendsResponse,
  DashboardUnitDetailResponse,
  DashboardUnitListResponse,
  DashboardYearsResponse
} from '../types/dashboard';

export const dashboardApi = {
  getYears(params?: {
    report_type?: string;
    department_id?: string;
    unit_id?: string;
  }) {
    return apiClient.getDashboardYears(params) as Promise<DashboardYearsResponse>;
  },
  getOverview(params?: {
    year?: number;
    report_type?: string;
    department_id?: string;
    unit_id?: string;
  }) {
    return apiClient.getDashboardOverview(params) as Promise<DashboardOverviewResponse>;
  },
  getDepartments(params?: {
    year?: number;
    report_type?: string;
    q?: string;
    sort_by?: string;
    sort_direction?: string;
    page?: number;
    page_size?: number;
  }) {
    return apiClient.getDashboardDepartments(params) as Promise<DashboardDepartmentListResponse>;
  },
  getDepartment(departmentId: string, params?: {
    year?: number;
    report_type?: string;
  }) {
    return apiClient.getDashboardDepartment(departmentId, params) as Promise<DashboardDepartmentDetailResponse>;
  },
  getUnits(params?: {
    year?: number;
    report_type?: string;
    department_id?: string;
    q?: string;
    sort_by?: string;
    sort_direction?: string;
    page?: number;
    page_size?: number;
  }) {
    return apiClient.getDashboardUnits(params) as Promise<DashboardUnitListResponse>;
  },
  getUnit(unitId: string, params?: {
    year?: number;
    report_type?: string;
  }) {
    return apiClient.getDashboardUnit(unitId, params) as Promise<DashboardUnitDetailResponse>;
  },
  getTrends(params: {
    metric_code: string;
    report_type?: string;
    year_from?: number;
    year_to?: number;
    department_id?: string;
    unit_id?: string;
  }) {
    return apiClient.getDashboardTrends(params) as Promise<DashboardTrendsResponse>;
  },
  getSubjectBreakdown(params: {
    year?: number;
    report_type?: string;
    department_id?: string;
    unit_id?: string;
    table_key?: string;
    level?: string;
    page?: number;
    page_size?: number;
  }) {
    return apiClient.getDashboardSubjectBreakdown(params) as Promise<DashboardSubjectBreakdownResponse>;
  }
};
