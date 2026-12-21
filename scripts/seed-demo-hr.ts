// Fills the HR side of a demo database: the tables seed.ts and seed-demo-data.ts
// leave empty (employees, shifts, attendance, leave, payroll, requests,
// recruitment, onboarding, exit, training, notices) plus HO-to-site fund
// transfers. Demo databases only.
//
//   DATABASE_URL=<...>/erp_mockdemo npx tsx scripts/seed-demo-hr.ts
//   ... npx tsx scripts/seed-demo-hr.ts --transfers-only   # fund transfers alone
//
// Employees 1-6 reuse the ids and emails of the test logins in .env (TE001-TE003,
// accountant, store incharge, site incharge), so those logins find their own
// employee record when the tenant points at this database.
import { PrismaClient } from '@prisma/client'

const db: any = new PrismaClient()
const now = new Date()
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(0, 0, 0, 0); return d }
// An IST wall-clock time on a given day, stored as the matching UTC instant.
const ist = (d: Date, hh: number, mm: number) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm) - 330 * 60000)
const pick = <T,>(a: T[], i: number) => a[i % a.length]
const u = { updatedAt: now }

async function main() {
  const [{ name }] = await db.$queryRawUnsafe('select current_database() as name')
  if (!String(name).endsWith('mockdemo')) throw new Error(`Refusing to seed "${name}": this script only runs on a *mockdemo database`)
  if (await db.employee.count()) throw new Error('HR demo data is already loaded (Employee has rows)')

  // ── Organisation ────────────────────────────────────────────────────
  const branchNames = ['Head Office Mumbai', 'TPP Adani Godda', 'TPP NTPC Barh', 'BALCO Smelter Korba']
  const branches: any[] = []
  for (const [i, n] of branchNames.entries()) {
    branches.push(await db.branch.upsert({ where: { name: n }, update: {}, create: { name: n, address: i ? `Site Code: SITE-00${[0, 1, 2, 4][i]}` : 'Andheri East, Mumbai' } }))
  }
  const depts: Record<string, any> = {}
  for (const [n, code] of [['Project Execution', 'DEPT-PE'], ['Accounts', 'DEPT-AC'], ['Stores', 'DEPT-ST'], ['HR & Admin', 'DEPT-HR'], ['Safety', 'DEPT-SF']]) {
    depts[n] = (await db.department.findFirst({ where: { name: n } })) ?? await db.department.create({ data: { name: n, code } })
  }
  const desigNames = ['Site Engineer', 'Supervisor', 'Technician', 'Accountant', 'Store Incharge', 'Site Incharge', 'HR Executive', 'Electrician', 'Safety Officer', 'Project Manager', 'Fitter', 'Helper']
  const desig: Record<string, any> = {}
  for (const n of desigNames) desig[n] = await db.designation.upsert({ where: { name: n }, update: {}, create: { name: n } })
  await db.subDesignation.createMany({ data: [
    { name: 'Electrical', designationId: desig['Site Engineer'].id },
    { name: 'Mechanical', designationId: desig['Site Engineer'].id },
    { name: 'HT Electrician', designationId: desig['Electrician'].id },
  ] })
  const grades: any[] = []
  for (const [i, [n, min, max]] of ([['Staff', 15000, 30000], ['Senior Staff', 30000, 50000], ['Officer', 50000, 80000], ['Manager', 80000, 150000]] as const).entries()) {
    grades.push(await db.grade.create({ data: { name: n, code: `G${i + 1}`, level: i + 1, minSalary: min, maxSalary: max, description: `${n} grade`, ...u } }))
  }

  // ── Employees ───────────────────────────────────────────────────────
  // [id, code, first, last, email, branch idx, dept, designation, gross, gender, joined days ago]
  const people: [number, string, string, string, string | null, number, string, string, number, string, number][] = [
    [1, 'TE001', 'Ravi', 'Kumar', 'te001.test@voltcore.in', 1, 'Project Execution', 'Site Engineer', 42000, 'Male', 900],
    [2, 'TE002', 'Priya', 'Sharma', 'te002.test@voltcore.in', 2, 'Project Execution', 'Supervisor', 32000, 'Female', 640],
    [3, 'TE003', 'Amit', 'Verma', 'te003.test@voltcore.in', 3, 'Project Execution', 'Technician', 24000, 'Male', 420],
    [4, 'AC001', 'Suresh', 'Iyer', 'accountant@voltcore.in', 0, 'Accounts', 'Accountant', 55000, 'Male', 1500],
    [5, 'SI001', 'Manoj', 'Yadav', 'store.incharge@voltcore.in', 3, 'Stores', 'Store Incharge', 36000, 'Male', 1100],
    [6, 'SC001', 'Deepak', 'Singh', 'site.incharge@voltcore.in', 3, 'Project Execution', 'Site Incharge', 60000, 'Male', 1300],
    [7, 'EMP007', 'Anjali', 'Desai', 'anjali.desai@demo.voltcore.in', 0, 'HR & Admin', 'HR Executive', 45000, 'Female', 800],
    [8, 'EMP008', 'Rajesh', 'Patil', 'rajesh.patil@demo.voltcore.in', 0, 'Project Execution', 'Project Manager', 120000, 'Male', 2200],
    [9, 'EMP009', 'Sunil', 'Mahto', null, 1, 'Project Execution', 'Electrician', 21000, 'Male', 380],
    [10, 'EMP010', 'Kavita', 'Rao', 'kavita.rao@demo.voltcore.in', 2, 'Safety', 'Safety Officer', 48000, 'Female', 700],
    [11, 'EMP011', 'Imran', 'Shaikh', null, 1, 'Project Execution', 'Fitter', 19000, 'Male', 260],
    [12, 'EMP012', 'Vikram', 'Chauhan', 'vikram.chauhan@demo.voltcore.in', 2, 'Project Execution', 'Site Engineer', 46000, 'Male', 520],
    [13, 'EMP013', 'Pooja', 'Nair', 'pooja.nair@demo.voltcore.in', 0, 'Accounts', 'Accountant', 40000, 'Female', 450],
    [14, 'EMP014', 'Ramesh', 'Oraon', null, 3, 'Project Execution', 'Helper', 14000, 'Male', 200],
    [15, 'EMP015', 'Santosh', 'Gupta', null, 2, 'Stores', 'Store Incharge', 30000, 'Male', 610],
    [16, 'EMP016', 'Neha', 'Joshi', 'neha.joshi@demo.voltcore.in', 0, 'HR & Admin', 'HR Executive', 38000, 'Female', 35],
    [17, 'EMP017', 'Arjun', 'Reddy', null, 3, 'Project Execution', 'Electrician', 23000, 'Male', 20],
    [18, 'EMP018', 'Farhan', 'Ali', null, 1, 'Project Execution', 'Technician', 22000, 'Male', 980],
  ]
  const emps: any[] = []
  for (const [id, code, first, last, email, b, dept, des, gross, gender, joined] of people) {
    emps.push(await db.employee.create({ data: {
      id, employeeCode: code, firstName: first, lastName: last, email, gender,
      phone: `+91-98${String(10000000 + id * 137731).slice(0, 8)}`,
      dateOfBirth: new Date(1985 + (id % 12), id % 12, 1 + id), maritalStatus: id % 3 ? 'Married' : 'Single',
      currentCity: branches[b].name.split(' ').pop(), currentState: ['Maharashtra', 'Jharkhand', 'Bihar', 'Chhattisgarh'][b],
      departmentId: depts[dept].id, designationId: desig[des].id, branchId: branches[b].id,
      gradeId: grades[gross >= 80000 ? 3 : gross >= 50000 ? 2 : gross >= 30000 ? 1 : 0].id,
      reportingManagerId: id === 8 ? null : undefined,
      dateOfJoining: day(joined), employmentType: gross < 25000 ? 'non_fixed' : 'fixed', otType: id % 4 === 0 ? 2 : 1,
      employmentStatus: 'active', monthlyGrossSalary: gross,
      panNumber: `ABCPK${String(1000 + id)}Q`, uanNumber: `1009${String(id).padStart(8, '0')}`,
      bankName: pick(['State Bank of India', 'HDFC Bank', 'ICICI Bank'], id), bankAccount: `3000${String(id).padStart(8, '0')}`, bankIfsc: pick(['SBIN0001234', 'HDFC0000456', 'ICIC0000789'], id),
      fatherName: `${pick(['Ramesh', 'Mohan', 'Suresh', 'Prakash'], id)} ${last}`,
      emergencyContactName: `${pick(['Sunita', 'Geeta', 'Rekha'], id)} ${last}`, emergencyContactRelation: 'Spouse', emergencyContactPhone: '+91-9800000000',
      ...u,
    } }))
  }
  // Explicit ids: move the sequence past them so the app's next insert does not collide.
  await db.$executeRawUnsafe(`select setval(pg_get_serial_sequence('"Employee"','id'), (select max(id) from "Employee"))`)
  await db.employee.updateMany({ where: { id: { not: 8 } }, data: { reportingManagerId: 8 } })

  // ── Shifts, rules, holidays ─────────────────────────────────────────
  const general = await db.shift.create({ data: { name: 'General Shift', type: 'fixed', startTime: '09:00', endTime: '18:00', breakMinutes: 60, graceMinutes: 15, weekOffDays: [0], ...u } })
  const night = await db.shift.create({ data: { name: 'Night Shift', type: 'fixed', startTime: '21:00', endTime: '06:00', crossesMidnight: true, breakMinutes: 30, graceMinutes: 10, weekOffDays: [0], ...u } })
  await db.shift.create({ data: { name: 'Site Rotational', type: 'rotational', startTime: '07:00', endTime: '15:00', breakMinutes: 30, graceMinutes: 10, weekOffDays: [0], ...u } })
  for (const e of emps) {
    await db.shiftAssignment.create({ data: { employeeId: e.id, shiftId: [11, 14].includes(e.id) ? night.id : general.id, effectiveFrom: day(120), ...u } })
  }
  await db.attendanceRule.createMany({ data: [
    { name: 'Late mark after grace', ruleType: 'late', gracePeriodMinutes: 15, lateMarkAfterMinutes: 15, halfDayAfterMinutes: 120, absentAfterMinutes: 240, fineAmount: 50, fineType: 'fixed', maxFinePerDay: 200, applyToShiftId: general.id, ...u },
    { name: 'Night shift lateness', ruleType: 'late', gracePeriodMinutes: 10, lateMarkAfterMinutes: 10, halfDayAfterMinutes: 90, fineType: 'per_minute', finePerMinute: 2, maxFinePerDay: 150, applyToShiftId: night.id, ...u },
  ] })
  const holidays: [string, string, string][] = [
    ['Independence Day', '2026-08-15', 'national'], ['Gandhi Jayanti', '2026-10-02', 'national'], ['Dussehra', '2026-10-20', 'public'],
    ['Diwali', '2026-11-08', 'public'], ['Chhath Puja', '2026-11-15', 'regional'], ['Christmas', '2026-12-25', 'public'],
    ['New Year', '2027-01-01', 'optional'], ['Republic Day', '2027-01-26', 'national'], ['Holi', '2027-03-22', 'public'],
  ]
  await db.holiday.createMany({ data: holidays.map(([n, d, type]) => ({
    name: n, date: new Date(d), type, isRecurring: type === 'national', description: `${n} holiday`,
    branchId: n === 'Chhath Puja' ? branches[2].id : null, applicableTo: n === 'Chhath Puja' ? 'branch' : 'all', ...u,
  })) })

  // ── Attendance: last 30 days, Sundays off ───────────────────────────
  const logs: any[] = []
  for (const e of emps) {
    for (let n = 30; n >= 1; n--) {
      const d = day(n)
      if (d.getDay() === 0 || d < e.dateOfJoining) continue
      const r = (e.id * 31 + n * 17) % 20
      if (r === 0) { logs.push({ employeeId: e.id, logDate: d, status: 'absent', source: 'manual', ...u }); continue }
      const late = r <= 3 ? 20 + r * 10 : 0
      const half = r === 4
      logs.push({
        employeeId: e.id, logDate: d, status: half ? 'half_day' : late ? 'late' : 'present',
        punchIn: ist(d, 8, 50 + (r % 8) + late), punchOut: ist(d, half ? 13 : 18, 5 + (r % 40)),
        lateMinutes: late, fineAmount: late ? 50 : 0, source: n % 3 ? 'biometric' : 'manual', ...u,
      })
    }
  }
  await db.attendanceLog.createMany({ data: logs })

  // ── Leave ───────────────────────────────────────────────────────────
  await db.leavePolicy.createMany({ data: [
    { name: 'Casual Leave', code: 'CL', leaveType: 'Casual', annualQuota: 12, minDaysNotice: 1, maxConsecutiveDays: 3, ...u },
    { name: 'Sick Leave', code: 'SL', leaveType: 'Sick', annualQuota: 12, maxConsecutiveDays: 7, requiresDocument: true, ...u },
    { name: 'Earned Leave', code: 'EL', leaveType: 'Earned', annualQuota: 15, carryForward: true, maxCarryForward: 30, encashable: true, maxEncashment: 15, minDaysNotice: 7, applicableAfterMonths: 6, earnedLeaveAccrualMethod: 'monthly', earnedLeaveAccrualRate: 1.25, earnedLeaveMaxAccumulation: 45, ...u },
    { name: 'Maternity Leave', code: 'ML', leaveType: 'Maternity', annualQuota: 182, applicableGender: 'female', applicableAfterMonths: 3, requiresDocument: true, ...u },
  ] })
  const leaves: [number, string, number, number, string, string][] = [
    [1, 'Casual', -5, 1, 'pending', 'Family function'], [2, 'Sick', 12, 2, 'approved', 'Fever'], [3, 'Casual', 20, 1, 'rejected', 'Personal work'],
    [9, 'Earned', -12, 4, 'pending', 'Going to native place'], [10, 'Casual', 8, 1, 'approved', 'Bank work'], [12, 'Sick', 3, 1, 'approved', 'Doctor visit'],
    [13, 'Earned', 40, 5, 'approved', 'Vacation'], [15, 'Casual', -2, 2, 'pending', 'Child school admission'], [18, 'Sick', 25, 3, 'approved', 'Viral infection'],
    [4, 'Casual', -9, 1, 'pending', 'Personal'], [7, 'Earned', 60, 3, 'approved', 'Travel'], [11, 'Casual', 15, 1, 'rejected', 'Short notice during shutdown'],
  ]
  for (const [emp, type, start, days, status, reason] of leaves) {
    const from = day(start), to = day(start - days + 1)
    await db.leaveRequest.create({ data: {
      employeeId: emp, leaveType: type, fromDate: from, toDate: to, days, reason, status,
      appliedDate: day(start + 3), stepEnteredAt: day(start + 3),
      ...(status === 'approved' ? { approvedBy: 8, approvedDate: day(start + 2) } : {}),
      ...(status === 'rejected' ? { rejectedBy: 8, rejectedDate: day(start + 2), rejectionReason: 'Site work cannot be covered on these dates', rejectedAtStep: 1, rejectedByRoleName: 'Project Manager' } : {}),
      ...u,
    } })
  }

  // ── Salary structure & payroll ──────────────────────────────────────
  const comps: Record<string, any> = {}
  for (const [i, [code, n, type, calc, formula]] of ([
    ['BASIC', 'Basic', 'earning', 'percentage', 'gross * 0.5'], ['HRA', 'House Rent Allowance', 'earning', 'percentage', 'basic * 0.4'],
    ['CONV', 'Conveyance', 'earning', 'fixed', null], ['SPL', 'Special Allowance', 'earning', 'formula', 'gross - basic - hra - conv'],
    ['PF', 'Provident Fund', 'deduction', 'percentage', 'basic * 0.12'], ['ESI', 'ESI', 'deduction', 'percentage', 'gross * 0.0075'],
    ['PT', 'Professional Tax', 'deduction', 'fixed', null],
  ] as const).entries()) {
    comps[code] = await db.salaryComponent.create({ data: { code, name: n, type, calculationType: calc, formula, defaultValue: code === 'CONV' ? 1600 : code === 'PT' ? 200 : 0, isTaxable: type === 'earning', affectsGross: type === 'earning', displayOrder: i, ...u } })
  }
  const structure = await db.salaryStructure.create({ data: { name: 'Standard Site Staff', description: 'Basic 50%, HRA 40% of basic, statutory deductions', ...u } })
  await db.salaryStructure.create({ data: { name: 'Contract Workmen', description: 'Daily-wage workmen, OT eligible', ...u } })
  await db.salaryStructureItem.createMany({ data: Object.values(comps).map((c: any) => ({ salaryStructureId: structure.id, componentId: c.id, fixedAmount: c.defaultValue, formula: c.formula })) })
  for (const e of emps) await db.salaryStructureAssignment.create({ data: { employeeId: e.id, salaryStructureId: structure.id, effectiveFrom: e.dateOfJoining, baseSalary: e.monthlyGrossSalary, ...u } })

  const months = [2, 1].map(back => { const d = new Date(now.getFullYear(), now.getMonth() - back, 1); return { month: d.getMonth() + 1, year: d.getFullYear(), label: d.toLocaleString('en-US', { month: 'long' }) } })
  for (const [mi, m] of months.entries()) {
    const run = await db.payrollRun.create({ data: { name: `Payroll - ${m.label} ${m.year}`, month: m.month, year: m.year, payrollType: 'non-compliance', status: mi === 0 ? 'completed' : 'draft', processedAt: mi === 0 ? day(15) : null, ...u } })
    let tg = 0, tn = 0, count = 0
    for (const e of emps) {
      if (e.dateOfJoining > new Date(m.year, m.month - 1, 28)) continue
      const g = Number(e.monthlyGrossSalary), lop = (e.id + mi) % 7 === 0 ? 1 : 0
      const basic = Math.round(g * 0.5), hra = Math.round(basic * 0.4), conv = 1600, spl = g - basic - hra - conv
      const lopDed = Math.round((g / 26) * lop), ot = e.employmentType === 'non_fixed' ? (e.id % 5) * 4 : 0
      const otAmt = Math.round((g / 26 / 8) * ot * e.otType)
      const gross = g - lopDed + otAmt
      const pf = Math.round(Math.min(basic, 15000) * 0.12), esi = gross <= 21000 ? Math.round(gross * 0.0075) : 0, pt = 200
      const adv = e.id === 9 ? 2000 : 0
      const ded = pf + esi + pt + adv, net = gross - ded
      await db.payrollItem.create({ data: {
        payrollRunId: run.id, employeeId: e.id, workingDays: 26, presentDays: 26 - lop, lopDays: lop, otHours: ot,
        basicSalary: basic, basicWagesPerDay: Math.round(basic / 26), hra, conveyanceAllowance: conv, specialAllowance: spl, otAmount: otAmt,
        grossEarning: gross, grossEarnWages: gross, pfDeduction: pf, esiDeduction: esi, ptDeduction: pt, lopDeduction: lopDed, otherDeductions: adv,
        totalDeduction: ded, netPay: net, status: mi === 0 ? 'paid' : 'pending', payslipGenerated: mi === 0,
      } })
      tg += gross; tn += net; count++
    }
    await db.payrollRun.update({ where: { id: run.id }, data: { totalEmployees: count, totalGross: tg, totalNet: tn } })
  }

  // ── Requests & tours ────────────────────────────────────────────────
  for (const [emp, type, subject, desc, amount, status] of [
    [3, 'advance_payment', 'Salary advance', 'Advance for house rent deposit', 15000, 'pending'],
    [9, 'advance_payment', 'Advance for medical expenses', 'Mother hospitalised', 10000, 'approved'],
    [1, 'general', 'Safety shoes replacement', 'Current pair damaged at site', null, 'pending'],
    [12, 'general', 'Laptop repair', 'Screen flickering', null, 'approved'],
    [14, 'advance_payment', 'Festival advance', 'Chhath puja', 5000, 'rejected'],
  ] as const) {
    await db.employeeRequest.create({ data: {
      employeeId: emp, requestType: type, subject, description: desc, amount, status,
      ...(status === 'approved' ? { approvedBy: 8, approvedDate: day(3), approvedAmount: amount } : {}),
      ...(status === 'rejected' ? { rejectedBy: 8, rejectedDate: day(2), rejectionNote: 'Advance already outstanding', rejectedAtStep: 1, rejectedByRoleName: 'Project Manager' } : {}),
      ...u,
    } })
  }
  for (const [emp, start, days, dest, purpose, status] of [
    [1, -3, 3, 'NTPC Barh', 'Commissioning support', 'pending'], [8, 10, 2, 'BALCO Korba', 'Client review meeting', 'approved'],
    [10, 18, 2, 'Adani Godda', 'Safety audit', 'approved'], [12, -7, 4, 'Mumbai HO', 'Training programme', 'pending'],
  ] as const) {
    await db.tourRequest.create({ data: {
      employeeId: emp, fromDate: day(start), toDate: day(start - days + 1), days, destination: dest, purpose, status,
      ...(status === 'approved' ? { approvedBy: 8, approvedDate: day(start + 2) } : {}), ...u,
    } })
  }

  // ── Recruitment ─────────────────────────────────────────────────────
  await db.jobOpening.createMany({ data: [
    { position: 'Site Engineer - Electrical', designationId: desig['Site Engineer'].id, site: 'TPP Adani Godda', openings: 2, applications: 14, priority: 'High', status: 'Open', ...u },
    { position: 'HT Electrician', designationId: desig['Electrician'].id, site: 'BALCO Smelter Korba', openings: 5, applications: 31, priority: 'Urgent', status: 'Shortlisting', ...u },
    { position: 'Safety Officer', designationId: desig['Safety Officer'].id, site: 'TPP NTPC Barh', openings: 1, applications: 8, priority: 'Medium', status: 'Open', ...u },
    { position: 'Accountant', designationId: desig['Accountant'].id, site: 'Head Office Mumbai', openings: 1, applications: 22, priority: 'Low', status: 'Filled', ...u },
    { position: 'Fitter', designationId: desig['Fitter'].id, site: 'TPP Adani Godda', openings: 4, applications: 3, priority: 'Medium', status: 'On Hold', ...u },
  ] })

  // ── Onboarding ──────────────────────────────────────────────────────
  const template = await db.checklistTemplate.create({ data: { name: 'Standard Onboarding', description: 'Joining formalities for all staff', ...u } })
  const taskDefs = [
    ['Collect ID and address proof', 'hr', 0, true], ['Issue appointment letter', 'hr', 1, false], ['PF / ESI registration', 'hr', 3, false],
    ['Issue PPE kit and safety induction', 'manager', 1, false], ['Create ERP login', 'it', 2, false], ['Bank account details', 'employee', 2, true],
  ] as const
  const ttasks: any[] = []
  for (const [i, [title, role, off, doc]] of taskDefs.entries()) {
    ttasks.push(await db.checklistTemplateTask.create({ data: { templateId: template.id, title, assignedRole: role, dueDayOffset: off, requiresDocument: doc, documentNecessary: doc, order: i } }))
  }
  await db.checklistTemplate.create({ data: { name: 'Site Workmen Onboarding', description: 'Gate pass, medical and induction for site workmen', designationId: desig['Helper'].id, ...u } })
  for (const [empId, doneCount] of [[16, 4], [17, 1]]) {
    const e = emps.find(x => x.id === empId)
    const cl = await db.onboardingChecklist.create({ data: { employeeId: empId, templateId: template.id, status: 'in_progress', startedAt: e.dateOfJoining, ...u } })
    for (const [i, t] of ttasks.entries()) {
      const done = i < doneCount
      await db.onboardingTask.create({ data: {
        checklistId: cl.id, templateTaskId: t.id, status: done ? 'completed' : 'pending',
        completedBy: done ? 7 : null, completedAt: done ? new Date(e.dateOfJoining.getTime() + (i + 1) * 86400000) : null,
        dueDate: new Date(e.dateOfJoining.getTime() + t.dueDayOffset * 86400000),
      } })
    }
  }

  // ── Exit ────────────────────────────────────────────────────────────
  const r1 = await db.resignation.create({ data: { employeeId: 18, reason: 'Moving back to home town', requestedLwd: day(-20), calculatedLwd: day(-20), noticePeriodDays: 30, status: 'approved', currentStep: 2, managerApprovedAt: day(8), hrApprovedAt: day(7), submittedAt: day(10), ...u } })
  for (const [dept, status] of [['IT', 'cleared'], ['Finance', 'cleared'], ['Stores', 'pending'], ['HR', 'pending']]) {
    await db.exitClearance.create({ data: { resignationId: r1.id, department: dept, status, ...(status === 'cleared' ? { clearedBy: 7, clearedAt: day(4), remarks: 'No dues' } : {}), ...u } })
  }
  await db.exitInterview.create({ data: { resignationId: r1.id, conductedAt: day(3), primaryReason: 'Relocation', cultureFeedback: 'Supportive team at site', managementFeedback: 'Clear instructions', suggestions: 'Better site accommodation', wouldRejoin: true, rating: 4, ...u } })
  await db.resignation.create({ data: { employeeId: 11, reason: 'Better opportunity', requestedLwd: day(-30), noticePeriodDays: 30, status: 'pending', submittedAt: day(1), ...u } })

  // ── Training & certificates ─────────────────────────────────────────
  const fmt = (d: Date) => d.toISOString().slice(0, 10)
  await db.certification.createMany({ data: [
    [1, 'Electrical Supervisor Licence', 'Jharkhand Electrical Licensing Board', 700, -400, 'Valid'],
    [10, 'NEBOSH IGC', 'NEBOSH', 500, -600, 'Valid'],
    [9, 'Wireman Permit', 'Bihar Electrical Inspectorate', 900, 20, 'Expired'],
    [12, 'Working at Height', 'Safety Training Institute', 300, -20, 'Expiring Soon'],
    [3, 'First Aid', 'St John Ambulance', 200, -530, 'Valid'],
    [17, 'HT Electrician Licence', 'CEA', 30, -1800, 'Valid'],
  ].map(([id, n, by, issued, expires, status]) => {
    const e = emps.find(x => x.id === id)
    return { empId: e.employeeCode, employeeName: `${e.firstName} ${e.lastName}`, name: n, issuedBy: by, issueDate: fmt(day(issued as number)), expiryDate: fmt(day(expires as number)), status, ...u }
  }) })
  await db.trainingSession.createMany({ data: [
    { title: 'Electrical Safety & LOTO', site: 'TPP Adani Godda', trainer: 'Kavita Rao', date: fmt(day(20)), duration: '4 hours', attendees: 18, status: 'Completed', ...u },
    { title: 'Working at Height', site: 'BALCO Smelter Korba', trainer: 'External - STI', date: fmt(day(6)), duration: '1 day', attendees: 24, status: 'Completed', ...u },
    { title: 'Fire Fighting Drill', site: 'TPP NTPC Barh', trainer: 'Kavita Rao', date: fmt(day(-4)), duration: '2 hours', attendees: 0, status: 'Scheduled', ...u },
    { title: 'ERP Petty Cash Entry', site: 'Head Office Mumbai', trainer: 'Pooja Nair', date: fmt(day(-10)), duration: '3 hours', attendees: 0, status: 'Scheduled', ...u },
    { title: 'First Aid Refresher', site: 'BALCO Smelter Korba', trainer: 'St John Ambulance', date: fmt(day(45)), duration: '1 day', attendees: 15, status: 'Completed', ...u },
  ] })

  // ── Notices & notifications ─────────────────────────────────────────
  const notices = [
    { title: 'Diwali holiday schedule', body: 'Head Office will remain closed on 8 November. Sites follow the client shutdown plan.', type: 'holiday', isPinned: false, publishedAt: day(50) },
    { title: 'Mandatory PPE at all sites', body: 'Helmets, safety shoes and reflective jackets are compulsory inside the plant boundary. Violations attract a fine.', type: 'policy', isPinned: true, publishedAt: day(12) },
    { title: 'Salary for November credited', body: 'November salary has been credited. Payslips are available under My Payslips.', type: 'general', isPinned: false, publishedAt: day(15) },
    { title: 'Electrical safety training at Godda', body: 'All electricians at TPP Adani Godda must attend the LOTO session.', type: 'general', targetDept: 'Project Execution', isPinned: false, publishedAt: day(22), expiresAt: day(-30) },
  ]
  for (const n of notices) {
    const notice = await db.notice.create({ data: { ...n, createdBy: 7, createdByName: 'Anjali Desai' } })
    await db.noticeRead.createMany({ data: emps.filter(e => (e.id + notice.id) % 3 === 0).map(e => ({ noticeId: notice.id, employeeId: e.id, readAt: day(1) })) })
  }
  await db.notification.createMany({ data: [
    { userId: 0, userEmail: '__admin_broadcast__', title: 'Leave request pending', message: 'Sunil Mahto applied for 4 days Earned Leave.', type: 'info', link: 'leave', entityType: 'leave' },
    { userId: 0, userEmail: '__admin_broadcast__', title: 'Resignation submitted', message: 'Imran Shaikh submitted a resignation.', type: 'warning', link: 'offboarding', entityType: 'request' },
    { userId: 1, userEmail: 'te001.test@voltcore.in', title: 'Leave Approved ✓', message: 'Your Sick leave has been approved.', type: 'success', link: '', entityType: 'leave', isRead: true },
    { userId: 3, userEmail: 'te003.test@voltcore.in', title: 'Request received', message: 'Your salary advance request is awaiting approval.', type: 'info', link: 'my-requests', entityType: 'request' },
  ] })

  await seedTransfers()

  const counts: Record<string, number> = {}
  for (const m of ['employee', 'shift', 'shiftAssignment', 'holiday', 'attendanceLog', 'leavePolicy', 'leaveRequest', 'salaryComponent', 'payrollRun', 'payrollItem', 'employeeRequest', 'tourRequest', 'jobOpening', 'onboardingChecklist', 'resignation', 'certification', 'trainingSession', 'notice', 'finCashTransfer']) counts[m] = await db[m].count()
  console.log('HR demo data loaded:', counts)
}

