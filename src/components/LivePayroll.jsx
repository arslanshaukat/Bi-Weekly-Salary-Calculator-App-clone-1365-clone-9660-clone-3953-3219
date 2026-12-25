import React, { useState, useEffect, useMemo, useCallback } from 'react';
import SafeIcon from '../common/SafeIcon';
import * as FiIcons from 'react-icons/fi';
import { employeeService } from '../services/employeeService';
import { toast } from 'react-toastify';
import { format, parseISO, addDays, eachDayOfInterval, getDay, differenceInCalendarDays } from 'date-fns';

const { FiZap, FiRefreshCw, FiPrinter, FiChevronLeft, FiChevronRight, FiCheckCircle, FiAlertTriangle } = FiIcons;

// Pay schedule: Mon-Sat windows, 14 days apart, each ending on the Saturday payday.
const ANCHOR = '2027-01-04';
const STEP = 14;

const ymd = (d) => format(d, 'yyyy-MM-dd');
const normDate = (v) => String(v || '').split(' ')[0].split('T')[0];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 }).format(n || 0);

const periodFor = (dateStr) => {
  const diff = differenceInCalendarDays(parseISO(dateStr), parseISO(ANCHOR));
  const n = Math.floor(diff / STEP);
  const s = addDays(parseISO(ANCHOR), n * STEP);
  return { start: ymd(s), end: ymd(addDays(s, 12)) };
};
const shiftPeriod = (startStr, dir) => {
  const s = addDays(parseISO(startStr), dir * STEP);
  return { start: ymd(s), end: ymd(addDays(s, 12)) };
};

// Same maths as the Financial Blueprint form (EmployeeForm.jsx), plus the daily allowance.
const computeSlip = (emp, stats, pending, allowPerDay, end) => {
  const daily = Number(emp.daily_salary) || 0;
  const minuteRate = (daily / 8) / 60;
  const full = emp.employee_type === 'Full Time';
  const days = stats.regularDaysPresent || 0;
  const basic = round2(daily * days);
  const reg = full ? round2((stats.regularHolidaysPresent || 0) * daily) : 0;
  const spec = full ? round2((stats.specialHolidaysPresent || 0) * daily * 0.3) : 0;
  const ot = round2((stats.totalOvertimeMinutes || 0) * minuteRate);
  const allow = round2((Number(allowPerDay) || 0) * days);
  const lateDed = round2((stats.totalLateMinutes || 0) * minuteRate);
  const utDed = round2((stats.totalUndertimeMinutes || 0) * minuteRate);
  const gross = round2(basic + reg + spec + ot + allow - lateDed - utDed);
  const applied = (pending || [])
    .filter((p) => Number(p.amount) > 0 && normDate(p.date) <= end)
    .map((p) => ({ id: p.id, category: p.category, date: p.date, amount: p.amount }));
  const liab = round2(applied.reduce((s, p) => s + Number(p.amount), 0));
  const net = round2(gross - liab);
  const t13days = full ? (stats.thirteenthMonthDays || 0) : 0;
  const t13 = (full && daily > 0) ? round2((daily * (stats.thirteenthMonthDays || 0)) / 12) : 0;
  let allowDesc = '';
  if (allow > 0) {
    allowDesc = 'Daily allowance ' + allowPerDay + ' x ' + days + ' days' + (emp.allowance_note ? ' - ' + emp.allowance_note : '');
  }
  return { daily, days, basic, reg, spec, ot, allow, allowDesc, lateDed, utDed, gross, liab, net, applied, t13, t13days };
};

const buildRecord = (empId, start, end, slip, stats) => ({
  employee_id: empId,
  pay_period: start + ' to ' + end,
  start_date: start,
  end_date: end,
  days_present: Number(slip.days),
  basic_salary: slip.basic,
  reg_holiday_pay: slip.reg,
  spec_holiday_pay: slip.spec,
  overtime_hours: round2((stats.totalOvertimeMinutes || 0) / 60),
  early_start_minutes: Number(stats.totalEarlyStartMinutes || 0),
  overtime_pay: slip.ot,
  late_minutes: Number(stats.totalLateMinutes || 0),
  late_deduction: slip.lateDed,
  undertime_minutes: Number(stats.totalUndertimeMinutes || 0),
  undertime_deduction: slip.utDed,
  allowances: slip.allow,
  allowance_description: slip.allowDesc,
  sss_contribution: 0,
  philhealth_contribution: 0,
  pagibig_contribution: 0,
  other_deductions: 0,
  gross_pay: slip.gross,
  net_pay: slip.net,
  applied_deductions: slip.applied,
  thirteenth_month: slip.t13,
  thirteenth_month_days: Number(slip.t13days)
});

