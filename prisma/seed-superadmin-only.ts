/**
 * Minimal seed script for superadmin database only.
 * Creates the superadmin login account.
 * Everything else (tenants, users, etc.) is managed through the superadmin UI.
 * 
 * Set SUPERADMIN_PASSWORD in .env first (at least 12 characters).
 * Run: bun run db:seed
 */

import { PrismaClient as SuperAdminClient } from '@prisma/superadmin-client'
import bcrypt from 'bcryptjs'

const superadminDb = new SuperAdminClient({
  datasources: { db: { url: process.env.SUPERADMIN_DATABASE_URL } },
})

async function main() {
  console.log('🌱 Seeding superadmin database...\n')

  // Create the superadmin login account
  const superAdminEmail = 'admin@techpioneerhub.in'
  const superAdminPassword = process.env.SUPERADMIN_PASSWORD || ''

  const existingSA = await superadminDb.superAdminUser.findUnique({
    where: { email: superAdminEmail },
  })

  if (!existingSA) {
    if (superAdminPassword.length < 12) {
      throw new Error('Set SUPERADMIN_PASSWORD (at least 12 characters) in .env before creating the superadmin login.')
    }
    const hash = await bcrypt.hash(superAdminPassword, 12)
    await superadminDb.superAdminUser.create({
      data: {
        email: superAdminEmail,
        password: hash,
        name: 'Super Admin',
        isActive: true,
      },
    })
    console.log('✅ SuperAdmin account created')
    console.log(`   Email:    ${superAdminEmail}`)
    console.log('   Password: SUPERADMIN_PASSWORD from .env')
  } else {
    console.log('ℹ️  SuperAdmin account already exists (password not changed)')
    console.log(`   Email:    ${superAdminEmail}`)
  }

  console.log('\n🎉 Seed complete!')
  console.log('\n📋 Next steps:')
  console.log('   1. Login at /superadmin with the credentials above')
  console.log('   2. Create tenants (companies) from the superadmin dashboard')
  console.log('   3. Create users for each tenant')
  console.log('   4. Assign roles and modules to users')
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await superadminDb.$disconnect()
  })
