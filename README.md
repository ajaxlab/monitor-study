## Prometheus로 수집 + Grafana로 조회,알림

서버의 CPU, 메모리 사용량을 수집해 그래프로 보고, 기준을 넘으면 Discord로 알림.

### 1. 흐름

```
앱(/metrics) ──수집(pull)──> Prometheus ──조회──> Grafana ──알림──> Discord
  :4000                       :9090                :3000
```

| 구성 요소 | 역할 | 실행 방법 |
|---|---|---|
| 앱 (TypeScript) | 현재 CPU, 메모리 값을 `/metrics`에 노출 | `pnpm dev` |
| Prometheus | 5초마다 값을 가져와 시간순으로 저장 | Docker |
| Grafana | 저장된 값을 시각화하고 알림 발송 | Docker |

`/metrics`는 **현재 값만** 보여줌. 시계열은 Prometheus가 값을 주기적으로 저장해서 만들어짐.

### 2. 핵심 개념

#### 메트릭의 형식

```
# HELP server_cpu_usage_percent 서버 전체 CPU 사용률(%)
# TYPE server_cpu_usage_percent gauge
server_cpu_usage_percent 12.3
```

- `HELP`: 설명
- `TYPE`: 값의 종류. `gauge`는 오르내리는 현재값, `counter`는 누적값
- 이름과 라벨은 앱 개발자가 코드에서 정함
- Prometheus가 수집하면서 출처를 나타내는 `job`, `instance` 라벨을 붙임
- 사용자 ID처럼 종류가 끝없이 늘어나는 값은 라벨에 넣지 않음

#### npm 패키지

- Node.js 앱에서 메트릭을 노출하는 라이브러리는 `@prometheus-io/client`

### 3. 파일 구조

```
monitor-study/
├── src/
│   └── index.ts
├── docker-compose.yml
├── prometheus.yml
├── package.json
├── pnpm-lock.yaml
└── tsconfig.json
```

### 4. 앱 만들기

준비: Node.js 22.18 이상 또는 24 이상, pnpm, Docker Desktop

```bash
mkdir -p monitor-study/src && cd monitor-study
pnpm init
pnpm pkg set type=module scripts.dev="node --watch src/index.ts" scripts.typecheck="tsc"
pnpm add express @prometheus-io/client
pnpm add -D typescript @types/node @types/express
```

#### tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

#### src/index.ts

```ts
import os from 'node:os';
import express from 'express';
import { Gauge, register } from '@prometheus-io/client';

interface CpuTimes {
  idle: number;
  total: number;
}

const cpuGauge = new Gauge({
  name: 'server_cpu_usage_percent',
  help: '서버 전체 CPU 사용률(%)',
});
const memGauge = new Gauge({
  name: 'server_memory_used_bytes',
  help: '서버 메모리 사용량(bytes)',
});

// 부팅 이후 누적된 CPU 시간을 모든 코어에 대해 합산
function readCpu(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

// 5초마다 직전 값과 비교해 사용률 계산
let prev = readCpu();
setInterval(() => {
  const cur = readCpu();
  const total = cur.total - prev.total;
  if (total > 0) {
    cpuGauge.set(100 * (1 - (cur.idle - prev.idle) / total));
  }
  memGauge.set(os.totalmem() - os.freemem());
  prev = cur;
}, 5000);

const app = express();

app.get('/', (_req, res) => {
  res.send('<h1>Hello Monitoring</h1><a href="/metrics">/metrics 보기</a>');
});

app.get('/metrics', async (_req, res) => {
  res.set('Content-Type', register.contentType);
  res.send(await register.metrics());
});

app.listen(4000, () => console.log('http://localhost:4000'));
```

#### 실행

```bash
pnpm typecheck   # node는 타입을 검사하지 않으므로 따로 확인
pnpm dev
```

확인: 5초 뒤 http://localhost:4000/metrics 에 숫자가 보임.

### 5. Prometheus와 Grafana 실행

#### prometheus.yml

```yaml
scrape_configs:
  - job_name: my-app
    scrape_interval: 5s
    static_configs:
      - targets: ['host.docker.internal:4000']
```

#### docker-compose.yml

```yaml
services:
  prometheus:
    image: prom/prometheus
    ports:
      - "9090:9090"
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml

  grafana:
    image: grafana/grafana
    ports:
      - "3000:3000"
    volumes:
      - grafana-data:/var/lib/grafana

volumes:
  grafana-data:
```

#### 실행

```bash
docker compose up -d
```

확인: http://localhost:9090/targets 에서 `my-app`이 **UP**임.

#### 컨테이너에서의 주소