const analyse = (logs, holidaySet, start, end, todayStr) => {
  const out = { dup: [], unmarked: [], noOut: [] };
  const byDate = {};
  (logs || []).forEach((l) => {
    const d = normDate(l.date);
    (byDate[d] = byDate[d] || []).push(l);
  });
  out.dup = Object.keys(byDate).filter((d) => byDate[d].length > 1).sort();
  const yesterday = ymd(addDays(parseISO(todayStr), -1));
  const last = end < todayStr ? end : yesterday;
  if (last >= start) {
    eachDayOfInterval({ start: parseISO(start), end: parseISO(last) }).forEach((day) => {
      const d = ymd(day);
      if (getDay(day) === 0 || holidaySet.has(d)) return;
      if (!byDate[d]) out.unmarked.push(d);
    });
  }
  const noOut = new Set();
  Object.keys(byDate).forEach((d) => {
    byDate[d].forEach((l) => {
      const present = ['present', 'late', 'undertime', 'half_day'].includes(l.status);
      if (present && l.check_in_time && !l.check_out_time && d < todayStr) noOut.add(d);
    });
  });
  out.noOut = Array.from(noOut).sort();
  return out;
};

const LivePayroll = () => {
  const todayStr = ymd(new Date());
  const initial = periodFor(todayStr < ANCHOR ? ANCHOR : todayStr);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [employees, setEmployees] = useState([]);
  const [allowMap, setAllowMap] = useState({});
  const [holidays, setHolidays] = useState([]);
  const [rowsData, setRowsData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadEmployees = useCallback(async () => {
    const [basic, full, hol] = await Promise.all([
      employeeService.getEmployeeBasicInfo(),
      employeeService.getEmployees().catch(() => []),
      employeeService.getHolidays()
    ]);
    const fullMap = {};
    (full || []).forEach((f) => { fullMap[f.id] = f; });
    const list = (basic || [])
      .map((b) => {
        const f = fullMap[b.id];
        if (!f) return b;
        return { ...b, daily_allowance: f.daily_allowance, allowance_note: f.allowance_note, is_active: f.is_active };
      })
      .filter((e) => e.is_active !== false)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const am = {};
    list.forEach((e) => { am[e.id] = Number(e.daily_allowance) || 0; });
    setEmployees(list);
    setAllowMap(am);
    setHolidays((hol || []).map((h) => normDate(h.date)));
  }, []);

  useEffect(() => {
    loadEmployees().catch((e) => toast.error('Failed to load employees: ' + (e && e.message ? e.message : e)));
  }, [loadEmployees]);

  const loadPeriod = useCallback(async () => {
    if (!employees.length || !start || !end || end < start) { setLoading(false); return; }
    setLoading(true);
    try {
      const data = await Promise.all(employees.map(async (emp) => {
        const [stats, pending, records] = await Promise.all([
          employeeService.getAttendanceSummary(emp.id, start, end),
          employeeService.getPendingDeductions(emp.id).catch(() => []),
          employeeService.getPayRecords(emp.id, 200).catch(() => [])
        ]);
        return { emp, stats, pending: pending || [], records: records || [] };
      }));
      setRowsData(data);
    } catch (e) {
      toast.error('Failed to load period: ' + (e && e.message ? e.message : e));
    } finally {
      setLoading(false);
    }
  }, [employees, start, end]);

  useEffect(() => { loadPeriod(); }, [loadPeriod]);

  const holidaySet = useMemo(() => new Set(holidays), [holidays]);

  const rows = useMemo(() => rowsData.map(({ emp, stats, pending, records }) => {
    const slip = computeSlip(emp, stats, pending, allowMap[emp.id] || 0, end);
    const gaps = analyse(stats.logs, holidaySet, start, end, todayStr);
    const exact = records.find((r) => normDate(r.start_date) === start && normDate(r.end_date) === end);
    const overlap = !exact && records.find((r) => normDate(r.start_date) <= end && normDate(r.end_date) >= start);
    const diff = exact ? round2(slip.net - Number(exact.net_pay || 0)) : 0;
    const hasData = (stats.totalRecords || 0) > 0;
    const blocked = gaps.dup.length > 0 || !hasData || !!exact || !!overlap;
    return { emp, stats, slip, gaps, exact, overlap, diff, hasData, blocked };
  }), [rowsData, allowMap, holidaySet, start, end, todayStr]);

  const ready = rows.filter((r) => !r.blocked);
  const approvedCount = rows.filter((r) => r.exact).length;
  const cashReady = round2(ready.reduce((s, r) => s + r.slip.net, 0));
  const totalNet = round2(rows.filter((r) => !r.exact).reduce((s, r) => s + r.slip.net, 0));
  const unmarkedTotal = rows.reduce((s, r) => s + r.gaps.unmarked.length, 0);
  const noOutTotal = rows.reduce((s, r) => s + r.gaps.noOut.length, 0);
  const dupTotal = rows.reduce((s, r) => s + r.gaps.dup.length, 0);
  const daysToPayday = differenceInCalendarDays(parseISO(end), parseISO(todayStr));
  const paydayText = daysToPayday > 0 ? 'in ' + daysToPayday + ' day' + (daysToPayday === 1 ? '' : 's') : (daysToPayday === 0 ? 'today' : Math.abs(daysToPayday) + ' day(s) ago');

  const approve = async (list) => {
    if (!list.length || busy) return;
    let msg = 'Approve ' + list.length + ' payslip(s) for ' + start + ' to ' + end + '?';
    if (todayStr < end) msg += '\n\nThis period has not finished yet. Attendance may still change.';
    if (!window.confirm(msg)) return;
    setBusy(true);
    let ok = 0;
    const failed = [];
    for (const r of list) {
      const emp = r.emp;
      try {
        const records = await employeeService.getPayRecords(emp.id, 200);
        if ((records || []).some((x) => normDate(x.start_date) <= end && normDate(x.end_date) >= start)) {
          failed.push(emp.name + ' (already has a slip for these dates)');
          continue;
        }
        const stats = await employeeService.getAttendanceSummary(emp.id, start, end);
        const pending = await employeeService.getPendingDeductions(emp.id);
        const g = analyse(stats.logs, holidaySet, start, end, todayStr);
        if (g.dup.length) { failed.push(emp.name + ' (duplicate attendance: ' + g.dup.join(', ') + ')'); continue; }
        const slip = computeSlip(emp, stats, pending, allowMap[emp.id] || 0, end);
        let safeId = emp.id;
        try {
          const fresh = await employeeService.getEmployeeById(emp.id);
          if (fresh && fresh.id) safeId = fresh.id;
        } catch (e) { /* keep existing id */ }
        await employeeService.createPayRecord(buildRecord(safeId, start, end, slip, stats), slip.applied);
        ok++;
      } catch (e) {
        failed.push(emp.name + ': ' + (e && e.message ? e.message : e));
      }
    }
    if (ok) toast.success(ok + ' payslip(s) approved');
    if (failed.length) toast.error('Not approved: ' + failed.join(' | '), { autoClose: 15000 });
    await loadPeriod();
    setBusy(false);
  };

  const saveAllowance = async (emp, value) => {
    const v = Math.max(0, Number(value) || 0);
    if (v === (allowMap[emp.id] || 0)) return;
    try {
      await employeeService.updateEmployee(emp.id, { daily_allowance: v });
      const full = await employeeService.getEmployees();
      const back = (full || []).find((f) => f.id === emp.id);
      if (!back || Number(back.daily_allowance) !== v) {
        toast.error('Allowance was not saved. The daily_allowance field may be missing on employees.');
        await loadEmployees();
        return;
      }
      setAllowMap((m) => ({ ...m, [emp.id]: v }));
      toast.success(emp.name + ': daily allowance ' + money(v));
    } catch (e) {
      toast.error('Could not save allowance: ' + (e && e.message ? e.message : e));
    }
  };

  const goto = (p) => { setStart(p.start); setEnd(p.end); };
  const chip = (cls, text, title) => (
    <span title={title || ''} className={'inline-block text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-full mr-1 mb-1 ' + cls}>{text}</span>
  );

  return (
    <div className="max-w-7xl mx-auto px-4 lg:px-8 py-10 space-y-6 text-left">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <h1 className="text-2xl font-black text-gray-800 uppercase tracking-tight flex items-center">
          <SafeIcon icon={FiZap} className="mr-3 text-blue-600" /> Live Payroll
        </h1>
        <div className="flex gap-3">
          <button onClick={loadPeriod} className="bg-gray-100 text-gray-600 px-5 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] hover:bg-gray-200 flex items-center">
            <SafeIcon icon={FiRefreshCw} className="mr-2" /> Refresh
          </button>
          <button onClick={() => window.print()} className="bg-gray-100 text-gray-600 px-5 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] hover:bg-gray-200 flex items-center">
            <SafeIcon icon={FiPrinter} className="mr-2" /> Print
          </button>
          <button
            disabled={busy || !ready.length}
            onClick={() => approve(ready)}
            className="bg-blue-600 text-white px-6 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] shadow-lg hover:bg-blue-700 disabled:opacity-40 flex items-center"
          >
            <SafeIcon icon={FiCheckCircle} className="mr-2" /> Approve all ready ({ready.length})
          </button>
        </div>
      </div>

      <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-6 flex flex-wrap items-end gap-4 no-print">
        <button onClick={() => goto(shiftPeriod(start, -1))} className="p-3 bg-gray-100 rounded-2xl hover:bg-gray-200"><SafeIcon icon={FiChevronLeft} /></button>
        <div>
          <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">From</label>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="px-4 py-3 border-2 border-gray-100 rounded-2xl font-bold text-sm" />
        </div>
        <div>
          <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">To (payday)</label>
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="px-4 py-3 border-2 border-gray-100 rounded-2xl font-bold text-sm" />
        </div>
        <button onClick={() => goto(shiftPeriod(start, 1))} className="p-3 bg-gray-100 rounded-2xl hover:bg-gray-200"><SafeIcon icon={FiChevronRight} /></button>
        <button onClick={() => goto(periodFor(todayStr < ANCHOR ? ANCHOR : todayStr))} className="px-4 py-3 bg-blue-50 text-blue-700 rounded-2xl font-black uppercase tracking-widest text-[10px] hover:bg-blue-100">Current period</button>
      </div>

      <div className="text-sm font-bold text-gray-600">
        Period {start} to {end}. Payday {format(parseISO(end), 'EEE d MMM yyyy')} ({paydayText}).
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-5">
          <div className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Ready to approve</div>
          <div className="text-2xl font-black text-gray-800 mt-2">{ready.length} <span className="text-sm text-gray-400">of {rows.length}</span></div>
        </div>
        <div className="bg-blue-600 rounded-[2rem] shadow-xl p-5">
          <div className="text-[10px] font-black text-blue-200 uppercase tracking-widest">Cash needed (ready slips)</div>
          <div className="text-2xl font-black text-white mt-2">{money(cashReady)}</div>
        </div>
        <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-5">
          <div className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Already approved</div>
          <div className="text-2xl font-black text-green-600 mt-2">{approvedCount}</div>
        </div>
        <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 p-5">
          <div className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Attendance alerts</div>
          <div className={'text-2xl font-black mt-2 ' + ((unmarkedTotal + noOutTotal + dupTotal) ? 'text-amber-600' : 'text-green-600')}>{unmarkedTotal + noOutTotal + dupTotal}</div>
          <div className="text-[10px] font-bold text-gray-400 mt-1">{unmarkedTotal} unmarked, {noOutTotal} no check-out, {dupTotal} duplicate</div>
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center text-gray-400 font-bold">Loading...</div>
      ) : (
        <div className="bg-white rounded-[2rem] shadow-xl border border-gray-100 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-orange-500 text-white text-[10px] font-black uppercase tracking-widest">
                <th className="px-4 py-4 text-left">Employee</th>
                <th className="px-3 py-4 text-right">Days</th>
                <th className="px-3 py-4 text-right">Basic</th>
                <th className="px-3 py-4 text-right">Holiday</th>
                <th className="px-3 py-4 text-right">OT</th>
                <th className="px-3 py-4 text-right">Allow.</th>
                <th className="px-3 py-4 text-right">Late/UT</th>
                <th className="px-3 py-4 text-right">Liabilities</th>
                <th className="px-3 py-4 text-right bg-orange-700">Net</th>
                <th className="px-3 py-4 text-left">Status</th>
                <th className="px-3 py-4 text-right no-print">Allow./day</th>
                <th className="px-3 py-4 text-center no-print"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.emp.id} className="border-b border-gray-50 align-top">
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="font-bold text-gray-800">{r.emp.name}</div>
                    <div className="text-[10px] text-gray-400 font-bold">{r.emp.employee_type} · {money(r.slip.daily)}/day</div>
                  </td>
                  <td className="px-3 py-3 text-right">{r.slip.days}</td>
                  <td className="px-3 py-3 text-right">{money(r.slip.basic)}</td>
                  <td className="px-3 py-3 text-right">{money(r.slip.reg + r.slip.spec)}</td>
                  <td className="px-3 py-3 text-right">{money(r.slip.ot)}</td>
                  <td className="px-3 py-3 text-right">{money(r.slip.allow)}</td>
                  <td className="px-3 py-3 text-right text-red-600">{money(r.slip.lateDed + r.slip.utDed)}</td>
                  <td className="px-3 py-3 text-right text-red-600">{money(r.slip.liab)}</td>
                  <td className="px-3 py-3 text-right font-black text-gray-900">{money(r.slip.net)}</td>
                  <td className="px-3 py-3" style={{ minWidth: 200 }}>
                    {r.exact && chip('bg-green-100 text-green-700', 'Approved')}
                    {r.exact && Math.abs(r.diff) > 0.01 && chip('bg-amber-100 text-amber-700', 'Live differs ' + money(r.diff), 'Saved net ' + money(r.exact.net_pay) + ' vs live ' + money(r.slip.net))}
                    {r.overlap && chip('bg-amber-100 text-amber-700', 'Overlaps saved slip', r.overlap.pay_period)}
                    {!r.exact && !r.overlap && !r.hasData && chip('bg-gray-100 text-gray-500', 'No attendance')}
                    {!r.exact && !r.overlap && r.hasData && !r.gaps.dup.length && chip('bg-blue-100 text-blue-700', 'Draft')}
                    {r.gaps.dup.length > 0 && chip('bg-red-100 text-red-700', 'Duplicate attendance', r.gaps.dup.join(', '))}
                    {r.gaps.unmarked.length > 0 && chip('bg-amber-100 text-amber-700', r.gaps.unmarked.length + ' unmarked', r.gaps.unmarked.join(', '))}
                    {r.gaps.noOut.length > 0 && chip('bg-amber-100 text-amber-700', r.gaps.noOut.length + ' no check-out', r.gaps.noOut.join(', '))}
                  </td>
                  <td className="px-3 py-3 text-right no-print">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      key={r.emp.id + ':' + (allowMap[r.emp.id] || 0)}
                      defaultValue={allowMap[r.emp.id] || 0}
                      onBlur={(e) => saveAllowance(r.emp, e.target.value)}
                      className="w-20 px-2 py-2 border-2 border-gray-100 rounded-xl font-bold text-sm text-right"
                    />
                  </td>
                  <td className="px-3 py-3 text-center no-print">
                    {!r.blocked && (
                      <button disabled={busy} onClick={() => approve([r])} className="px-4 py-2 bg-blue-600 text-white rounded-xl font-black uppercase tracking-widest text-[9px] hover:bg-blue-700 disabled:opacity-40">Approve</button>
                    )}
                  </td>
                </tr>
              ))}
              <tr className="bg-gray-50 font-black">
                <td className="px-4 py-4" colSpan={8}>TOTAL NOT YET APPROVED</td>
                <td className="px-3 py-4 text-right text-blue-700">{money(totalNet)}</td>
                <td colSpan={3}></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <div className="text-xs text-gray-500 space-y-1">
        <p>Drafts are calculated live from attendance and are not saved until approved. Approving saves the same payslip record the Financial Blueprint form creates, and marks the employee's pending liabilities as processed.</p>
        <p>SSS, PhilHealth and Pag-IBIG are left at zero. Allowance is the daily amount x days worked. Employees with duplicate attendance cannot be approved until it is fixed. Days with no attendance at all are flagged as unmarked.</p>
        <p>Payroll period dates can be changed above. For a period that already has saved slips, the Approved tag shows how the live figure compares with the saved one.</p>
      </div>
    </div>
  );
};

export default LivePayroll;
