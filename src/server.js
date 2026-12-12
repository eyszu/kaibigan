import { mkdir } from 'node:fs/promises'
import { clusterize } from 'mortred/cluster'
import { createApp } from './app.js'
import { loadConfig } from './config.js'

const config = loadConfig()

clusterize(async () => {
  await mkdir(config.uploadDir, { recursive: true })
  const { app } = await createApp(config)
  app.listen({ port: config.port, hostname: config.host }, (server) => {
    console.log(`Kaibigan is running and listening on ${config.host}:${server.port} (pid ${process.pid})`)
  })
}, { workers: config.workers })
