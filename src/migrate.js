// bun src/migrate.js up|status
// Files in migrations/ run once, in name order, each in its own transaction.
import { readdirSync } from 'node:fs'
import { loadConfig } from './config.js'

const DIR = new URL('../migrations/', import.meta.url).pathname

export async function migrate(sql, { log = console.log } = {}) {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  const applied = []
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`
  for (const name of files) {
    // The lock makes it safe to run from several processes at once.
    const ran = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727275)`
      const [done] = await tx`select 1 as ok from schema_migrations where name = ${name}`
      if (done) return false
      try {
        await tx.unsafe(await Bun.file(DIR + name).text())
      } catch (error) {
        throw new Error(`Migration ${name} failed: ${error.message}`, { cause: error })
      }
      await tx`insert into schema_migrations (name) values (${name})`
      return true
    })
    if (ran) { applied.push(name); log(`applied ${name}`) }
  }
  if (!applied.length) log('nothing to apply')
  return applied
}

export async function status(sql) {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  const rows = await sql`select name from schema_migrations`.catch(() => [])
  const done = new Set(rows.map((r) => r.name))
  return files.map((name) => ({ name, applied: done.has(name) }))
}

if (import.meta.main) {
  const sql = new Bun.SQL(loadConfig().databaseUrl)
  try {
    if (process.argv[2] === 'status') for (const m of await status(sql)) console.log(`${m.applied ? '[x]' : '[ ]'} ${m.name}`)
    else await migrate(sql)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await sql.end()
  }
}
