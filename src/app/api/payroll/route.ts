import { getDbForRequest } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

// GET: List all payroll runs with items
export async function GET(request: NextRequest) {
  const db = getDbForRequest(request)
  try {
    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month');
    const year = searchParams.get('year');
    const status = searchParams.get('status');
    const payrollType = searchParams.get('payrollType');

    const where: any = {};
    if (month) where.month = parseInt(month);
    if (year) where.year = parseInt(year);
    if (status) where.status = status;
    if (payrollType) where.payrollType = payrollType;

    const payrollRuns = await db.payrollRun.findMany({
      where,
      include: {
        // Lean projection — only the fields the payroll screens actually render.
        // Critically excludes the large `details` JSON (stores per-employee import
        // rawData) and unused decimal columns, which bloated every list load.
        PayrollItem: {
          select: {
            id: true,
            employeeId: true,
            workingDays: true,
            presentDays: true,
            basicSalary: true,
            grossEarning: true,
            grossEarnWages: true,
            totalNonComplianceAmount: true,
            totalDeduction: true,
            netPay: true,
            status: true,
            payslipGenerated: true,
            Employee: {
              select: {
                employeeCode: true,
                firstName: true,
                middleName: true,
                lastName: true,
                Department: { select: { name: true } },
                Designation: { select: { name: true } },
              },
            },
          },
          orderBy: { Employee: { employeeCode: 'asc' } },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    return NextResponse.json({ success: true, data: payrollRuns })
  } catch (error) {
    console.error('Error fetching payroll:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to fetch payroll records' },
      { status: 500 }
    )
  }
}

// POST: Create payroll run
export async function POST(request: NextRequest) {
  const db = getDbForRequest(request)
  try {
    const body = await request.json()
    const { name, month, year, status } = body

    if (!name || !month || !year) {
      return NextResponse.json(
        { success: false, error: 'name, month, and year are required' },
        { status: 400 }
      )
    }

    const payrollRun = await db.payrollRun.create({
      data: {
        name,
        month: parseInt(month),
        year: parseInt(year),
        status: status || 'draft',
        updatedAt: new Date(),
      },
    })

    return NextResponse.json({ success: true, data: payrollRun }, { status: 201 })
  } catch (error) {
    console.error('Error creating payroll run:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to create payroll run' },
      { status: 500 }
    )
  }
}

// PUT: Update payroll run by id
export async function PUT(request: NextRequest) {
  const db = getDbForRequest(request)
  try {
    const body = await request.json()
    const { id, ...data } = body

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'id is required' },
        { status: 400 }
      )
    }

    const existing = await db.payrollRun.findUnique({ where: { id } })
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Payroll run not found' },
        { status: 404 }
      )
    }

    const payrollRun = await db.payrollRun.update({
      where: { id },
      data,
    })

    return NextResponse.json({ success: true, data: payrollRun })
  } catch (error) {
    console.error('Error updating payroll run:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to update payroll run' },
      { status: 500 }
    )
  }
}

// DELETE: Delete payroll run by id
export async function DELETE(request: NextRequest) {
  const db = getDbForRequest(request)
  try {
    const body = await request.json()
    const { id } = body

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'id is required' },
        { status: 400 }
      )
    }

    const existing = await db.payrollRun.findUnique({ where: { id } })
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Payroll run not found' },
        { status: 404 }
      )
    }

    // PayrollItem has no onDelete: Cascade, so remove child items first
    await db.$transaction([
      db.payrollItem.deleteMany({ where: { payrollRunId: id } }),
      db.payrollRun.delete({ where: { id } }),
    ])

    return NextResponse.json({ success: true, data: { id } })
  } catch (error) {
    console.error('Error deleting payroll run:', error)
    return NextResponse.json(
      { success: false, error: 'Failed to delete payroll run' },
      { status: 500 }
    )
  }
}
