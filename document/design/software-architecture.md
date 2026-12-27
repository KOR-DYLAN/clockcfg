# 아키텍처 설계서

## 1. 설계 목표

| 목표 | 요구사항 | 구조로 푼 방법 |
|---|---|---|
| Board와 같은 결과 | FR-07 | Board용 Driver를 그대로 Library로 만들어 부름 |
| Chip 추가에 코드 수정 없음 | NFR-06 | Chip에 따라 다른 것은 Library와 `chips/` Data에만 둠 |
| 멈추지 않는 화면 | NFR-01, 02 | 계산을 worker Thread로 분리하고, 죽으면 다시 만듦 |
| 안전한 화면 | NFR-04 | 화면은 Request 함수 하나로만 바깥과 통신 |
| 화면 없이 Test | – | `src/lib`은 Electron을 모름 |

## 2. Layer 구조

### 2.1 전체 Layer

위 Layer가 아래 Layer를 부른다. 반대로는 부르지 않는다.

![Layer 구조](svg/arch-layers.svg)

| Layer | 책임 | 하지 않는 것 |
|---|---|---|
| **L5 Renderer** | 표시, 입력, Undo | 주파수 계산, 파일 접근 |
| **L4 Host** | 창, IPC, worker 관리 | Request 내용 해석 |
| **L3 Request Handler** | Request → Response, 입력 검증, Project·Layout 파일 | 계산 규칙 |
| **L2 Domain** | Evaluate, Solve, Register 순서, Memory Image | Library Load, 파일 형식 |
| **L1 Access** | Driver Session과 호출 순서, Chip 정의 파일 | 화면이나 Request의 형식 |
| **L0 Core** | Type, Built-in Model, 비교, 형식 변환 | 입출력 |
| **N1 Native** | C Function Table을 JavaScript로 연결, Lock | Clock 지식 |
| **N0 Chip Library** | Clock 동작과 Register Simulation | 앱에 대한 지식 |

### 2.2 허용하는 Dependency

행이 열을 부를 수 있으면 ●이다.

| 부르는 쪽 | L4 | L3 | L2 | L1 | L0 | N1 | N0 |
|---|---|---|---|---|---|---|---|
| **L5 Renderer** | ● `window.clk`만 | | | | ● `shared`만 | | |
| **L4 Host** | | ● | | ● 경로, 창 상태 | ● | | |
| **L3 Request Handler** | | | ● | ● | ● | | |
| **L2 Domain** | | | ● | ● | ● | | |
| **L1 Access** | | | 예외 1개 | ● | ● | ● `clk-sim`만 | |
| **N1 Native** | | | | | | | ● |

- 바로 아래가 아닌 Layer도 부를 수 있다(완화된 Layer).
- **예외**: `driver-session`이 `solver`의 오류 Class `BadRequest`를 쓴다. 이 Class를 L0으로 옮기면 없어진다.
- 개발 Tool(`src/tools/`)은 앱의 Layer 밖에 있으며 L1을 쓴다.

Module 하나하나의 Dependency는 [상세 설계서](detailed-design.md#1-module-layer-diagram)에 있다.

### 2.3 Chip Library의 Layer

![Library Layer](svg/arch-library-layers.svg)

C1~C4는 Library 안쪽의 Layer다. Board에서도 C3의 코드가 그대로 돌고, C1, C2와 Simulation Register만 빠진다.

C1이 제공하는 C Function Table은 [clk_sim API 명세서](clk-sim-api.md)에 있다.

## 3. Component와 Interface

![Component](svg/arch-components.svg)

| Interface | 제공 → 사용 | 형태 | 정의 |
|---|---|---|---|
| `window.clk` | Host → Renderer | `request(method, route, body)` | `src/main/preload.ts` |
| `Request` | Request Handler → Host | `(method, route, body) → {status, body}` | `src/lib/backend.ts`, [api.md](../api.md) |
| `PllRates` | Driver Service → Solver | PLL의 가능한 주파수 | `src/lib/solver.ts` |
| `evaluate` | Built-in Model → Request Handler, Solver | `(chip, state) → EvalResult` | `src/lib/clock-model.ts` |
| `ClkSimAddon` | Addon → Driver Access | `[status, value]` | `src/lib/clk-sim.ts` |
| `clk_sim_api_t` | Library → Addon | C Function Table | `prebuilt/include/clk_sim.h` |

## 4. Deployment

![Deployment](svg/arch-deployment.svg)

Source에서 실행하면 사용자 Data는 Repository Directory에, Package에서는 OS의 사용자 Data Directory에 있다. 위치와 환경 변수는 [실행 가이드](../guide/run.md)에 있다.

## 5. Runtime 구조

### 5.1 시작

![시작](svg/arch-startup.svg)

### 5.2 Request 한 번

![Request](svg/arch-request.svg)

### 5.3 worker가 죽었을 때

![worker 장애](svg/arch-worker-failure.svg)

### 5.4 Library의 Concurrency

Library의 Clock Tree는 Process에 하나뿐인데 backend는 worker와 main에 하나씩 있다. 그래서 "설정 → 읽기" 전체를 Lock 하나로 보호한다.

![Lock](svg/arch-locking.svg)

| Lock | 범위 | 막는 것 |
|---|---|---|
| Addon의 Global Lock | `exclusive()` 전체 | 다른 Thread의 설정이 섞이는 것 |
| Library의 Lock | 함수 호출 하나 | Driver 내부 상태가 깨지는 것 |

## 6. Build와 배포

![Build 흐름](svg/arch-pipeline.svg)

## 7. 주요 결정

| 결정 | 이유 | 대가 |
|---|---|---|
| 계산을 Driver Library에 맡김 | Board와 같은 코드라 결과가 같음 | OS와 CPU마다 Library가 필요 |
| Built-in Model도 유지 | Library 없이 열어 볼 수 있음 | PLL 내부, Register 순서, Memory 기능은 못 씀 |
| Evaluate마다 Reset 후 전체 재적용 | 결과가 이전 조작에 좌우되지 않음(NFR-08) | 호출 수가 많음 |
| 상태는 화면이 가지고 backend는 기억하지 않음 | worker를 다시 만들어도 잃는 것이 없음 | Request마다 설정 전체를 보냄 |
| Function Table과 `struct_size` | Library와 앱을 따로 갱신 가능(NFR-07) | 부르기 전에 있는지 확인해야 함 |
| Chip 정의를 생성 | Chip마다 손으로 그리지 않음 | Layout을 다듬으려면 별도 편집 필요 |

## 8. 보안 경계

| 경계 | 막는 방법 |
|---|---|
| Renderer ↔ OS | `sandbox`, `contextIsolation`, `nodeIntegration: false` |
| Renderer ↔ 외부 | CSP `default-src 'self'`, 새 창과 Page 이동 차단 |
| IPC | 앱의 `index.html`에서 온 Request만 처리, 그 밖은 403 |
| 파일 이름 | `[A-Za-z0-9_-]` 64자 이하, Windows 장치 이름 거부 |
| Request 본문 | L3에서 Type 검사, 잘못되면 400 |
