import os from 'node:os'
import express from 'express'
import { Gauge, register } from '@prometheus-io/client'

interface CpuTime {
  idleTime: number;
  totalTime: number;
}

const cpuGauge = new Gauge({
  name: 'server_cpu_usage_percent',
  help: '서버 전체 CPU 사용률(%)'
})

const memGauge = new Gauge({
  name: 'server_memory_used_bytes',
  help: '서버 메모리 사용량(bytes)'
})

function readCpu(): CpuTime {
  let idleTime = 0
  let totalTime = 0
  for (const cpu of os.cpus()) {
    const { user, nice, sys, idle, irq } = cpu.times
    idleTime += idle
    totalTime += user + nice + sys + idle + irq
  }
  return {
    idleTime,
    totalTime
  }
}

let prev = readCpu()
setInterval(() => {
  const cur = readCpu()
  const totalTime = cur.totalTime - prev.totalTime
  if (totalTime > 0) {
    cpuGauge.set(100 * (1 - (cur.idleTime - prev.idleTime) / totalTime))
  }
  memGauge.set(os.totalmem() - os.freemem())
  prev = cur
}, 5000)

const app = express()

app.get('/', (_req, res) => {
  res.send("<h1>CPU, MEMORY Monitoring</h1><a href='/metrics'>/metrics 보기</a>")
})

app.get('/metrics', async (req, res) => {
  console.log('/metrics', req.get('user-agent'), req.ip)
  res.set('Content-Type', register.contentType)
  res.send(await register.metrics())
})

app.listen(4000, () => {
  console.log('http://localhost:4000')
})
