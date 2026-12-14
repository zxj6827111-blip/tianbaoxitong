import React from 'react';
import { ArrowLeft, BarChart3 } from 'lucide-react';

interface DashboardShellProps {
  title: string;
  subtitle?: string;
  backLabel?: string;
  onBack?: () => void;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
}

export const DashboardShell: React.FC<DashboardShellProps> = ({
  title,
  subtitle,
  backLabel = '返回工作台',
  onBack,
  toolbar,
  children
}) => {
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white/90 backdrop-blur-md sticky top-0 z-40 border-b border-slate-200 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 space-y-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start gap-3">
              {onBack ? (
                <button
                  type="button"
                  onClick={onBack}
                  className="mt-1 inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 shadow-sm hover:bg-slate-50"
                >
                  <ArrowLeft className="w-4 h-4" />
                  {backLabel}
                </button>
              ) : null}
              <div>
                <div className="flex items-center gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
                    <BarChart3 className="w-5 h-5" />
                  </div>
                  <div>
                    <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
                    {subtitle ? <p className="mt-1 text-sm text-slate-500">{subtitle}</p> : null}
                  </div>
                </div>
              </div>
            </div>
            {toolbar ? <div className="lg:min-w-[420px]">{toolbar}</div> : null}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6 sm:px-6 lg:px-8">
        <div className="space-y-6">{children}</div>
      </main>
    </div>
  );
};
