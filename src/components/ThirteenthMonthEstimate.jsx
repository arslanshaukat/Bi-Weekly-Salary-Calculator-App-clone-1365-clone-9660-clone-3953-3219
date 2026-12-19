import React, { useState, useEffect, useMemo } from 'react';
import SafeIcon from '../common/SafeIcon';
import * as FiIcons from 'react-icons/fi';
import { employeeService } from '../services/employeeService';
import { toast } from 'react-toastify';
import { format, parseISO, addDays, eachDayOfInterval, getDay } from 'date-fns';

const { FiGift, FiPrinter, FiRefreshCw } = FiIcons;

const money = (n) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 }).format(n || 0);
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const ThirteenthMonthEstimate = () => {
  const [employees, setEmployees] = useState([]);
  const [recordsByEmp, setRecordsByEmp] = useState({});
  const [holidays, setHolidays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [targetDate, setTargetDate] = useState(`${new Date().getFullYear()}-12-31`);
  const [mode, setMode] = useState('full');

  const loadData = async () => {
    setLoading(true);
    try {
      const [emps, hol] = await Promise.all([
        employeeService.getEmployeeBasicInfo(),
        employeeService.getHolidays()
      ]);
      const eligible = (emps || []).filter(e => e.employee_type === 'Full Time');
      const results = await Promise.all(eligible.map(async (e) => {
        const recs = await employeeService.getPayRecords(e.id, 200).catch(() => []);
        return [e.id, recs || []];
      }));
      setEmployees(eligible);
      setRecordsByEmp(Object.fromEntries(results));
      setHolidays((hol || []).map(h => h.date));
    } catch (err) {
      toast.error('Failed to load data: ' + (err && err.message ? err.message : err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, []);

  const rows = useMemo(() => {
    if (!targetDate) return [];
    const target = parseISO(targetDate);
    if (isNaN(target.getTime())) return [];
    const year = String(target.getFullYear());
    const holidaySet = new Set(holidays);
    const workingDays = (fromStr, toStr) => {
      const from = parseISO(fromStr);
      const to = parseISO(toStr);
      if (to < from) return 0;
      return eachDayOfInterval({ start: from, end: to })
        .filter(d => getDay(d) !== 0 && !holidaySet.has(format(d, 'yyyy-MM-dd'))).length;
    };
    return employees.map(emp => {
      const rate = Number(emp.daily_salary) || 0;
      const recs = (recordsByEmp[emp.id] || []).filter(r =>
        (r.start_date || '').startsWith(year) && (r.end_date || '') <= targetDate);
      let earned = 0, earnedDays = 0, processedWorkingDays = 0, lastEnd = '';
      recs.forEach(r => {
        const amt = Number(r.thirteenth_month) || 0;
        const d = Number(r.thirteenth_month_days) || 0;
        earned += amt;
        earnedDays += d;
        if (d > 0 || amt > 0) processedWorkingDays += workingDays(r.start_date, r.end_date);
        if (r.end_date > lastEnd) lastEnd = r.end_date;
      });
      const startStr = lastEnd
        ? format(addDays(parseISO(lastEnd), 1), 'yyyy-MM-dd')
        : format(new Date(), 'yyyy-MM-dd');
      const remainingDays = workingDays(startStr, targetDate);
      let ratio = 1;
      if (mode === 'average' && processedWorkingDays > 0) {
        ratio = Math.min(1, earnedDays / processedWorkingDays);
      }
      const projDays = remainingDays * ratio;
      const projected = r2((rate * projDays) / 12);
      return {
        id: emp.id, name: emp.name, rate, lastEnd, earnedDays,
        earned: r2(earned), remainingDays, ratio,
        projDays: r2(projDays), projected, total: r2(earned + projected)
      };
    });
  }, [employees, recordsByEmp, holidays, targetDate, mode]);

  const totals = useMemo(() => rows.reduce((t, r) => ({
    earned: t.earned + r.earned,
    projected: t.projected + r.projected,
    total: t.total + r.total
  }), { earned: 0, projected: 0, total: 0 }), [rows]);

  const modeBtn = (key) => `px-4 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all ${mode === key ? 'bg-blue-600 text-white shadow-lg' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`;

  return (
    <div className="max-w-6xl mx-auto px-4 lg:px-8 py-10 space-y-8 text-left">
      <div className="flex items-center justify-between no-print">
        <h1 className="text-2xl font-black text-gray-800 uppercase tracking-tight flex items-center">
          <SafeIcon icon={FiGift} className="mr-3 text-blue-600" /> 13th Month Estimate
        </h1>
        <div className="flex gap-3">
          <button onClick={loadData} className="bg-gray-100 text-gray-600 px-5 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] hover:bg-gray-200 flex items-center">
            <SafeIcon icon={FiRefreshCw} className="mr-2" /> Refresh
          </button>
          <button onClick={() => window.print()} className="bg-blue-600 text-white px-6 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] shadow-lg hover:bg-blue-700 flex items-center">
            <SafeIcon icon={FiPrinter} className="mr-2" /> Print
          </button>
        </div>
      </div>

      <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-6 flex flex-wrap items-end gap-6 no-print">
        <div>
          <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Estimate through</label>
          <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className="px-4 py-3 border-2 border-gray-100 rounded-2xl font-bold text-sm" />
        </div>
        <div>
          <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Projection basis</label>
          <div className="flex gap-2">
            <button onClick={() => setMode('full')} className={modeBtn('full')}>Full attendance</button>
            <button onClick={() => setMode('average')} className={modeBtn('average')}>Own average</button>
          </div>
        </div>
      </div>

      <div className="text-sm font-bold text-gray-500">
        Active Full Time employees ({rows.length}), estimated through {targetDate}
        {mode === 'full' ? ', assuming full attendance' : ", using each employee's own attendance average"}
      </div>

      {loading ? (
        <div className="p-10 text-center text-gray-400 font-bold">Loading...</div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-6">
              <div className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Earned so far (actual)</div>
              <div className="text-2xl font-black text-gray-800 mt-2">{money(totals.earned)}</div>
            </div>
            <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-6">
              <div className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Projected (estimate)</div>
              <div className="text-2xl font-black text-gray-800 mt-2">{money(totals.projected)}</div>
            </div>
            <div className="bg-blue-600 rounded-[2rem] shadow-xl p-6">
              <div className="text-[10px] font-black text-blue-200 uppercase tracking-widest">Total estimated 13th month</div>
              <div className="text-2xl font-black text-white mt-2">{money(totals.total)}</div>
            </div>
          </div>

          <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-orange-500 text-white text-[10px] font-black uppercase tracking-widest">
                  <th className="px-5 py-4 text-left">Employee</th>
                  <th className="px-4 py-4 text-right">Daily Rate</th>
                  <th className="px-4 py-4 text-center">Processed Through</th>
                  <th className="px-4 py-4 text-right">Earned Days</th>
                  <th className="px-4 py-4 text-right">Earned 13th</th>
                  <th className="px-4 py-4 text-right">Projected Days</th>
                  <th className="px-4 py-4 text-right">Projected 13th</th>
                  <th className="px-5 py-4 text-right bg-orange-700">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} className="border-b border-gray-50">
                    <td className="px-5 py-3 font-bold text-gray-800 whitespace-nowrap">{r.name}</td>
                    <td className="px-4 py-3 text-right">{money(r.rate)}</td>
                    <td className="px-4 py-3 text-center text-gray-500">{r.lastEnd || 'none'}</td>
                    <td className="px-4 py-3 text-right">{r.earnedDays}</td>
                    <td className="px-4 py-3 text-right">{money(r.earned)}</td>
                    <td className="px-4 py-3 text-right">{r.projDays} <span className="text-gray-400 text-xs">of {r.remainingDays}</span></td>
                    <td className="px-4 py-3 text-right">{money(r.projected)}</td>
                    <td className="px-5 py-3 text-right font-black text-gray-900">{money(r.total)}</td>
                  </tr>
                ))}
                <tr className="bg-gray-50 font-black">
                  <td className="px-5 py-4" colSpan={4}>TOTAL</td>
                  <td className="px-4 py-4 text-right">{money(totals.earned)}</td>
                  <td className="px-4 py-4"></td>
                  <td className="px-4 py-4 text-right">{money(totals.projected)}</td>
                  <td className="px-5 py-4 text-right text-blue-700">{money(totals.total)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="text-xs text-gray-500 space-y-1">
            <p>Earned is the 13th month already saved on processed pay periods this year (actual figures). Projected is an estimate for the days after each employee's last processed period, up to the chosen date.</p>
            <p>Working days exclude Sundays and the holidays in your Holidays list. A holiday that is later worked is not predicted. Projections use each employee's current daily rate divided by 12 per day.</p>
            <p>Own average scales the remaining days by the employee's real attendance this year. Periods with no 13th month (such as probation) are ignored in that average. Only Full Time employees are included.</p>
          </div>
        </>
      )}
    </div>
  );
};

export default ThirteenthMonthEstimate;
