import React, { Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { Loading } from './components/ui/Loading';

const LoginPage = React.lazy(() => import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })));
const WorkbenchPage = React.lazy(() => import('./pages/WorkbenchPage').then((module) => ({ default: module.WorkbenchPage })));
const AdminPage = React.lazy(() => import('./pages/AdminPage'));
const AdminUnitDetailPage = React.lazy(() => import('./pages/AdminUnitDetailPage'));
const AdminDepartmentDetailPage = React.lazy(() => import('./pages/AdminDepartmentDetailPage'));
const DashboardPage = React.lazy(() => import('./pages/DashboardPage'));
const DashboardDepartmentPage = React.lazy(() => import('./pages/DashboardDepartmentPage'));
const DashboardUnitPage = React.lazy(() => import('./pages/DashboardUnitPage'));
const FinalPage = React.lazy(() => import('./pages/FinalPage'));
const DemoPage = React.lazy(() => import('./pages/DemoPage'));

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <Loading fullScreen />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

const AppRoutes: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <Loading fullScreen />;
  }

  return (
    <Suspense fallback={<Loading fullScreen />}>
      <Routes>
        <Route path="/login" element={isAuthenticated ? <Navigate to="/workbench" replace /> : <LoginPage />} />
        <Route
          path="/workbench"
          element={
            <ProtectedRoute>
              <WorkbenchPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin"
          element={
            <ProtectedRoute>
              <AdminPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/unit/:unitId"
          element={
            <ProtectedRoute>
              <AdminUnitDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/department/:departmentId"
          element={
            <ProtectedRoute>
              <AdminDepartmentDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/department/:departmentId"
          element={
            <ProtectedRoute>
              <DashboardDepartmentPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/unit/:unitId"
          element={
            <ProtectedRoute>
              <DashboardUnitPage />
            </ProtectedRoute>
          }
        />
        <Route path="/final" element={<ProtectedRoute><FinalPage /></ProtectedRoute>} />
        <Route path="/demo/ui" element={<DemoPage />} />
        <Route path="/" element={<Navigate to={isAuthenticated ? "/workbench" : "/login"} replace />} />
      </Routes>
    </Suspense>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
};

export default App;
