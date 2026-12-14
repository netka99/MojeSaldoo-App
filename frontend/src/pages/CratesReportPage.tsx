import { useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import {
  ReportShell,
  reportTitleClass,
  reportSubtitleClass,
  reportThClass,
  reportRowClass,
  reportTableClass,
  ReportExpandIcon,
} from '@/lib/reportSurface';
import { useCratesReportQuery, useCratesMovementsQuery } from '@/query/use-customers';
import { useWorkflowSettingsQuery } from '@/query/use-companies';
import { useAuth } from '@/context/AuthContext';

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', year: 'numeric' });
}

function CratesMovementsRow({ customerId }: { customerId: string }) {
  const { data, isLoading } = useCratesMovementsQuery(customerId);
  const movements = data?.results ?? [];

  if (isLoading) {
    return <p className="px-4 py-3 text-xs text-slate-400">Ładowanie…</p>;
  }
  if (movements.length === 0) {
    return <p className="px-4 py-3 text-xs text-slate-400">Brak ruchów skrzynek.</p>;
  }
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-slate-100">
          <th className="py-2 pl-4 text-left font-semibold uppercase tracking-wide text-slate-400 w-36">Dokument</th>
          <th className="py-2 text-left font-semibold uppercase tracking-wide text-slate-400 w-32">Data</th>
          <th className="py-2 text-right font-semibold uppercase tracking-wide text-slate-400 w-24">Wydano</th>
          <th className="py-2 text-right font-semibold uppercase tracking-wide text-slate-400 w-24">Odebrano</th>
          <th className="py-2 pr-4 text-right font-semibold uppercase tracking-wide text-slate-400 w-24">Zmiana salda</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {movements.map((m) => (
          <tr key={m.id} className="hover:bg-slate-50/60">
            <td className="py-2 pl-4">
              <Link to={`/delivery/${m.id}`} className="font-medium text-primary hover:underline">
                {m.document_number ?? '—'}
              </Link>
            </td>
            <td className="py-2 text-slate-500">{fmtDate(m.issue_date)}</td>
            <td className="py-2 text-right text-slate-700">{m.crates_delivered} szt.</td>
            <td className="py-2 text-right text-slate-700">{m.crates_returned} szt.</td>
            <td className="py-2 pr-4 text-right">
              <span className={cn(
                'font-semibold',
                m.delta > 0 ? 'text-amber-600' : m.delta < 0 ? 'text-emerald-600' : 'text-slate-400',
              )}>
                {m.delta > 0 ? '+' : ''}{m.delta} szt.
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function CratesReportPage() {
  const { user } = useAuth();
  const companyId = user?.current_company ?? '';
  const { data: workflowSettings } = useWorkflowSettingsQuery(companyId || undefined);
  const trackCrates = workflowSettings?.track_crates ?? false;

  const [nonzero, setNonzero] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data, isLoading } = useCratesReportQuery(nonzero);

  const rows = data?.results ?? [];
  const totalBalance = rows.reduce((s, r) => s + r.crates_balance, 0);

  if (!trackCrates) {
    return (
      <ReportShell>
        <div className="px-4 py-10 text-center text-sm text-slate-500">
          Ewidencja skrzynek zwrotnych nie jest włączona.{' '}
          <Link to="/settings/company" className="text-primary underline">Włącz w ustawieniach firmy.</Link>
        </div>
      </ReportShell>
    );
  }

  return (
    <ReportShell>
      {/* Header */}
      <div className="flex flex-col gap-1 px-4 pb-2 pt-4 md:px-6">
        <h1 className={reportTitleClass}>Skrzynki zwrotne</h1>
        <p className={reportSubtitleClass}>Saldo opakowań zwrotnych per klient</p>
      </div>

      {/* Filter */}
      <div className="flex gap-2 px-4 pb-3 md:px-6">
        <button
          type="button"
          onClick={() => setNonzero(true)}
          className={cn(
            'rounded-full px-3 py-1 text-xs font-semibold transition-colors',
            nonzero ? 'bg-primary text-white' : 'bg-slate-100 text-slate-600',
          )}
        >
          Tylko z saldem
        </button>
        <button
          type="button"
          onClick={() => setNonzero(false)}
          className={cn(
            'rounded-full px-3 py-1 text-xs font-semibold transition-colors',
            !nonzero ? 'bg-primary text-white' : 'bg-slate-100 text-slate-600',
          )}
        >
          Wszyscy klienci
        </button>
      </div>

      {/* Summary */}
      {rows.length > 0 && (
        <div className="mx-4 mb-3 flex gap-3 md:mx-6">
          <div className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs text-slate-500">Łącznie u klientów</p>
            <p className={cn('text-lg font-bold', totalBalance > 0 ? 'text-amber-600' : 'text-emerald-600')}>
              {totalBalance > 0 ? '+' : ''}{totalBalance} szt.
            </p>
          </div>
          <div className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3">
            <p className="text-xs text-slate-500">Liczba klientów</p>
            <p className="text-lg font-bold text-slate-900">{rows.length}</p>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="px-4 pb-6 md:px-6">
        {isLoading ? (
          <p className="py-8 text-center text-sm text-slate-400">Ładowanie…</p>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-400">
            {nonzero ? 'Brak klientów z niezerowym saldem skrzynek.' : 'Brak klientów.'}
          </p>
        ) : (
          <div className={reportTableClass}>
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={cn(reportThClass, 'text-left')}>Klient</th>
                  <th className={cn(reportThClass, 'text-right')}>Saldo skrzynek</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <>
                    <tr
                      key={row.id}
                      className={cn(reportRowClass, 'cursor-pointer select-none')}
                      onClick={() => setExpanded(expanded === row.id ? null : row.id)}
                    >
                      <td className="py-2.5 pl-4">
                        <div className="flex items-center gap-2">
                          <ReportExpandIcon open={expanded === row.id} />
                          <Link
                            to={`/customers/${row.id}`}
                            className="font-medium text-slate-900 hover:text-primary hover:underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {row.name}
                          </Link>
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <span className={cn(
                          'font-semibold',
                          row.crates_balance > 0 ? 'text-amber-600' :
                          row.crates_balance < 0 ? 'text-emerald-600' : 'text-slate-400',
                        )}>
                          {row.crates_balance > 0 ? '+' : ''}{row.crates_balance} szt.
                        </span>
                      </td>
                    </tr>
                    {expanded === row.id && (
                      <tr>
                        <td colSpan={2} className="p-0">
                          <div className="mx-4 mb-3 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white">
                            <CratesMovementsRow customerId={row.id} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </ReportShell>
  );
}
