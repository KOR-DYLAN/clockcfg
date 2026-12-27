# clockcfg

Chip의 Clock Tree를 Diagram으로 보면서 설정을 바꾸고, 각 Clock의 주파수와 오류를 바로 확인하는 Desktop 앱이다. STM32CubeMX의 **Clock Configuration** 화면과 같은 방식이다.

- **지원 Chip**: SAMA7G5, STM32MP25. 코드를 고치지 않고 [추가](document/guide/new-chip.md)할 수 있다.
- **지원 OS**: Windows 10 이상, Linux (x64, ARM64)

## 빠른 시작

**쓰기만 할 때**: 받은 Package를 설치한다. → [실행 가이드](document/guide/run.md#package로-실행)

**Source에서 실행할 때**: [환경을 구성](document/guide/setup.md)한 뒤 아래를 그대로 실행한다.

```sh
git clone https://github.com/KOR-DYLAN/clockcfg.git
cd clockcfg
npm install
npm run build
npm start
```

## 문서

### 가이드: 따라 하기

| 하려는 일 | 문서 |
|---|---|
| 개발 PC에 필요한 것 설치 | [환경 구성](document/guide/setup.md) |
| Build, Test | [Build](document/guide/build.md) |
| 앱 실행, Data 위치 | [실행](document/guide/run.md) |
| 화면 기능과 Shortcut | [사용법](document/guide/usage.md) |
| `.deb`, `.zip` 만들기, 새 Version 내기 | [Packaging과 Release](document/guide/packaging.md) |
| 새 Chipset 추가 | [새 Chipset 추가](document/guide/new-chip.md) |
| 어디에 무엇이 있고, 어디를 고치나 | [Project 구조](document/guide/structure.md) |
| 오류가 났을 때 | [문제 해결](document/guide/troubleshooting.md) |

### 구현: 동작 원리

| 내용 | 문서 |
|---|---|
| 전체 구조, Runtime 흐름, 보안 | [architecture.md](document/architecture.md) |
| Chip 정의(YAML) 형식과 계산 규칙 | [clock-model.md](document/clock-model.md) |
| clk_sim Library 연동, Chip 정의 생성 | [driver-api.md](document/driver-api.md) |
| 목표 주파수로 Solve | [solver.md](document/solver.md) |
| 화면과 Backend 사이의 Request | [api.md](document/api.md) |
| 화면 구성, Layout 편집 | [frontend.md](document/frontend.md) |

### 설계: 요구사항, 구조, Test (UML)

| 내용 | 문서 |
|---|---|
| 무엇을 해야 하는가 | [요구사항 명세서](document/design/requirements.md) |
| Layer, Component, Runtime 구조 | [아키텍처 설계서](document/design/software-architecture.md) |
| Class, Sequence, Algorithm | [상세 설계서](document/design/detailed-design.md) |
| Test Case와 Traceability Matrix | [기능 테스트 명세서](document/design/functional-test.md) |
| `clk_sim.h`의 함수와 규칙 | [clk_sim API 명세서](document/design/clk-sim-api.md) |

표기와 Diagram을 고치는 방법은 [설계 문서 안내](document/design/README.md)에 있다.

바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에 있다.

## 자주 쓰는 명령

| 명령 | 하는 일 |
|---|---|
| `npm start` | TypeScript를 Compile하고 실행 |
| `npm run build` | Addon(이 PC용)과 TypeScript Build |
| `npm test` | Test |
| `npm run test:gui` | 실제 앱을 띄워 GUI Test |
| `npm run lint` / `npm run format` | Code Style 검사 / 정리 |
| `npm run chipgen -- <chip>` | Library에서 Chip 정의 생성 |
| `npm run package` | 설치 파일 만들기 |