// HO to site fund allocations, through the app's own logic so the HO and site
// entries are posted exactly as the screens would post them. Only sites with an
// active Site Manager can accept, so allocations go to those books only.
async function seedTransfers() {
  if (await db.finCashTransfer.count()) return console.log('Fund transfers already present, skipped')
  const { createTransfer, acceptTransfer, siteManagersBySite } = await import('../src/lib/cash-transfer')
  const managers = await siteManagersBySite(db)
  const books = (await db.finCashBook.findMany({ where: { kind: 'SITE', status: 'Active' }, include: { site: true }, orderBy: { code: 'asc' } }))
    .filter((b: any) => managers.bySite.get(b.site?.siteCode)?.length || managers.allSites.length)
  if (!books.length) return console.warn('Fund transfers skipped: no site book has a Site Manager')
  const plan: [number, string, boolean, string][] = [[50000, 'CASH', true, 'Monthly site imprest'], [75000, 'UPI', true, 'Shutdown job expenses'], [25000, 'CASH', false, 'Diesel and fuel'], [40000, 'NEFT', false, 'Monthly site imprest']]
  for (const [i, [amount, mode, accept, note]] of plan.entries()) {
    const book = books[i % books.length]
    const acceptor = (managers.bySite.get(book.site.siteCode) ?? managers.allSites).find((e: string) => e !== 'admin@voltcore.in')
    const t = await createTransfer(db, { bookId: book.id, date: day(accept ? 6 : 1), amount, paymentMode: mode, note, actor: 'admin@voltcore.in' })
    if (accept && acceptor) await acceptTransfer(db, t.id, acceptor)
  }
  console.log('Fund transfers:', await db.finCashTransfer.groupBy({ by: ['status'], _count: true }))
}

const run = process.argv.includes('--transfers-only')
  ? async () => {
      const [{ name }] = await db.$queryRawUnsafe('select current_database() as name')
      if (!String(name).endsWith('mockdemo')) throw new Error(`Refusing to seed "${name}": this script only runs on a *mockdemo database`)
      await seedTransfers()
    }
  : main
run().catch(e => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
