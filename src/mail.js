import nodemailer from 'nodemailer'

/**
 * With SMTP_URL set, mail is delivered through nodemailer's SMTP transport.
 * Without it, nodemailer's JSON transport is used: nothing leaves the machine.
 */
export function createMailer(config, { log = console, transport } = {}) {
  const real = Boolean(config.smtpUrl)
  const mail = transport ?? (real ? nodemailer.createTransport(config.smtpUrl) : nodemailer.createTransport({ jsonTransport: true }))
  return {
    real,
    async sendVerification(email, url) {
      await mail.sendMail({
        from: config.mailFrom,
        to: email,
        subject: 'Verify your Kaibigan account',
        text: `Welcome to Kaibigan!\n\nConfirm your email address by opening this link (valid for 24 hours):\n\n${url}\n\nIf you did not sign up, ignore this message.`,
      })
    },
  }
}