컨테이너 안에서 `localhost`는 컨테이너 자신을 가리킴.

| 연결 | 주소 |
|---|---|
| Prometheus → 맥에서 실행 중인 앱 | `host.docker.internal:4000` |
| Grafana → Prometheus (같은 compose) | `http://prometheus:9090` |
| 브라우저 → 각 서비스 | `localhost:포트` |

### 6. Grafana 대시보드

#### 데이터 소스 연결

1. http://localhost:3000 에 `admin` / `admin`으로 로그인하고 비밀번호 변경
2. **Connections → Data sources → Add data source → Prometheus**
3. URL에 `http://prometheus:9090` 입력 후 **Save & test**

#### 패널

| 패널 | 쿼리 | 시각화 | Unit |
|---|---|---|---|
| CPU | `server_cpu_usage_percent` | Time series | Percent (0-100) |
| Memory | `server_memory_used_bytes` | Time series | bytes(IEC) |

- Unit 위치: 오른쪽 옵션의 **Standard options → Unit**
- 시각화 변경: 오른쪽 위 시각화 이름 옆의 **Change**

### 7. CPU 부하 주기

`yes`는 `y`를 끝없이 출력하는 명령이고, `/dev/null`은 출력을 버리는 곳임.

```bash
# 코어 1개 (Ctrl + C로 종료)
yes > /dev/null

# 모든 코어, 60초 뒤 자동 종료
for i in $(seq $(sysctl -n hw.ncpu)); do yes > /dev/null & done; sleep 60; killall yes
```

```bash
pgrep yes      # 아무것도 안 나오면 모두 종료된 것
killall yes    # 남아 있으면 모두 종료
```

### 8. Discord 알림

#### 받을 곳 등록

1. Discord 채널의 **채널 편집 → 연동 → 웹후크**에서 웹후크를 만들고 URL 복사 (비공개 채널도 가능)
2. Grafana의 **Alerting → Contact points**에서 Integration을 **Discord**로 고르고 URL 입력
3. **Test**로 확인 후 저장

#### 알림 규칙

**Alerting → Alert rules → New alert rule**

| 항목 | 값 | 의미 |
|---|---|---|
| 쿼리 | `server_cpu_usage_percent` | 검사할 값 |
| 조건 | IS ABOVE `30` | 평소에 넘지 않는 값으로 정함 |
| Folder | `study` | 규칙을 정리하는 폴더 |
| Evaluation group | `cpu-check`, `10s` | 검사 주기 |
| Pending period | `30s` | 이만큼 계속 넘어야 알림. 검사 주기보다 짧을 수 없음 |
| Contact point | `discord` | 받을 곳 |

상태 변화: **Normal → Pending**(기준 초과) **→ Firing**(지속, 알림 발송) **→ Normal**(해결)

#### 알림 간격

검사 주기와 알림 간격은 별개임. 규칙 편집 화면의 **Muting, grouping and timings → Override timings**에서 바꿈.

| 항목 | 기본값 | 실습용 | 의미 |
|---|---|---|---|
| Group wait | 30초 | `10s` | 첫 알림 전 대기 시간 |
| Group interval | 5분 | `30s` | 변화가 있을 때 다음 알림까지의 간격 |
| Repeat interval | 4시간 | `1m` | 계속 Firing일 때 다시 알리는 간격 |

실습이 끝나면 기본값으로 되돌림.

### 9. 문제 해결

| 증상 | 원인과 해결 |
|---|---|
| `failed to connect to the docker API` | Docker Desktop이 꺼져 있음. 앱을 실행하고 **Engine running** 확인 |
| Prometheus 대상이 **DOWN** | 앱이 꺼져 있거나 `prometheus.yml`의 주소가 틀림 |
| Grafana가 Prometheus에 연결 안 됨 | URL이 `localhost:9090`으로 되어 있음. `http://prometheus:9090`으로 변경 |
| `Pending period must be greater than or equal to the evaluation interval` | Evaluation group을 먼저 만들고 간격을 `10s`로 설정 |
| 알림이 한 번만 오고 안 옴 | 계속 Firing이면 4시간마다 다시 알림. 5분 안에 해결됐다가 다시 발생해도 변화 없음으로 처리될 수 있음 |
| 메모리가 실제보다 높게 보임 | macOS가 캐시로 쓰는 메모리도 포함됨. 활성 상태 보기의 **메모리 압력**으로 판단 |

### 10. 종료

```bash
docker compose down      # 종료 (대시보드, 알림 설정은 보존)
docker compose down -v   # Grafana 데이터까지 모두 삭제
```

앱은 `pnpm dev` 터미널에서 `Ctrl + C`로 끔.

