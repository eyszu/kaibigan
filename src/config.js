export function loadConfig(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required (see .env.example)')
  const port = Number(env.PORT || 3000)
  return {
    databaseUrl: env.DATABASE_URL,
    port,
    host: env.HOST || '127.0.0.1',
    baseUrl: (env.BASE_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ''),
    uploadDir: new URL(env.UPLOAD_DIR || './uploads', `file://${process.cwd()}/`).pathname,
    workers: Number(env.WORKERS || 1),
    trustProxy: env.TRUST_PROXY || false,
    smtpUrl: env.SMTP_URL || '',
    mailFrom: env.MAIL_FROM || 'no-reply@localhost',
    production: env.NODE_ENV === 'production',
  }
}
