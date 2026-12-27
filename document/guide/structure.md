# Project 구조

## 두 Repository

| Repository | 역할 | 언어 |
|---|---|---|
| **clockcfg** (여기) | 화면, 계산 Request, Packaging | TypeScript, Addon만 C |
| [clock_simulator](https://github.com/KOR-DYLAN/clock_simulator) | Chip별 Clock Driver와 Simulation Library(clk_sim) | C |

```
clock_simulator ──Build──► Library(.so/.dll) ──복사──► clockcfg/prebuilt/lib/
                                                         │ chipgen
                                                         ▼
                                           clockcfg/chips/<chip>/ ──► 화면
```

Chip마다 다른 것은 Library와 `chips/`에만 있다. `src/`에는 Chip 이름이 없다.

## clockcfg의 Directory

```
clockcfg/
├── src/
│   ├── main/        Electron main, preload, Backend worker
│   ├── lib/         계산, Solver, Chip Loader, Driver 호출, Request 처리
│   ├── renderer/    화면 Logic
│   ├── shared/      양쪽이 함께 쓰는 Type과 함수
│   ├── tools/       chipgen, package
│   ├── test/        Test (npm test)
│   └── gui/         GUI Test (npm run test:gui)
├── renderer/        index.html, style.css
├── native/          clk_sim을 부르는 Node-API Addon (C)
├── scripts/         Addon Build Script
├── packaging/       Icon, Menu 항목
├── prebuilt/
│   ├── include/     clk_sim.h (clock_simulator에서 복사)
│   └── lib/         <OS>-<CPU>/ 별 Chip Library (clock_simulator에서 복사)
├── chips/
│   ├── <chip>/      Chip 정의: chipgen이 생성
│   └── defaults/    Chip별 Preset: 직접 작성
└── document/        guide/는 따라 하기, design/은 UML 설계 문서, 나머지는 구현 설명
```

만들어지는 것 (git 제외):

| 경로 | 만드는 명령 |
|---|---|
| `dist/` | `npm run build:ts` |
| `native/build-<OS>-<CPU>/` | `npm run build:addon` |
| `release/` | `npm run package` |
| `projects/`, `layouts/` | 앱에서 저장 |

`chips/`, `prebuilt/lib/`도 `.gitignore`에 있지만 지원 Chip의 파일은 `git add -f`로 Commit되어 있다. 새 파일도 `-f`가 필요하다.

## 어디를 고치나

| 바꿀 것 | 위치 |
|---|---|
| 화면 모양, Button | `renderer/`, `src/renderer/` |
| 새 Request 추가 | `src/lib/backend.ts`, `src/renderer/api.ts` ([api.md](../api.md)) |
| Built-in Model의 계산 규칙 | `src/lib/clock-model.ts` ([clock-model.md](../clock-model.md)) |
| 목표 주파수로 Solve | `src/lib/solver.ts` ([solver.md](../solver.md)) |
| Library 호출 순서 | `src/lib/driver*.ts` ([driver-api.md](../driver-api.md)) |
| Register 순서의 출력 표기 | `src/shared/register-format.ts` |
| 생성되는 Sheet와 Layout | `src/tools/chipgen/` |
| Chip의 기본 설정 | `chips/defaults/<chip>/` 수정 후 `chipgen` |
| Chip의 주파수, Register 동작 | clock_simulator의 Driver |
| Package 내용 | `src/tools/package.ts` |

## Code Style

- 들여쓰기 space 4칸. `if`, `for`의 본문은 항상 중괄호. 한 줄에 문장 하나.
- Commit 전에 `npm run format`과 `npm run lint`. C는 `.clang-format`을 따른다.
- 특정 Chip에만 맞는 Test는 `src/test/<name>.local.test.ts`에 둔다. 실행은 되지만 Commit되지 않는다.
